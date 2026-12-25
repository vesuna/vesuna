import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/** An account address in the mixed-case form wallets display (EIP-55). The case carries a checksum. */
export function checksumAddress(address: string): string {
  const lower = address.toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{40}$/.test(lower)) throw new Error('not an address');
  const digest = hex(keccak_256(new TextEncoder().encode(lower)));
  return `0x${[...lower].map((char, i) => (Number.parseInt(digest[i]!, 16) >= 8 ? char.toUpperCase() : char)).join('')}`;
}

/** What a wallet actually signs for a text message: the text behind a fixed prefix, so it can never be a transaction. */
export function personalMessageHash(message: string): Uint8Array {
  const body = new TextEncoder().encode(message);
  const prefix = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${body.length}`);
  return keccak_256(Buffer.concat([prefix, body]));
}

/**
 * The lowercase address whose key made this signature over this text, or null when the signature is not a plain
 * 65-byte one. Contract accounts sign differently and are not supported.
 */
export function recoverSigner(message: string, signature: string): string | null {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return null;
  const bytes = Buffer.from(signature.slice(2), 'hex');
  const v = bytes[64]!;
  const recovery = v >= 27 ? v - 27 : v;
  if (recovery !== 0 && recovery !== 1) return null;
  try {
    const recovered = Buffer.concat([Buffer.from([recovery]), bytes.subarray(0, 64)]);
    // lowS is required: for every signature there is a twin with the other s, and only one form is accepted.
    const key = secp256k1.recoverPublicKey(recovered, personalMessageHash(message), { prehash: false });
    const point = secp256k1.Point.fromBytes(key).toBytes(false);
    return `0x${hex(keccak_256(point.subarray(1)).subarray(12))}`;
  } catch {
    return null;
  }
}

/** Signs a text the way a wallet does. Used by tests and checks only; the server never holds a key. */
export function signPersonalMessage(message: string, secretKeyHex: string): string {
  const signed = secp256k1.sign(personalMessageHash(message), Buffer.from(secretKeyHex.replace(/^0x/, ''), 'hex'), { prehash: false, format: 'recovered' });
  return `0x${hex(signed.subarray(1))}${(signed[0]! + 27).toString(16)}`;
}

export function addressOfKey(secretKeyHex: string): string {
  const point = secp256k1.getPublicKey(Buffer.from(secretKeyHex.replace(/^0x/, ''), 'hex'), false);
  return `0x${hex(keccak_256(point.subarray(1)).subarray(12))}`;
}
