import crypto from 'node:crypto';
import { PaymentDatabase, getPaymentDb } from '../db/client.js';
import { ValidationError, NotFoundError } from '../domain/errors.js';
import { isLuhnValid } from './logger.js';

export interface RawHostedCardSubmission {
  merchantId: string;
  cardNumber: string;
  expMonth: number;
  expYear: number;
  cvv: string;
  methodType?: 'card' | 'upi' | 'netbanking' | 'wallet';
  forceBehaviorTag?: string;
}

export interface TokenizedPaymentMethod {
  id: string;
  merchantId: string;
  vaultToken: string;
  vaultProvider: string;
  methodType: 'card' | 'upi' | 'netbanking' | 'wallet';
  cardBrand: string;
  cardLast4: string;
  cardBin: string;
  expMonth: number;
  expYear: number;
  fingerprint: string;
  createdAt: string;
}

export interface VaultTokenProvider {
  readonly providerName: string;
  tokenizeCard(input: RawHostedCardSubmission): TokenizedPaymentMethod;
  resolveToken(merchantId: string, vaultToken: string): TokenizedPaymentMethod;
}

export function detectCardBrand(digits: string): string {
  if (/^4/.test(digits)) return 'visa';
  if (/^(5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720)/.test(digits)) return 'mastercard';
  if (/^3[47]/.test(digits)) return 'amex';
  if (/^(60|6521|6522)/.test(digits)) return 'rupay';
  if (/^6(?:011|5)/.test(digits)) return 'discover';
  return 'card';
}

/**
 * Isolated Certified Hosted-Fields Vault Simulator / Adapter.
 * Strictly discards raw PAN and CVV in volatile memory immediately after computing:
 * - opaque vaultToken (`tok_...`)
 * - masked BIN (first 6) & Last4
 * - HMAC-SHA256 fingerprint for velocity & deduplication
 */
export class HostedFieldsVaultProvider implements VaultTokenProvider {
  public readonly providerName = 'certified_hosted_vault_v1';
  private readonly db: PaymentDatabase;
  private readonly fingerprintPepper: string;

  constructor(db?: PaymentDatabase, fingerprintPepper?: string) {
    this.db = db || getPaymentDb();
    this.fingerprintPepper =
      fingerprintPepper ||
      process.env.HOSTED_VAULT_SECRET ||
      process.env.PAYMENT_BLIND_INDEX_PEPPER ||
      'hosted_vault_fingerprint_pepper_32chars_minimum';
  }

  public tokenizeCard(input: RawHostedCardSubmission): TokenizedPaymentMethod {
    const cleanPan = String(input.cardNumber || '').replace(/[\s-]/g, '');
    if (!/^\d{13,19}$/.test(cleanPan) || !isLuhnValid(cleanPan)) {
      throw new ValidationError('Invalid card number (failed Luhn verification)', 'INVALID_CARD_NUMBER');
    }

    const cleanCvv = String(input.cvv || '').trim();
    if (!/^\d{3,4}$/.test(cleanCvv)) {
      throw new ValidationError('Invalid security code (expected 3 or 4 digits)', 'INVALID_CVV');
    }

    const expMonth = Number(input.expMonth);
    const expYear = Number(input.expYear);
    if (!Number.isInteger(expMonth) || expMonth < 1 || expMonth > 12) {
      throw new ValidationError('Invalid expiry month (1-12)', 'INVALID_EXPIRY_MONTH');
    }
    const now = new Date();
    const currentYear = now.getUTCFullYear();
    const currentMonth = now.getUTCMonth() + 1;
    if (!Number.isInteger(expYear) || expYear < currentYear || (expYear === currentYear && expMonth < currentMonth)) {
      throw new ValidationError('Card is expired', 'CARD_EXPIRED');
    }

    const bin = cleanPan.slice(0, 6);
    const last4 = cleanPan.slice(-4);
    const brand = detectCardBrand(cleanPan);
    const fingerprint = crypto
      .createHmac('sha256', this.fingerprintPepper)
      .update(`${input.merchantId}:${cleanPan}`)
      .digest('hex');

    const id = crypto.randomUUID();
    const vaultToken = `tok_${crypto.randomBytes(18).toString('hex')}`;
    const methodType = input.methodType || 'card';

    // Persist ONLY opaque metadata; PAN & CVV never touch SQL or disk
    this.db.withTransaction((tx) => {
      tx.execute(
        `INSERT INTO payment_method_tokens (
          id, merchant_id, vault_token, vault_provider, method_type,
          card_brand, card_last4, card_bin, exp_month, exp_year, fingerprint
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.merchantId,
          vaultToken,
          this.providerName,
          methodType,
          brand,
          last4,
          bin,
          expMonth,
          expYear,
          fingerprint,
        ]
      );
    });

    const row = this.db.queryOne<{
      id: string;
      merchant_id: string;
      vault_token: string;
      vault_provider: string;
      method_type: 'card' | 'upi' | 'netbanking' | 'wallet';
      card_brand: string;
      card_last4: string;
      card_bin: string;
      exp_month: number | bigint;
      exp_year: number | bigint;
      fingerprint: string;
      created_at: string;
    }>('SELECT * FROM payment_method_tokens WHERE id = ?', [id]);

    if (!row) {
      throw new Error('Failed to persist vault token record');
    }

    return {
      id: row.id,
      merchantId: row.merchant_id,
      vaultToken: row.vault_token,
      vaultProvider: row.vault_provider,
      methodType: row.method_type,
      cardBrand: row.card_brand,
      cardLast4: row.card_last4,
      cardBin: row.card_bin,
      expMonth: Number(row.exp_month),
      expYear: Number(row.exp_year),
      fingerprint: row.fingerprint,
      createdAt: row.created_at,
    };
  }

  public resolveToken(merchantId: string, vaultToken: string): TokenizedPaymentMethod {
    if (!vaultToken || !vaultToken.startsWith('tok_')) {
      throw new ValidationError('Invalid payment token format (expected tok_...)', 'INVALID_VAULT_TOKEN');
    }

    const row = this.db.queryOne<{
      id: string;
      merchant_id: string;
      vault_token: string;
      vault_provider: string;
      method_type: 'card' | 'upi' | 'netbanking' | 'wallet';
      card_brand: string | null;
      card_last4: string | null;
      card_bin: string | null;
      exp_month: number | bigint | null;
      exp_year: number | bigint | null;
      fingerprint: string | null;
      created_at: string;
    }>('SELECT * FROM payment_method_tokens WHERE merchant_id = ? AND vault_token = ?', [
      merchantId,
      vaultToken,
    ]);

    if (!row) {
      throw new NotFoundError('Payment method token not found for merchant', 'TOKEN_NOT_FOUND');
    }

    return {
      id: row.id,
      merchantId: row.merchant_id,
      vaultToken: row.vault_token,
      vaultProvider: row.vault_provider,
      methodType: row.method_type,
      cardBrand: row.card_brand || 'card',
      cardLast4: row.card_last4 || '0000',
      cardBin: row.card_bin || '000000',
      expMonth: Number(row.exp_month || 12),
      expYear: Number(row.exp_year || 2030),
      fingerprint: row.fingerprint || '',
      createdAt: row.created_at,
    };
  }
}
