import { randomBytes } from 'node:crypto';

export const RESERVED_SLUGS = new Set([
  'admin', 'api', 'app', 'auth', 'billing', 'dashboard', 'docs', 'help', 'invite',
  'login', 'logout', 'new', 'onboarding', 'settings', 'signup', 'support', 'w',
  'workspace', 'workspaces', 'www',
]);

const MAX_SLUG = 48;

/** Lowercase ASCII, digits and single hyphens; 3–48 chars. */
export function normalizeSlug(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG)
    .replace(/-+$/g, '');
}

export function isUsableSlug(slug: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/.test(slug) && !RESERVED_SLUGS.has(slug);
}

/** Deterministic candidates first (retries stay stable), then random suffixes. */
export function slugCandidates(base: string): string[] {
  let root = normalizeSlug(base);
  if (root.length < 3) root = `${root || 'workspace'}-team`.replace(/^-/, '');
  if (RESERVED_SLUGS.has(root)) root = `${root}-team`;
  const trim = (suffix: string) => `${root.slice(0, MAX_SLUG - suffix.length).replace(/-+$/g, '')}${suffix}`;
  const candidates = [root];
  for (let n = 2; n <= 6; n += 1) candidates.push(trim(`-${n}`));
  for (let n = 0; n < 4; n += 1) candidates.push(trim(`-${randomBytes(3).toString('hex')}`));
  return candidates.filter(isUsableSlug);
}
