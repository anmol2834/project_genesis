import { createRequire } from 'node:module';
import { isIP } from 'node:net';
import type { LookupAddress, LookupOptions } from 'node:dns';

const require = createRequire(import.meta.url);
const dns = require('node:dns') as typeof import('node:dns');

const PATCH_MARKER = Symbol.for('proxipilot.dnsFallbackInstalled');
const DEFAULT_PUBLIC_SERVERS = ['1.1.1.1', '8.8.8.8', '9.9.9.9'];
const CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 256;
const RETRYABLE_DNS_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN']);

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

type ResolverFn = (
  hostname: string,
  family: 0 | 4 | 6,
) => Promise<LookupAddress[]>;

interface CacheEntry {
  expiresAt: number;
  addresses: LookupAddress[];
}

const fallbackCache = new Map<string, CacheEntry>();

/**
 * Only public multi-label hostnames qualify for DNS fallback.
 * Localhost, IP literals, single-label container names, and mDNS/internal suffixes
 * stay strictly on the OS resolver so intranet routing never leaks or changes.
 */
export function shouldFallbackPublicHost(hostname: string): boolean {
  const clean = hostname.trim().replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!clean) return false;
  if (isIP(clean) !== 0) return false;
  if (!clean.includes('.')) return false;
  if (
    clean === 'localhost' ||
    clean.endsWith('.localhost') ||
    clean.endsWith('.local') ||
    clean.endsWith('.internal')
  ) {
    return false;
  }
  return true;
}

function getConfiguredServers(): string[] | null {
  const raw = process.env.DNS_FALLBACK_SERVERS?.trim();
  if (!raw) return DEFAULT_PUBLIC_SERVERS;
  if (raw.toLowerCase() === 'off' || raw.toLowerCase() === 'false') return null;
  const parsed = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : null;
}

async function defaultResolvePublic(
  hostname: string,
  family: 0 | 4 | 6,
): Promise<LookupAddress[]> {
  const servers = getConfiguredServers();
  if (!servers) return [];

  const resolver = new dns.promises.Resolver({ timeout: 2500, tries: 1 });
  resolver.setServers(servers);

  const results: LookupAddress[] = [];
  if (family === 0 || family === 4) {
    try {
      const v4 = await resolver.resolve4(hostname);
      for (const ip of v4) results.push({ address: ip, family: 4 });
    } catch {
      /* fallback to IPv6 when requested or dual-stack */
    }
  }
  if ((family === 0 && results.length === 0) || family === 6) {
    try {
      const v6 = await resolver.resolve6(hostname);
      for (const ip of v6) results.push({ address: ip, family: 6 });
    } catch {
      /* handled below if results remain empty */
    }
  }
  return results;
}

function normalizeLookupArgs(
  optionsOrCallback: number | LookupOptions | LookupCallback | undefined,
  maybeCallback?: LookupCallback,
): {
  rawOptions: number | LookupOptions | undefined;
  family: 0 | 4 | 6;
  all: boolean;
  callback: LookupCallback;
} {
  if (typeof optionsOrCallback === 'function') {
    return {
      rawOptions: undefined,
      family: 0,
      all: false,
      callback: optionsOrCallback,
    };
  }
  if (typeof maybeCallback !== 'function') {
    throw new TypeError('The "callback" argument must be of type function');
  }
  if (typeof optionsOrCallback === 'number') {
    const family = optionsOrCallback === 4 || optionsOrCallback === 6 ? optionsOrCallback : 0;
    return { rawOptions: optionsOrCallback, family, all: false, callback: maybeCallback };
  }
  const opts = optionsOrCallback ?? {};
  const fam = opts.family === 4 || opts.family === 6 ? opts.family : 0;
  return {
    rawOptions: opts,
    family: fam,
    all: Boolean(opts.all),
    callback: maybeCallback,
  };
}

export function createLookupWithFallback(
  osLookup: typeof dns.lookup,
  resolvePublic: ResolverFn = defaultResolvePublic,
): typeof dns.lookup {
  const wrapped = function lookupWithFallback(
    hostname: string,
    optionsOrCallback?: number | LookupOptions | LookupCallback,
    maybeCallback?: LookupCallback,
  ): void {
    const { rawOptions, family, all, callback } = normalizeLookupArgs(
      optionsOrCallback,
      maybeCallback,
    );

    const invokeOs = () => {
      if (rawOptions === undefined) {
        return (osLookup as (h: string, cb: LookupCallback) => void)(hostname, onOsResult);
      }
      return (osLookup as (h: string, o: number | LookupOptions, cb: LookupCallback) => void)(
        hostname,
        rawOptions,
        onOsResult,
      );
    };

    const onOsResult: LookupCallback = (err, address, osFamily) => {
      if (!err || !RETRYABLE_DNS_CODES.has(err.code ?? '') || !shouldFallbackPublicHost(hostname)) {
        return callback(err, address, osFamily);
      }

      const key = `${hostname.toLowerCase()}:${family}`;
      const cached = fallbackCache.get(key);
      const now = Date.now();
      if (cached && cached.expiresAt > now) {
        if (all) return callback(null, cached.addresses);
        return callback(null, cached.addresses[0].address, cached.addresses[0].family);
      }

      void resolvePublic(hostname, family).then(
        (resolved) => {
          if (resolved.length === 0) {
            return callback(err, address, osFamily);
          }
          if (fallbackCache.size >= MAX_CACHE_ENTRIES) {
            fallbackCache.clear();
          }
          fallbackCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, addresses: resolved });
          if (all) return callback(null, resolved);
          return callback(null, resolved[0].address, resolved[0].family);
        },
        () => callback(err, address, osFamily),
      );
    };

    invokeOs();
  };

  Object.defineProperty(wrapped, PATCH_MARKER, { value: true, configurable: false });
  return wrapped as unknown as typeof dns.lookup;
}

/**
 * Patches Node's CJS DNS lookup so when the host OS DNS resolver rejects or drops
 * public hostnames (for example `*.aws.neon.tech` on carrier hotspot routers),
 * lookups fall back seamlessly to public resolvers without altering local routing.
 */
export function installDnsFallback(): void {
  if ((dns.lookup as unknown as Record<symbol, unknown>)[PATCH_MARKER]) {
    return;
  }
  const wrapped = createLookupWithFallback(dns.lookup.bind(dns));
  dns.lookup = wrapped;

  const promisesObj = dns.promises as {
    lookup: (
      hostname: string,
      options?: number | LookupOptions,
    ) => Promise<LookupAddress | LookupAddress[]>;
  };
  promisesObj.lookup = (hostname: string, options?: number | LookupOptions) =>
    new Promise((resolvePromise, rejectPromise) => {
      const cb: LookupCallback = (err, address, family) => {
        if (err) return rejectPromise(err);
        if (Array.isArray(address)) return resolvePromise(address);
        return resolvePromise({ address, family: family ?? 4 });
      };
      if (options === undefined) {
        (wrapped as unknown as (h: string, cb: LookupCallback) => void)(hostname, cb);
      } else {
        (wrapped as unknown as (h: string, o: number | LookupOptions, cb: LookupCallback) => void)(
          hostname,
          options,
          cb,
        );
      }
    });
}

export function clearDnsFallbackCacheForTests(): void {
  fallbackCache.clear();
}
