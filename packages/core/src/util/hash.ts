import { keccak_256 } from '@noble/hashes/sha3.js';
import type { GoalTerms } from '../types.js';

const toHex = (bytes: Uint8Array): string =>
  '0x' + Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');

export function keccak256Hex(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  return toHex(keccak_256(bytes));
}

/**
 * Canonical JSON: object keys sorted recursively, no insignificant whitespace.
 * The server and the contract must agree byte-for-byte on what was hashed, so
 * the encoding cannot depend on property insertion order.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/**
 * The bytes32 written on chain. Immutable once a commitment exists: any change
 * to the terms produces a different hash, so a goal cannot be quietly rewritten
 * after the stake is placed.
 */
export function goalTermsHash(terms: GoalTerms): string {
  return keccak256Hex(canonicalJson(terms));
}
