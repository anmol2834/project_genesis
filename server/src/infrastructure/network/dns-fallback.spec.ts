import type { LookupAddress, LookupOptions } from 'node:dns';
import {
  clearDnsFallbackCacheForTests,
  createLookupWithFallback,
  shouldFallbackPublicHost,
} from './dns-fallback.js';

describe('dns-fallback', () => {
  beforeEach(() => {
    clearDnsFallbackCacheForTests();
  });

  it('allows fallback only for multi-label public hostnames', () => {
    expect(shouldFallbackPublicHost('ep-still-lab-pooler.c-5.aws.neon.tech')).toBe(true);
    expect(shouldFallbackPublicHost('localhost')).toBe(false);
    expect(shouldFallbackPublicHost('db.local')).toBe(false);
    expect(shouldFallbackPublicHost('redis.internal')).toBe(false);
    expect(shouldFallbackPublicHost('postgres')).toBe(false);
    expect(shouldFallbackPublicHost('127.0.0.1')).toBe(false);
    expect(shouldFallbackPublicHost('::1')).toBe(false);
  });

  it('uses OS result directly when OS lookup succeeds', async () => {
    const fallbackFn = vi.fn<() => Promise<LookupAddress[]>>();
    const osLookup = ((
      _h: string,
      optsOrCb: number | LookupOptions | ((e: NodeJS.ErrnoException | null, a: string, f?: number) => void),
      maybeCb?: (e: NodeJS.ErrnoException | null, a: string, f?: number) => void,
    ) => {
      const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb!;
      cb(null, '10.0.0.5', 4);
    }) as unknown as typeof import('node:dns').lookup;

    const lookup = createLookupWithFallback(osLookup, fallbackFn);
    const result = await new Promise<{ address: string; family?: number }>((resolve, reject) => {
      lookup('ep-still-lab.aws.neon.tech', (err, address, family) => {
        if (err) reject(err);
        else resolve({ address: String(address), family });
      });
    });

    expect(result).toEqual({ address: '10.0.0.5', family: 4 });
    expect(fallbackFn).not.toHaveBeenCalled();
  });

  it('falls back cleanly when OS lookup returns ENOTFOUND on a public domain', async () => {
    const fallbackFn = vi.fn(async () => [{ address: '54.255.3.74', family: 4 as const }]);
    const osLookup = ((
      hostname: string,
      optsOrCb: number | LookupOptions | ((e: NodeJS.ErrnoException | null, a: string, f?: number) => void),
      maybeCb?: (e: NodeJS.ErrnoException | null, a: string, f?: number) => void,
    ) => {
      const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb!;
      const err = Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
      cb(err, '', undefined);
    }) as unknown as typeof import('node:dns').lookup;

    const lookup = createLookupWithFallback(osLookup, fallbackFn);
    const single = await new Promise<{ address: string; family?: number }>((resolve, reject) => {
      lookup('ep-still-lab.aws.neon.tech', (err, address, family) => {
        if (err) reject(err);
        else resolve({ address: String(address), family });
      });
    });
    expect(single).toEqual({ address: '54.255.3.74', family: 4 });
    expect(fallbackFn).toHaveBeenCalledTimes(1);

    // Second lookup for same host+family hits the in-memory fallback cache.
    const allRes = await new Promise<LookupAddress[]>((resolve, reject) => {
      lookup('ep-still-lab.aws.neon.tech', { all: true }, (err, addresses) => {
        if (err) reject(err);
        else resolve(addresses);
      });
    });
    expect(allRes).toEqual([{ address: '54.255.3.74', family: 4 }]);
    expect(fallbackFn).toHaveBeenCalledTimes(1);
  });

  it('never uses public fallback for local hostnames on ENOTFOUND', async () => {
    const fallbackFn = vi.fn(async () => [{ address: '54.255.3.74', family: 4 as const }]);
    const osLookup = ((
      hostname: string,
      optsOrCb: number | LookupOptions | ((e: NodeJS.ErrnoException | null, a: string, f?: number) => void),
      maybeCb?: (e: NodeJS.ErrnoException | null, a: string, f?: number) => void,
    ) => {
      const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb!;
      const err = Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
      cb(err, '', undefined);
    }) as unknown as typeof import('node:dns').lookup;

    const lookup = createLookupWithFallback(osLookup, fallbackFn);
    await expect(
      new Promise((resolve, reject) => {
        lookup('postgres.local', (err, addr) => (err ? reject(err) : resolve(addr)));
      }),
    ).rejects.toThrow('ENOTFOUND');
    expect(fallbackFn).not.toHaveBeenCalled();
  });
});
