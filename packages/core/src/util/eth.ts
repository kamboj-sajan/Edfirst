/**
 * Minimal EVM signature verification.
 *
 * Wallet ownership is proved with a personal_sign over a server-issued nonce.
 * Verifying it locally — rather than trusting the address the client sent —
 * is what stops one account claiming another's wallet. The same code runs in
 * demo and connected mode; only the chain the address later transacts on
 * differs.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';

const hexToBytes = (hex: string): Uint8Array => {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) throw new Error('invalid hex');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
};

const bytesToHex = (bytes: Uint8Array): string =>
  '0x' + Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');

/** EIP-191 personal_sign digest. */
export function personalSignDigest(message: string): Uint8Array {
  const body = new TextEncoder().encode(message);
  const prefix = new TextEncoder().encode(`\u0019Ethereum Signed Message:\n${body.length}`);
  const joined = new Uint8Array(prefix.length + body.length);
  joined.set(prefix, 0);
  joined.set(body, prefix.length);
  return keccak_256(joined);
}

/** EIP-55 checksummed address for display. */
export function toChecksumAddress(address: string): string {
  const lower = address.toLowerCase().replace(/^0x/, '');
  const hash = keccak_256(new TextEncoder().encode(lower));
  let out = '0x';
  for (let i = 0; i < lower.length; i++) {
    const nibble = (hash[Math.floor(i / 2)]! >> (i % 2 === 0 ? 4 : 0)) & 0x0f;
    const ch = lower[i]!;
    out += nibble >= 8 ? ch.toUpperCase() : ch;
  }
  return out;
}

/** Recovers the signer, or undefined if the signature is malformed. */
export function recoverPersonalSigner(message: string, signature: string): string | undefined {
  try {
    const sig = hexToBytes(signature);
    if (sig.length !== 65) return undefined;
    const r = sig.slice(0, 32);
    const s = sig.slice(32, 64);
    let v = sig[64]!;
    if (v >= 27) v -= 27;
    if (v !== 0 && v !== 1) return undefined;

    const compact = new Uint8Array(64);
    compact.set(r, 0);
    compact.set(s, 32);

    const parsed = secp256k1.Signature.fromBytes(compact, 'compact').addRecoveryBit(v);
    const point = parsed.recoverPublicKey(personalSignDigest(message));
    const pub = point.toBytes(false).slice(1); // drop the 0x04 prefix
    return bytesToHex(keccak_256(pub).slice(-20));
  } catch {
    return undefined;
  }
}

export function verifyPersonalSignature(address: string, message: string, signature: string): boolean {
  const recovered = recoverPersonalSigner(message, signature);
  return !!recovered && recovered.toLowerCase() === address.toLowerCase();
}

export { bytesToHex, hexToBytes };
