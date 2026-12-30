import { CircuitBreaker } from '../utils/circuitBreaker.js';

export const paymentBreaker = new CircuitBreaker({
  name: 'payment-gateway',
  failureThreshold: 3,
  successThreshold: 2,
  resetTimeoutMs: 20000,
  callTimeoutMs: 4000,
});
