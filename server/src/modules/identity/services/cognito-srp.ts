import { createHash, createHmac, randomBytes } from 'node:crypto';

/**
 * Client side of Cognito's Secure Remote Password flow (USER_SRP_AUTH):
 * SRP-6a over the RFC 5054 3072-bit group with SHA-256, plus Cognito's HKDF
 * ("Caldera Derived Key") and PASSWORD_VERIFIER signature. The password never
 * leaves this process; Cognito only receives a proof that we know it.
 *
 * Mirrors the AuthenticationHelper of the official Amplify / Cognito SDKs.
 */

// RFC 5054, 3072-bit group. Its primality is checked by the unit tests.
export const SRP_N_HEX =
  'FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD' +
  'EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED' +
  'EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F' +
  '83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B' +
  'E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA0510' +
  '15728E5A8AAAC42DAD33170D04507A33A85521ABDF1CBA64ECFB850458DBEF0A8AEA71575D060C7DB3970F85A6E1E4C7' +
  'ABF5AE8CDB0933D71E8C94E04A25619DCEE3D2261AD2EE6BF12FFA06D98A0864D87602733EC86A64521F2B18177B200C' +
  'BBE117577A615D6C770988C0BAD946E208E24FA074E5AB3143DB5BFCE0FD108E4B82D120A93AD2CAFFFFFFFFFFFFFFFF';

export const SRP_N = BigInt(`0x${SRP_N_HEX}`);
export const SRP_G = 2n;

export function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let b = ((base % modulus) + modulus) % modulus;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    b = (b * b) % modulus;
    e >>= 1n;
  }
  return result;
}

/** Even-length hex with a leading 00 when the high bit is set (Java BigInteger semantics, as Cognito expects). */
export function padHex(value: bigint): string {
  let hex = value.toString(16);
  if (hex.length % 2 !== 0) hex = `0${hex}`;
  if (/^[89a-f]/i.test(hex)) hex = `00${hex}`;
  return hex;
}

export const hexHash = (hex: string): string => createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex');
const toBig = (hex: string): bigint => BigInt(`0x${hex}`);

export const SRP_K = toBig(hexHash(`${padHex(SRP_N)}${padHex(SRP_G)}`));

/** x = H(salt | H(poolName | userId | ":" | password)) */
export function srpX(poolName: string, userId: string, password: string, saltHex: string): bigint {
  const inner = createHash('sha256').update(`${poolName}${userId}:${password}`, 'utf8').digest('hex');
  return toBig(hexHash(padHex(toBig(saltHex)) + inner));
}

export function srpU(A: bigint, B: bigint): bigint {
  return toBig(hexHash(padHex(A) + padHex(B)));
}

/** Cognito's 16-byte HKDF over the shared secret S, salted with u. */
export function srpHkdf(S: bigint, u: bigint): Buffer {
  const prk = createHmac('sha256', Buffer.from(padHex(u), 'hex')).update(Buffer.from(padHex(S), 'hex')).digest();
  const info = Buffer.concat([Buffer.from('Caldera Derived Key', 'utf8'), Buffer.from([1])]);
  return createHmac('sha256', prk).update(info).digest().subarray(0, 16);
}

/** "Tue Dec 7 00:19:30 UTC 2026": day not zero-padded, as Cognito requires. */
export function srpTimestamp(now = new Date()): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const p = (n: number) => String(n).padStart(2, '0');
  return `${days[now.getUTCDay()]} ${months[now.getUTCMonth()]} ${now.getUTCDate()} ${p(now.getUTCHours())}:${p(now.getUTCMinutes())}:${p(now.getUTCSeconds())} UTC ${now.getUTCFullYear()}`;
}

export function srpSignature(key: Buffer, poolName: string, userId: string, secretBlockB64: string, timestamp: string): string {
  return createHmac('sha256', key)
    .update(
      Buffer.concat([
        Buffer.from(poolName, 'utf8'),
        Buffer.from(userId, 'utf8'),
        Buffer.from(secretBlockB64, 'base64'),
        Buffer.from(timestamp, 'utf8'),
      ]),
    )
    .digest('base64');
}

/** The pool name used in SRP is the part of the user-pool ID after the underscore. */
export function srpPoolName(issuerUrl: string | undefined): string {
  if (!issuerUrl) return 'local';
  const last = new URL(issuerUrl).pathname.split('/').filter(Boolean).pop();
  return last?.split('_').pop() || 'local';
}

export class SrpSession {
  private readonly a: bigint;
  readonly A: bigint;

  constructor(private readonly poolName: string) {
    let a: bigint;
    let A: bigint;
    do {
      a = toBig(randomBytes(128).toString('hex'));
      A = modPow(SRP_G, a, SRP_N);
    } while (A % SRP_N === 0n);
    this.a = a;
    this.A = A;
  }

  get srpA(): string {
    return this.A.toString(16);
  }

  /** Answers Cognito's PASSWORD_VERIFIER challenge. */
  passwordVerifier(params: { userId: string; password: string; saltHex: string; srpBHex: string; secretBlock: string }, now = new Date()) {
    const B = toBig(params.srpBHex);
    if (B % SRP_N === 0n) throw new Error('Invalid SRP_B from the identity provider');
    const u = srpU(this.A, B);
    if (u === 0n) throw new Error('Invalid SRP parameters');
    const x = srpX(this.poolName, params.userId, params.password, params.saltHex);
    const base = (((B - SRP_K * modPow(SRP_G, x, SRP_N)) % SRP_N) + SRP_N) % SRP_N;
    const S = modPow(base, this.a + u * x, SRP_N);
    const timestamp = srpTimestamp(now);
    return {
      PASSWORD_CLAIM_SECRET_BLOCK: params.secretBlock,
      PASSWORD_CLAIM_SIGNATURE: srpSignature(srpHkdf(S, u), this.poolName, params.userId, params.secretBlock, timestamp),
      TIMESTAMP: timestamp,
    };
  }
}
