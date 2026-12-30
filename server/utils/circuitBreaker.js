/**
 * Production-grade Circuit Breaker state machine.
 * States: CLOSED (healthy) -> OPEN (fail-fast fallback) -> HALF_OPEN (probe recovery)
 */
const registry = new Map();

export class CircuitBreaker {
  constructor({
    name,
    failureThreshold = 3,
    successThreshold = 2,
    resetTimeoutMs = 15000,
    callTimeoutMs = 4000,
  }) {
    this.name = name;
    this.failureThreshold = failureThreshold;
    this.successThreshold = successThreshold;
    this.resetTimeoutMs = resetTimeoutMs;
    this.callTimeoutMs = callTimeoutMs;

    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.consecutiveSuccesses = 0;
    this.openedAt = null;
    this.lastError = null;
    this.lastTransitionAt = new Date().toISOString();

    this.stats = {
      totalCalls: 0,
      successes: 0,
      failures: 0,
      shortCircuits: 0,
      fallbacks: 0,
    };

    registry.set(name, this);
  }

  _transition(nextState, reason = '') {
    if (this.state !== nextState) {
      this.state = nextState;
      this.lastTransitionAt = new Date().toISOString();
      if (nextState === 'OPEN') {
        this.openedAt = Date.now();
        this.consecutiveSuccesses = 0;
      } else if (nextState === 'CLOSED') {
        this.openedAt = null;
        this.consecutiveFailures = 0;
        this.consecutiveSuccesses = 0;
        this.lastError = null;
      }
      if (reason) this.lastReason = reason;
    }
  }

  async execute(fn, fallback) {
    this.stats.totalCalls += 1;

    if (this.state === 'OPEN') {
      const elapsed = Date.now() - (this.openedAt || 0);
      if (elapsed >= this.resetTimeoutMs) {
        this._transition('HALF_OPEN', 'Cooldown elapsed; probing service');
      } else {
        this.stats.shortCircuits += 1;
        if (typeof fallback === 'function') {
          this.stats.fallbacks += 1;
          return fallback(new Error(`Circuit breaker "${this.name}" is OPEN`));
        }
        throw new Error(`Circuit breaker "${this.name}" is OPEN`);
      }
    }

    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(fn),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Circuit "${this.name}" call timed out (${this.callTimeoutMs}ms)`)),
            this.callTimeoutMs
          );
        }),
      ]);
      clearTimeout(timer);
      this._onSuccess();
      return result;
    } catch (err) {
      clearTimeout(timer);
      this._onFailure(err);
      if (typeof fallback === 'function') {
        this.stats.fallbacks += 1;
        return fallback(err);
      }
      throw err;
    }
  }

  _onSuccess() {
    this.stats.successes += 1;
    this.consecutiveFailures = 0;
    if (this.state === 'HALF_OPEN') {
      this.consecutiveSuccesses += 1;
      if (this.consecutiveSuccesses >= this.successThreshold) {
        this._transition('CLOSED', 'Probe succeeded; recovered');
      }
    }
  }

  _onFailure(err) {
    this.stats.failures += 1;
    this.consecutiveFailures += 1;
    this.consecutiveSuccesses = 0;
    this.lastError = err?.message || String(err);

    if (this.state === 'HALF_OPEN') {
      this._transition('OPEN', 'Probe failed; re-opening');
    } else if (this.consecutiveFailures >= this.failureThreshold) {
      this._transition('OPEN', `Failure threshold (${this.failureThreshold}) reached`);
    }
  }

  trip(reason = 'Manually tripped by admin') {
    this.lastError = reason;
    this._transition('OPEN', reason);
  }

  reset() {
    this._transition('CLOSED', 'Manually reset by admin');
  }

  snapshot() {
    const remainingMs =
      this.state === 'OPEN' && this.openedAt
        ? Math.max(0, this.resetTimeoutMs - (Date.now() - this.openedAt))
        : 0;
    return {
      name: this.name,
      state: this.state,
      failureThreshold: this.failureThreshold,
      consecutiveFailures: this.consecutiveFailures,
      resetTimeoutMs: this.resetTimeoutMs,
      cooldownRemainingMs: remainingMs,
      lastError: this.lastError,
      lastTransitionAt: this.lastTransitionAt,
      stats: { ...this.stats },
    };
  }
}

export function getAllCircuitBreakers() {
  return [...registry.values()].map((b) => b.snapshot());
}

export function getCircuitBreaker(name) {
  return registry.get(name) || null;
}
