import { AcquirerAdapter } from '../domain/types.js';
import { AcquirerCircuitBreaker } from './circuitBreaker.js';

export class SmartAcquirerRouter {
  private readonly primary: AcquirerAdapter;
  private readonly secondary: AcquirerAdapter;
  public readonly circuitBreaker: AcquirerCircuitBreaker;

  constructor(
    primary: AcquirerAdapter,
    secondary: AcquirerAdapter,
    circuitBreaker?: AcquirerCircuitBreaker
  ) {
    this.primary = primary;
    this.secondary = secondary;
    this.circuitBreaker = circuitBreaker || new AcquirerCircuitBreaker();
  }

  public getAllAdapters(): AcquirerAdapter[] {
    return [this.primary, this.secondary];
  }

  /**
   * BIN-aware ordering filtered by circuit breaker state:
   * - Domestic RuPay BINs (60/6521/6522/437551) prefer secondary domestic rail first, fallback primary
   * - Global Visa/Mastercard/Amex BINs prefer primary first, fallback secondary
   */
  public selectAdapters(cardBin: string | null): AcquirerAdapter[] {
    const preferSecondaryFirst = Boolean(cardBin && /^(60|6521|6522|437551)/.test(cardBin));
    const ordered = preferSecondaryFirst
      ? [this.secondary, this.primary]
      : [this.primary, this.secondary];

    const available = ordered.filter((a) => this.circuitBreaker.canExecute(a.name));
    return available.length > 0 ? available : [ordered[0]!];
  }
}
