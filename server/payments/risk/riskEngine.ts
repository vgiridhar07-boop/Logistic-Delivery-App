import crypto from 'node:crypto';
import { PaymentQueryExecutor } from '../db/client.js';
import { ISO4217Currency, RiskDecision, RiskEvaluationInput, RiskEvaluationResult } from '../domain/types.js';

export interface RiskEngineConfig {
  maxFingerprint10m?: number;
  maxFingerprint1h?: number;
  maxIp10m?: number;
  highAmountMinorByCurrency?: Partial<Record<ISO4217Currency, bigint>>;
}

const BIN_COUNTRY_PREFIX_MAP: Array<{ prefix: RegExp; country: string }> = [
  { prefix: /^(60|6521|6522|437551)/, country: 'IN' },
  { prefix: /^550000/, country: 'US' },
  { prefix: /^400000/, country: 'GB' },
  { prefix: /^453201/, country: 'DE' },
];

export function inferBinCountry(cardBin: string | null): string | null {
  if (!cardBin) return null;
  for (const rule of BIN_COUNTRY_PREFIX_MAP) {
    if (rule.prefix.test(cardBin)) {
      return rule.country;
    }
  }
  return null;
}

/**
 * Sub-100ms Pre-Auth Risk Scoring Engine.
 * Evaluates fingerprint velocity (10m/1h), IP velocity (10m), BIN/IP country mismatch,
 * and high-value challenge thresholds without blocking synchronous auth SLA.
 */
export class PreAuthRiskEngine {
  private readonly maxFp10m: number;
  private readonly maxFp1h: number;
  private readonly maxIp10m: number;
  private readonly highAmountByCcy: Record<ISO4217Currency, bigint>;

  constructor(config: RiskEngineConfig = {}) {
    this.maxFp10m = config.maxFingerprint10m ?? 4;
    this.maxFp1h = config.maxFingerprint1h ?? 10;
    this.maxIp10m = config.maxIp10m ?? 10;
    this.highAmountByCcy = {
      INR: config.highAmountMinorByCurrency?.INR ?? 5_000_000n, // INR 50,000
      USD: config.highAmountMinorByCurrency?.USD ?? 100_000n, // USD 1,000
      EUR: config.highAmountMinorByCurrency?.EUR ?? 100_000n,
      GBP: config.highAmountMinorByCurrency?.GBP ?? 100_000n,
    };
  }

  public evaluate(tx: PaymentQueryExecutor, input: RiskEvaluationInput): RiskEvaluationResult {
    const started = Date.now();
    let score = 5;
    const reasons: string[] = [];

    const nowMs = Date.now();
    const tenMinsAgoIso = new Date(nowMs - 10 * 60 * 1000).toISOString();
    const oneHourAgoIso = new Date(nowMs - 60 * 60 * 1000).toISOString();

    // 1. Card fingerprint velocity (10m and 1h)
    if (input.fingerprint) {
      const fp10m = tx.queryOne<{ cnt: bigint | number }>(
        `SELECT COUNT(*) AS cnt FROM risk_velocity_events
         WHERE merchant_id = ? AND fingerprint = ? AND created_at >= ?`,
        [input.merchantId, input.fingerprint, tenMinsAgoIso]
      );
      const fp10Count = Number(fp10m?.cnt || 0);

      const fp1h = tx.queryOne<{ cnt: bigint | number }>(
        `SELECT COUNT(*) AS cnt FROM risk_velocity_events
         WHERE merchant_id = ? AND fingerprint = ? AND created_at >= ?`,
        [input.merchantId, input.fingerprint, oneHourAgoIso]
      );
      const fp1hCount = Number(fp1h?.cnt || 0);

      if (fp10Count >= this.maxFp10m) {
        score += 80;
        reasons.push(`CARD_VELOCITY_10M_EXCEEDED(${fp10Count}/${this.maxFp10m})`);
      } else if (fp1hCount >= this.maxFp1h) {
        score += 75;
        reasons.push(`CARD_VELOCITY_1H_EXCEEDED(${fp1hCount}/${this.maxFp1h})`);
      } else if (fp10Count >= Math.max(2, this.maxFp10m - 1)) {
        score += 25;
        reasons.push(`CARD_VELOCITY_ELEVATED(${fp10Count})`);
      }
    }

    // 2. IP address velocity (10m)
    if (input.ipAddress) {
      const ip10m = tx.queryOne<{ cnt: bigint | number }>(
        `SELECT COUNT(*) AS cnt FROM risk_velocity_events
         WHERE merchant_id = ? AND ip_address = ? AND created_at >= ?`,
        [input.merchantId, input.ipAddress, tenMinsAgoIso]
      );
      const ip10Count = Number(ip10m?.cnt || 0);

      if (ip10Count >= this.maxIp10m) {
        score += 65;
        reasons.push(`IP_VELOCITY_10M_EXCEEDED(${ip10Count}/${this.maxIp10m})`);
      } else if (ip10Count >= Math.max(3, Math.floor(this.maxIp10m / 2))) {
        score += 20;
        reasons.push(`IP_VELOCITY_ELEVATED(${ip10Count})`);
      }
    }

    // 3. BIN vs IP Country Mismatch check
    const binCountry = inferBinCountry(input.cardBin);
    if (binCountry && input.ipCountryCode && binCountry !== input.ipCountryCode.toUpperCase()) {
      score += 35;
      reasons.push(`BIN_IP_COUNTRY_MISMATCH(${binCountry}!=${input.ipCountryCode.toUpperCase()})`);
    }

    // 4. High Amount Threshold check (triggers 3DS2 challenge for RBI/SCA compliance)
    const threshold = this.highAmountByCcy[input.currency] ?? 5_000_000n;
    if (input.amountMinor >= threshold) {
      score += 55;
      reasons.push(`HIGH_VALUE_THRESHOLD(${input.amountMinor}>=${threshold})`);
    }

    // Record velocity telemetry event cleanly in current transaction
    tx.execute(
      `INSERT INTO risk_velocity_events (id, merchant_id, fingerprint, ip_address, amount_minor, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        input.merchantId,
        input.fingerprint,
        input.ipAddress,
        input.amountMinor,
        new Date(nowMs).toISOString(),
      ]
    );

    const boundedScore = Math.min(100, Math.max(0, score));
    let decision: RiskDecision = 'ALLOW';
    if (boundedScore >= 85) {
      decision = 'BLOCK';
    } else if (boundedScore >= 40) {
      decision = 'CHALLENGE_3DS';
    }

    return {
      score: boundedScore,
      decision,
      reasons,
      latencyMs: Math.max(1, Date.now() - started),
    };
  }
}
