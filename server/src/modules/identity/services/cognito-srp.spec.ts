import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  modPow,
  padHex,
  SRP_G,
  SRP_K,
  SRP_N,
  srpHkdf,
  srpPoolName,
  SrpSession,
  srpSignature,
  srpTimestamp,
  srpU,
  srpX,
} from './cognito-srp.js';

function probablePrime(n: bigint, rounds = 8): boolean {
  let d = n - 1n;
  let r = 0;
  while (d % 2n === 0n) {
    d /= 2n;
    r += 1;
  }
  for (let i = 0; i < rounds; i += 1) {
    const a = 2n + (BigInt(`0x${randomBytes(32).toString('hex')}`) % (n - 4n));
    let x = modPow(a, d, n);
    if (x === 1n || x === n - 1n) continue;
    let composite = true;
    for (let j = 1; j < r; j += 1) {
      x = (x * x) % n;
      if (x === n - 1n) {
        composite = false;
        break;
      }
    }
    if (composite) return false;
  }
  return true;
}

describe('Cognito SRP', () => {
  it('uses the RFC 5054 3072-bit safe prime', () => {
    expect(SRP_N.toString(2)).toHaveLength(3072);
    expect(probablePrime(SRP_N, 4)).toBe(true);
    expect(probablePrime((SRP_N - 1n) / 2n, 4)).toBe(true);
  });

  it('pads hex like Java BigInteger', () => {
    expect(padHex(0x2n)).toBe('02');
    expect(padHex(0x7fn)).toBe('7f');
    expect(padHex(0x80n)).toBe('0080');
    expect(padHex(0xabcn)).toBe('0abc');
  });

  it('formats the timestamp exactly as Cognito expects', () => {
    expect(srpTimestamp(new Date(Date.UTC(2026, 11, 7, 0, 9, 3)))).toBe('Mon Dec 7 00:09:03 UTC 2026');
    expect(srpTimestamp(new Date(Date.UTC(2027, 0, 15, 13, 45, 0)))).toBe('Fri Jan 15 13:45:00 UTC 2027');
  });

  it('derives the pool name from the issuer', () => {
    expect(srpPoolName('https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_AbC123')).toBe('AbC123');
    expect(srpPoolName('http://127.0.0.1:5000')).toBe('local');
  });

  it('produces a signature the server side of SRP accepts, and a wrong password does not', () => {
    const pool = 'AbC123';
    const userId = 'pp-user-1';
    const password = 'Correct-Horse-9';
    const saltHex = randomBytes(16).toString('hex');
    // Server side: verifier v = g^x, B = k*v + g^b.
    const v = modPow(SRP_G, srpX(pool, userId, password, saltHex), SRP_N);
    const b = BigInt(`0x${randomBytes(128).toString('hex')}`);
    const B = (SRP_K * v + modPow(SRP_G, b, SRP_N)) % SRP_N;
    const secretBlock = randomBytes(64).toString('base64');
    const now = new Date();

    const answer = (pw: string) => {
      const client = new SrpSession(pool);
      const claim = client.passwordVerifier({ userId, password: pw, saltHex, srpBHex: B.toString(16), secretBlock }, now);
      const u = srpU(client.A, B);
      const S = modPow(client.A * modPow(v, u, SRP_N), b, SRP_N);
      const expected = srpSignature(srpHkdf(S, u), pool, userId, secretBlock, claim.TIMESTAMP);
      return { claim, expected };
    };

    const good = answer(password);
    expect(good.claim.PASSWORD_CLAIM_SECRET_BLOCK).toBe(secretBlock);
    expect(good.claim.PASSWORD_CLAIM_SIGNATURE).toBe(good.expected);
    const bad = answer('Wrong-Pass-99');
    expect(bad.claim.PASSWORD_CLAIM_SIGNATURE).not.toBe(bad.expected);
  });

  it('rejects a malicious SRP_B of zero mod N', () => {
    const client = new SrpSession('p');
    expect(() =>
      client.passwordVerifier({ userId: 'u', password: 'x', saltHex: '01', srpBHex: SRP_N.toString(16), secretBlock: '' }),
    ).toThrow();
  });
});
