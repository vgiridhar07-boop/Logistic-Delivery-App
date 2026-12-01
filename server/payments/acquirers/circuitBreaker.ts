export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerConfig {
  failureThreshold?: number;
  resetTimeoutMs?: number;
}

interface BreakerEntry {
  state: CircuitState;
  consecutiveFailures: number;
  openedAtMs: number;
}

export class AcquirerCircuitBreaker {
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly entries = new Map<string, BreakerEntry>();

  constructor(config: CircuitBreakerConfig = {}) {
    this.failureThreshold = config.failureThreshold ?? 3;
    this.resetTimeoutMs = config.resetTimeoutMs ?? 30_000;
  }

  private getEntry(acquirerName: string): BreakerEntry {
    let entry = this.entries.get(acquirerName);
    if (!entry) {
      entry = { state: 'CLOSED', consecutiveFailures: 0, openedAtMs: 0 };
      this.entries.set(acquirerName, entry);
    }
    return entry;
  }

  public getState(acquirerName: string, nowMs = Date.now()): CircuitState {
    const entry = this.getEntry(acquirerName);
    if (entry.state === 'OPEN' && nowMs - entry.openedAtMs >= this.resetTimeoutMs) {
      entry.state = 'HALF_OPEN';
    }
    return entry.state;
  }

  public canExecute(acquirerName: string, nowMs = Date.now()): boolean {
    const st = this.getState(acquirerName, nowMs);
    return st === 'CLOSED' || st === 'HALF_OPEN';
  }

  public recordSuccess(acquirerName: string): void {
    const entry = this.getEntry(acquirerName);
    entry.state = 'CLOSED';
    entry.consecutiveFailures = 0;
    entry.openedAtMs = 0;
  }

  public recordFailure(acquirerName: string, nowMs = Date.now()): CircuitState {
    const entry = this.getEntry(acquirerName);
    entry.consecutiveFailures += 1;
    if (entry.state === 'HALF_OPEN' || entry.consecutiveFailures >= this.failureThreshold) {
      entry.state = 'OPEN';
      entry.openedAtMs = nowMs;
    }
    return entry.state;
  }
}
