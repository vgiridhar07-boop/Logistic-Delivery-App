import { ISO4217Currency, Money, SUPPORTED_CURRENCIES } from './types.js';
import { ValidationError } from './errors.js';

const BASIS_POINTS_DENOMINATOR = 10000n;

/**
 * Validates uppercase ISO-4217 3-letter currency code
 */
export function assertValidCurrency(currency: unknown): ISO4217Currency {
  if (typeof currency !== 'string') {
    throw new ValidationError('Currency must be a string', 'INVALID_CURRENCY');
  }
  const normalized = currency.trim();
  if (normalized !== normalized.toUpperCase() || normalized.length !== 3) {
    throw new ValidationError(
      `Currency '${currency}' must be an uppercase 3-letter ISO-4217 code`,
      'INVALID_CURRENCY'
    );
  }
  if (!(SUPPORTED_CURRENCIES as readonly string[]).includes(normalized)) {
    throw new ValidationError(
      `Unsupported currency '${normalized}'. Supported: ${SUPPORTED_CURRENCIES.join(', ')}`,
      'UNSUPPORTED_CURRENCY'
    );
  }
  return normalized as ISO4217Currency;
}

/**
 * Parses an integer minor-unit input strictly as a 64-bit signed bigint.
 * Rejects numbers with fractional parts, floats, NaN, Infinity, or decimal strings.
 */
export function parseMinorUnits(
  rawValue: unknown,
  options: { allowZero?: boolean; fieldName?: string } = {}
): bigint {
  const { allowZero = false, fieldName = 'amountMinor' } = options;

  let value: bigint;

  if (typeof rawValue === 'bigint') {
    value = rawValue;
  } else if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue) || !Number.isInteger(rawValue) || !Number.isSafeInteger(rawValue)) {
      throw new ValidationError(
        `${fieldName} must be an exact safe integer in minor units (received ${String(rawValue)})`,
        'FLOAT_OR_UNSAFE_MONEY_REJECTED'
      );
    }
    value = BigInt(rawValue);
  } else if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new ValidationError(
        `${fieldName} string must contain only base-10 integer digits without decimal points (received '${rawValue}')`,
        'FLOAT_OR_MALFORMED_MONEY_REJECTED'
      );
    }
    value = BigInt(trimmed);
  } else {
    throw new ValidationError(
      `${fieldName} must be an integer minor-unit value (bigint, integer, or integer string)`,
      'INVALID_MONEY_TYPE'
    );
  }

  // Enforce 64-bit signed Postgres BIGINT bounds
  const MAX_BIGINT = 9223372036854775807n;
  const MIN_BIGINT = -9223372036854775808n;
  if (value > MAX_BIGINT || value < MIN_BIGINT) {
    throw new ValidationError(`${fieldName} overflows 64-bit signed BIGINT range`, 'MONEY_OVERFLOW');
  }

  if (allowZero ? value < 0n : value <= 0n) {
    throw new ValidationError(
      `${fieldName} must be ${allowZero ? 'non-negative (>= 0)' : 'strictly positive (> 0)'}`,
      'NON_POSITIVE_MONEY'
    );
  }

  return value;
}

/**
 * Immutable Money value object factory
 */
export function createMoney(
  amountMinor: bigint | number | string,
  currency: unknown,
  options: { allowZero?: boolean; fieldName?: string } = {}
): Money {
  const validCurrency = assertValidCurrency(currency);
  const validMinor = parseMinorUnits(amountMinor, options);
  return Object.freeze({
    amountMinor: validMinor,
    currency: validCurrency,
  });
}

export function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new ValidationError(
      `Currency mismatch: cannot combine ${a.currency} and ${b.currency}`,
      'CURRENCY_MISMATCH'
    );
  }
}

export function addMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return createMoney(a.amountMinor + b.amountMinor, a.currency, { allowZero: true });
}

export function subtractMoney(a: Money, b: Money, allowZeroResult = true): Money {
  assertSameCurrency(a, b);
  const diff = a.amountMinor - b.amountMinor;
  if (diff < 0n || (!allowZeroResult && diff === 0n)) {
    throw new ValidationError(
      `Insufficient amount: ${a.amountMinor} - ${b.amountMinor} (${a.currency})`,
      'NEGATIVE_MONEY_RESULT'
    );
  }
  return createMoney(diff, a.currency, { allowZero: allowZeroResult });
}

/**
 * Deterministic basis-point split using integer division + largest-remainder allocation.
 * Invariant: platformFee.amountMinor + merchantNet.amountMinor === gross.amountMinor ALWAYS.
 */
