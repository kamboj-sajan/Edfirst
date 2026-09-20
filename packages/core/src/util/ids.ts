import { randomUUID, createHash } from 'node:crypto';

export const newId = (prefix: string): string => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;

export const sha256Hex = (input: string | Uint8Array): string =>
  createHash('sha256').update(input).digest('hex');

/** Stable key for idempotent writes. Order-independent for the parts given. */
export const idempotencyKey = (...parts: (string | number | undefined)[]): string =>
  sha256Hex(parts.filter((p) => p !== undefined).join('\u0000')).slice(0, 32);

/** Deterministic, seeded pseudo-random source. Demo content must be identical
 *  on every machine, so nothing in demo mode may use Math.random. */
export class SeededRandom {
  private state: number;
  constructor(seed: string | number) {
    const s = typeof seed === 'number' ? seed : parseInt(sha256Hex(seed).slice(0, 8), 16);
    this.state = s >>> 0 || 1;
  }
  next(): number {
    // xorshift32
    let x = this.state;
    x ^= x << 13; x >>>= 0;
    x ^= x >> 17;
    x ^= x << 5; x >>>= 0;
    this.state = x;
    return x / 0xffffffff;
  }
  int(min: number, max: number): number {
    return Math.floor(this.next() * (max - min + 1)) + min;
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)] as T;
  }
}