export function splitGrossAmount(
  gross: Money,
  platformFeeBps: bigint | number
): {
  gross: Money;
  platformFee: Money;
  merchantNet: Money;
} {
  const bps = parseMinorUnits(platformFeeBps, { allowZero: true, fieldName: 'platformFeeBps' });
  if (bps < 0n || bps > BASIS_POINTS_DENOMINATOR) {
    throw new ValidationError('platformFeeBps must be between 0 and 10000', 'INVALID_FEE_BPS');
  }

  // Exact integer arithmetic with standard half-up rounding via integer remainder check
  const numerator = gross.amountMinor * bps;
  const quotient = numerator / BASIS_POINTS_DENOMINATOR;
  const remainder = numerator % BASIS_POINTS_DENOMINATOR;
  const roundedFee = remainder * 2n >= BASIS_POINTS_DENOMINATOR ? quotient + 1n : quotient;

  // Guard edge cases where gross is small
  const clampedFee = roundedFee > gross.amountMinor ? gross.amountMinor : roundedFee;
  const netMinor = gross.amountMinor - clampedFee;

  return {
    gross,
    platformFee: createMoney(clampedFee, gross.currency, { allowZero: true }),
    merchantNet: createMoney(netMinor, gross.currency, { allowZero: true }),
  };
}

/**
 * Largest-remainder multi-way allocation over positive integer weights.
 * Guarantees SUM(allocations) === total.amountMinor to the single minor unit.
 */
export function allocateByWeights(total: Money, weights: readonly bigint[]): Money[] {
  if (weights.length === 0) {
    throw new ValidationError('At least one allocation weight is required', 'EMPTY_ALLOCATION_WEIGHTS');
  }

  let weightSum = 0n;
  for (const w of weights) {
    if (typeof w !== 'bigint' || w < 0n) {
      throw new ValidationError('All allocation weights must be non-negative bigint', 'INVALID_WEIGHT');
    }
    weightSum += w;
  }

  if (weightSum <= 0n) {
    throw new ValidationError('Total allocation weight must be strictly positive', 'ZERO_TOTAL_WEIGHT');
  }

  const shares = weights.map((weight, index) => {
    const product = total.amountMinor * weight;
    const base = product / weightSum;
    const remainder = product % weightSum;
    return { index, base, remainder };
  });

  let allocatedSum = shares.reduce((acc, s) => acc + s.base, 0n);
  let remainingUnits = total.amountMinor - allocatedSum;

  // Sort copy descending by remainder (tie-break ascending index)
  const ranked = [...shares].sort((a, b) => {
    if (a.remainder !== b.remainder) {
      return b.remainder > a.remainder ? 1 : -1;
    }
    return a.index - b.index;
  });

  let cursor = 0;
  while (remainingUnits > 0n && ranked.length > 0) {
    const target = ranked[cursor % ranked.length]!;
    target.base += 1n;
    remainingUnits -= 1n;
    cursor += 1;
  }

  return shares.map((s) => createMoney(s.base, total.currency, { allowZero: true }));
}

/**
 * Computes proportional refund split bounded by remaining un-refunded net & fee
 * so partial refunds always sum to zero in ledger AND reach exact 0 on full refund.
 */
export function computeProportionalRefundSplit(params: {
  refundMinor: bigint;
  capturedGrossMinor: bigint;
  capturedFeeMinor: bigint;
  previouslyRefundedMinor: bigint;
  previouslyRefundedFeeMinor: bigint;
  currency: ISO4217Currency;
}): { refundFeeMinor: bigint; refundNetMinor: bigint } {
  const {
    refundMinor,
    capturedGrossMinor,
    capturedFeeMinor,
    previouslyRefundedMinor,
    previouslyRefundedFeeMinor,
    currency,
  } = params;

  createMoney(refundMinor, currency);
  const remainingRefundableFee = capturedFeeMinor - previouslyRefundedFeeMinor;
  const remainingRefundableGross = capturedGrossMinor - previouslyRefundedMinor;

  if (refundMinor === remainingRefundableGross) {
    // Final refund settling entire remainder cleanly
    return {
      refundFeeMinor: remainingRefundableFee >= 0n ? remainingRefundableFee : 0n,
      refundNetMinor: refundMinor - (remainingRefundableFee >= 0n ? remainingRefundableFee : 0n),
    };
  }

  const proportionalFee = (refundMinor * capturedFeeMinor) / capturedGrossMinor;
  const boundedFee =
    proportionalFee > remainingRefundableFee
      ? remainingRefundableFee >= 0n
        ? remainingRefundableFee
        : 0n
      : proportionalFee;

  return {
    refundFeeMinor: boundedFee,
    refundNetMinor: refundMinor - boundedFee,
  };
}

/**
 * Exact boundary converter: converts major currency integer/2-decimal display input at API boundary only.
 */
export function majorToMinorUnits(majorAmount: number | string, currency: ISO4217Currency): Money {
  const str = typeof majorAmount === 'number' ? majorAmount.toFixed(2) : majorAmount.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(str)) {
    throw new ValidationError(
      `Invalid major currency amount '${majorAmount}'. Expected numeric value with at most 2 decimals.`,
      'INVALID_MAJOR_AMOUNT'
    );
  }
  const [wholePart = '0', fracPart = ''] = str.split('.');
  const paddedFrac = (fracPart + '00').slice(0, 2);
  const minor = BigInt(wholePart) * 100n + BigInt(paddedFrac);
  return createMoney(minor, currency);
}
