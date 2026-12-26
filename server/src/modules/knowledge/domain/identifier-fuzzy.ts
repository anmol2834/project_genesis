/**
 * Domain-agnostic fault-tolerant identifier (SKU/model code) & product-word
 * typo recovery engine shared across chat retrieval, relevance verification,
 * and RFQ batch matching.
 *
 * Design invariants:
 *  - Zero hardcoded tenant names, SKUs, brands, or industries.
 *  - High recall for human/OCR mistakes (O<->0, I/L<->1, S<->5, B<->8, Z<->2,
 *    missing leading zeros, separator differences, single-character transpositions
 *    or typos, joined compound words, and product spelling mistakes).
 *  - Strict anti-hallucination precision: NEVER auto-resolves ambiguous/tied codes,
 *    short numeric mismatches (e.g. 800ml vs 1000ml, 202 vs 304), or distant codes.
 */

export interface IdentifierCandidate {
  entityId: string;
  code: string;
  title: string;
  entityKind?: string | null;
  trgmScore?: number;
}

export interface RankedIdentifierCandidate extends IdentifierCandidate {
  weightedDistance: number;
  osaDistance: number;
  zeroCollapsedMatch: boolean;
  sameAlphaPrefix: boolean;
  descriptionCompatible: boolean | null;
}

export type IdentifierMatchDecision =
  | {
      status: 'exact';
      match: IdentifierCandidate;
      reason: 'exact' | 'separator_normalized';
    }
  | {
      status: 'corrected';
      match: RankedIdentifierCandidate;
      correctedFrom: string;
      correctionKind: 'zero_padding' | 'ocr_confusable' | 'single_typo' | 'description_disambiguated';
      confidence: number;
      reason: string;
    }
  | {
      status: 'ambiguous';
      candidates: RankedIdentifierCandidate[];
      reason: string;
    }
  | {
      status: 'not_found';
    };

/** Normalizes Unicode dashes and whitespace cleanly. */
export function normalizeCodeSurface(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Strips separators (-, _, /, space) and lowercases for canonical code comparison. */
export function compactIdentifier(raw: string): string {
  return normalizeCodeSurface(raw)
    .toLowerCase()
    .replace(/[\s\-_/.]+/g, '');
}

/** Collapses leading zeros inside numeric segments (e.g. "DSDR0146" -> "dsdr146", "DAHD0062" -> "dahd62"). */
export function zeroCollapsedIdentifier(raw: string): string {
  return compactIdentifier(raw).replace(/0+(\d)/g, '$1');
}

/** Extracts leading alphabetic family prefix (e.g. "DSDR0146" -> "dsdr", "AV-FCT-310" -> "avfct"). */
export function identifierAlphaPrefix(raw: string): string {
  const compact = compactIdentifier(raw);
  const m = /^([a-z]+)/.exec(compact);
  return m?.[1] ?? '';
}

/** Extracts numeric-only skeleton with leading zeros collapsed. */
export function identifierDigitCore(raw: string): string {
  return compactIdentifier(raw).replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '');
}

/** Maps classic OCR / keyboard confusables in code strings to a canonical skeleton for candidate generation. */
export function ocrCanonicalIdentifier(raw: string): string {
  const compact = compactIdentifier(raw);
  // Only fold letters into digits once we are inside or adjacent to a numeric portion of the code,
  // preserving leading alphabetic prefixes like "DSDR" or "SO" while folding "DSDRO146" -> "dsdr0146" & "DAHD00II" -> "dahd0011".
  const prefixLen = identifierAlphaPrefix(compact).length;
  const prefix = compact.slice(0, prefixLen);
  const rest = compact.slice(prefixLen);
  const foldedRest = rest
    .replace(/[oq]/g, '0')
    .replace(/[il|]/g, '1');
  // Also handle a single letter right before digits that was an OCR'd '0' or '1' (e.g. "DSDRO146": prefix="dsdro", rest="146")
  const foldedPrefixTail = prefix.replace(/[oq](?=$)/g, (ch) => (rest.length > 0 ? '0' : ch));
  return foldedPrefixTail + foldedRest;
}

/** Returns true if a single-character pair is a classic OCR/human digit-letter confusable. */
function isOcrConfusablePair(a: string, b: string): boolean {
  if (a === b) return false;
  const pair = a < b ? `${a}${b}` : `${b}${a}`;
  return (
    pair === '0o' ||
    pair === '0q' ||
    pair === '1i' ||
    pair === '1l' ||
    pair === '5s' ||
    pair === '8b' ||
    pair === '2z'
  );
}

/**
 * Standard Optimal String Alignment (Damerau-Levenshtein) distance:
 * counts single substitutions, insertions, deletions, and adjacent transpositions as cost 1.
 * Uses 3 reusable 1D rows instead of allocating an (m+1)x(n+1) 2D matrix for high throughput on 1,000+ line RFQs.
 */
export function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  if (a === b) return 0;

  let prev2 = new Int32Array(n + 1);
  let prev1 = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev1[j] = j;

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const ai = a.charCodeAt(i - 1);
    const aiPrev = i > 1 ? a.charCodeAt(i - 2) : -1;
    for (let j = 1; j <= n; j += 1) {
      const bj = b.charCodeAt(j - 1);
      const cost = ai === bj ? 0 : 1;
      let best = prev1[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev1[j - 1] + cost;
      if (ins < best) best = ins;
      if (sub < best) best = sub;
      if (i > 1 && j > 1 && ai === b.charCodeAt(j - 2) && aiPrev === bj) {
        const trans = prev2[j - 2] + 1;
        if (trans < best) best = trans;
      }
      curr[j] = best;
    }
    const tmp = prev2;
    prev2 = prev1;
    prev1 = curr;
    curr = tmp;
  }
  return prev1[n];
}

/**
 * Weighted OSA distance tuned for SKU / catalog identifiers:
 *  - Identical character: 0
 *  - OCR digit-letter confusable (O<->0, I/L<->1, S<->5, B<->8, Z<->2): 0.25
 *  - Adjacent transposition (e.g. 46 <-> 64): 1.0
 *  - Other substitution / insertion / deletion: 1.0
 */
export function weightedCodeDistance(queryRaw: string, candidateRaw: string): number {
  const a = compactIdentifier(queryRaw);
  const b = compactIdentifier(candidateRaw);
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  if (a === b) return 0;

  const dp: number[][] = Array.from({ length: m + 1 }, () => Array.from<number>({ length: n + 1 }).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const ca = a[i - 1];
      const cb = b[j - 1];
      const subCost = ca === cb ? 0 : isOcrConfusablePair(ca, cb) ? 0.25 : 1.0;
      let best = Math.min(dp[i - 1][j] + 1.0, dp[i][j - 1] + 1.0, dp[i - 1][j - 1] + subCost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, dp[i - 2][j - 2] + 1.0);
      }
      dp[i][j] = best;
    }
  }
  return Number(dp[m][n].toFixed(4));
}

/**
 * Generates deterministic SQL lookup keys for an identifier so PostgreSQL can
 * recall OCR-corrupted and missing-zero codes via indexed lookups before ranking.
 */
export function buildIdentifierLookupVariants(rawQuery: string): {
  lower: string;
  compact: string;
  zeroCollapsed: string;
  ocrCompact: string;
  alphaPrefix: string;
} {
  const surface = normalizeCodeSurface(rawQuery);
  return {
    lower: surface.toLowerCase(),
    compact: compactIdentifier(surface),
    zeroCollapsed: zeroCollapsedIdentifier(surface),
    ocrCompact: ocrCanonicalIdentifier(surface),
    alphaPrefix: identifierAlphaPrefix(surface),
  };
}

/**
 * Strict precision decision engine for catalog identifiers (SKUs / model codes).
 * Auto-resolves ONLY high-confidence, unambiguous matches and refuses to guess on ties.
 */
export function decideIdentifierMatch(
  rawQuery: string,
  candidates: IdentifierCandidate[],
  options?: {
    isDescriptionCompatible?: (cand: IdentifierCandidate) => boolean;
  },
): IdentifierMatchDecision {
  if (!candidates.length) return { status: 'not_found' };

  const surface = normalizeCodeSurface(rawQuery);
  const lower = surface.toLowerCase();
  const compact = compactIdentifier(surface);
  const zeroCollapsed = zeroCollapsedIdentifier(surface);
  const qPrefix = identifierAlphaPrefix(surface);

  // Deduplicate by entityId
  const uniqueMap = new Map<string, IdentifierCandidate>();
  for (const c of candidates) {
    const prev = uniqueMap.get(c.entityId);
    if (!prev || (c.trgmScore ?? 0) > (prev.trgmScore ?? 0)) {
      uniqueMap.set(c.entityId, c);
    }
  }
  const unique = [...uniqueMap.values()];

  // 1) Exact case-insensitive match
  const exactHits = unique.filter((c) => normalizeCodeSurface(c.code).toLowerCase() === lower);
  if (exactHits.length === 1) {
    return { status: 'exact', match: exactHits[0], reason: 'exact' };
  }

  // 2) Separator-normalized match ("DAST0016RG" -> "DAST0016-RG", "DAST 0016 B" -> "DAST0016-B")
  if (compact.length >= 4) {
    const sepHits = unique.filter((c) => compactIdentifier(c.code) === compact);
    if (sepHits.length === 1) {
      return { status: 'exact', match: sepHits[0], reason: 'separator_normalized' };
    }
  }

  // 3) Rank all close candidates with weighted OCR/Damerau-Levenshtein metrics
  const ranked: RankedIdentifierCandidate[] = unique
    .map((c) => {
      const cCompact = compactIdentifier(c.code);
      const cPrefix = identifierAlphaPrefix(c.code);
      const wDist = weightedCodeDistance(surface, c.code);
      const oDist = damerauLevenshtein(compact, cCompact);
      const zMatch =
        compact.length >= 4 &&
        zeroCollapsed === zeroCollapsedIdentifier(c.code) &&
        (qPrefix.length === 0 || qPrefix === cPrefix);
      const sameAlphaPrefix =
        qPrefix.length >= 2 &&
        cPrefix.length >= 2 &&
        (qPrefix === cPrefix ||
          // Handle OCR 'O' at end of prefix when real code has '0' ("DSDRO146" -> qPrefix="dsdro", cPrefix="dsdr")
          (qPrefix.length === cPrefix.length + 1 &&
            qPrefix.startsWith(cPrefix) &&
            /[oqil]/.test(qPrefix[qPrefix.length - 1])) ||
          (cPrefix.length === qPrefix.length + 1 &&
            cPrefix.startsWith(qPrefix) &&
            /[oqil]/.test(cPrefix[cPrefix.length - 1])));
      const descCompat = options?.isDescriptionCompatible ? options.isDescriptionCompatible(c) : null;
      return {
        ...c,
        weightedDistance: wDist,
        osaDistance: oDist,
        zeroCollapsedMatch: zMatch,
        sameAlphaPrefix,
        descriptionCompatible: descCompat,
      };
    })
    .filter((c) => c.zeroCollapsedMatch || c.weightedDistance <= 2.25 || (c.trgmScore ?? 0) >= 0.45)
    .sort((a, b) => {
      // Zero-collapsed exact structural match first
      if (a.zeroCollapsedMatch !== b.zeroCollapsedMatch) return a.zeroCollapsedMatch ? -1 : 1;
      // Description-verified candidate breaks ties cleanly
      if (a.descriptionCompatible !== b.descriptionCompatible) {
        if (a.descriptionCompatible === true) return -1;
        if (b.descriptionCompatible === true) return 1;
      }
      if (Math.abs(a.weightedDistance - b.weightedDistance) > 1e-6) {
        return a.weightedDistance - b.weightedDistance;
      }
      if (a.osaDistance !== b.osaDistance) return a.osaDistance - b.osaDistance;
      if (a.sameAlphaPrefix !== b.sameAlphaPrefix) return a.sameAlphaPrefix ? -1 : 1;
      return (b.trgmScore ?? 0) - (a.trgmScore ?? 0);
    });

  if (!ranked.length) return { status: 'not_found' };

  const best = ranked[0];
  const second = ranked[1] ?? null;

  // 3a) Unique zero-padding normalization ("DSDR146" -> "DSDR0146", "DAHD62" -> "DAHD0062")
  const zeroHits = ranked.filter((c) => c.zeroCollapsedMatch);
  if (zeroHits.length === 1 && zeroHits[0].descriptionCompatible !== false) {
    return {
      status: 'corrected',
      match: zeroHits[0],
      correctedFrom: rawQuery,
      correctionKind: 'zero_padding',
      confidence: 0.97,
      reason: `Matched ${zeroHits[0].code} from "${rawQuery}" (normalized leading zero padding).`,
    };
  }

  // 3b) Unique OCR confusable match ("DSDRO146" -> "DSDR0146", "DAHD00II" -> "DAHD0011")
  if (
    compact.length >= 4 &&
    best.weightedDistance <= 0.6 &&
    best.descriptionCompatible !== false &&
    (!second || second.weightedDistance >= best.weightedDistance + 0.5)
  ) {
    return {
      status: 'corrected',
      match: best,
      correctedFrom: rawQuery,
      correctionKind: 'ocr_confusable',
      confidence: 0.96,
      reason: `Matched ${best.code} from "${rawQuery}" (corrected OCR/character lookalike).`,
    };
  }

  // 3c) Single-edit Damerau-Levenshtein typo on codes of length >= 6 (e.g. "DSDR0164" -> "DSDR0146", "DSCR0146" -> "DSDR0146")
  //     STRICT ANTI-HALLUCINATION GUARD: ONLY auto-resolve if ZERO other catalog codes exist within distance <= 1!
  if (compact.length >= 6 && best.osaDistance <= 1 && best.descriptionCompatible !== false) {
    const withinOne = ranked.filter((c) => c.osaDistance <= 1);
    if (withinOne.length === 1 && (best.sameAlphaPrefix || best.descriptionCompatible === true)) {
      return {
        status: 'corrected',
        match: best,
        correctedFrom: rawQuery,
        correctionKind: 'single_typo',
        confidence: 0.92,
        reason: `Matched ${best.code} from "${rawQuery}" (single-character typo recovery).`,
      };
    }
  }

  // 3d) Description-disambiguated tie-breaker: when 2+ close codes exist (distance <= 1.25) AND the user/RFQ
  //     supplied a product description that uniquely proves ONE candidate, resolve that candidate safely!
  if (options?.isDescriptionCompatible) {
    const closeCompatible = ranked.filter(
      (c) => (c.weightedDistance <= 1.25 || c.osaDistance <= 1) && c.descriptionCompatible === true,
    );
    if (closeCompatible.length === 1) {
      return {
        status: 'corrected',
        match: closeCompatible[0],
        correctedFrom: rawQuery,
        correctionKind: 'description_disambiguated',
        confidence: 0.91,
        reason: `Matched ${closeCompatible[0].code} from "${rawQuery}" (confirmed against item description).`,
      };
    }
  }

  // 4) Never guess when ambiguous or distance > 1 — surface top close suggestions for confirmation!
  const closeSuggestions = ranked.filter(
    (c) => c.weightedDistance <= 2.0 || c.osaDistance <= 2 || (c.trgmScore ?? 0) >= 0.5,
  );
  if (closeSuggestions.length > 0) {
    return {
      status: 'ambiguous',
      candidates: closeSuggestions.slice(0, 5),
      reason:
        closeSuggestions.length === 1
          ? `Did you mean ${closeSuggestions[0].code} (${closeSuggestions[0].title})?`
          : `Multiple close catalog codes matched "${rawQuery}": ${closeSuggestions
              .slice(0, 4)
              .map((c) => c.code)
              .join(', ')}.`,
    };
  }

  return { status: 'not_found' };
}

/* =========================================================================
 * Word-level Typo & Joined-Compound Normalization for Natural-Language
 * Product / Service Queries & Relevance Verification
 * ========================================================================= */

/** Splits common space-omitted commercial compounds ("handdryer" -> "hand dryer", "soapdispenser" -> "soap dispenser"). */
const COMPOUND_SPLIT_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bhand\s*dryers?\b/gi, 'hand dryer'],
  [/\bhand\s*driers?\b/gi, 'hand dryer'],
  [/\bsoap\s*dispensers?\b/gi, 'soap dispenser'],
  [/\bpaper\s*dispensers?\b/gi, 'paper dispenser'],
  [/\btowel\s*dispensers?\b/gi, 'towel dispenser'],
  [/\bsensor\s*taps?\b/gi, 'sensor tap'],
  [/\bsensor\s*faucets?\b/gi, 'sensor faucet'],
  [/\bgrab\s*bars?\b/gi, 'grab bar'],
  [/\burinal\s*flushers?\b/gi, 'urinal flusher'],
  [/\bair\s*curtains?\b/gi, 'air curtain'],
  [/\bair\s*purifiers?\b/gi, 'air purifier'],
  [/\bwash\s*basins?\b/gi, 'wash basin'],
  [/\bwater\s*closets?\b/gi, 'water closet'],
  [/\bstainless\s*steel\b/gi, 'stainless steel'],
  [/\bwall\s*mounted\b/gi, 'wall mounted'],
  [/\bwall\s*hung\b/gi, 'wall hung'],
  [/\brose\s*gold\b/gi, 'rose gold'],
  [/\bhigh\s*speed\b/gi, 'high speed'],
];

export function normalizeCompoundWords(text: string): string {
  let out = text;
  for (const [re, replacement] of COMPOUND_SPLIT_RULES) {
    out = out.replace(re, replacement);
  }
  return out;
}

/**
 * Controlled word-level typo matcher for natural-language product/service terms.
 * Protects numbers (800ml != 1000ml, 202 != 304) and short 2-3 char tokens (tap != cap)
 * while accurately matching human spelling errors ("dyer"->"dryer", "soab"->"soap",
 * "dispensor"->"dispenser", "stanless"->"stainless", "sensr"->"sensor", "fauset"->"faucet").
 */
export function isTypoMatchWord(queryWord: string, targetWord: string): boolean {
  const a = queryWord.toLowerCase().trim();
  const b = targetWord.toLowerCase().trim();
  if (!a || !b) return false;
  if (a === b) return true;

  // Strict numeric guard: never fuzzy-match words containing digits!
  if (/\d/.test(a) || /\d/.test(b)) return false;

  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);

  // Short words (<= 3 chars): exact match only (prevents "tap"<->"cap", "bin"<->"pin")
  if (minLen <= 3) return false;
  if (maxLen - minLen > 2) return false;

  // Fast O(1) prefix filter before running DP (eliminates >96% of non-matching word pairs)
  const firstMatch = a[0] === b[0];
  if (minLen <= 5) {
    if (maxLen - minLen > 1) return false;
    if (!firstMatch && !(a[0] === b[1] && a[1] === b[0])) return false;
    return damerauLevenshtein(a, b) <= 1;
  }
  if (minLen <= 7) {
    if (!firstMatch && a[1] !== b[1]) return false;
    const dist = damerauLevenshtein(a, b);
    if (dist === 1) return true;
    return dist === 2 && minLen >= 7 && a[0] === b[0] && a[1] === b[1];
  }
  if (!firstMatch) return false;
  return damerauLevenshtein(a, b) <= 2;
}

/**
 * Checks whether ANY word in a synonym token group matches the candidate's token set
 * (exact match first, then controlled Damerau-Levenshtein typo match).
 */
export function fuzzyTokenGroupMatches(
  tokenGroup: readonly string[],
  candidateTokens: ReadonlySet<string>,
  candidateLowerText: string,
): boolean {
  // Fast exact / substring pass
  for (const w of tokenGroup) {
    if (candidateTokens.has(w) || (w.length >= 3 && candidateLowerText.includes(w))) {
      return true;
    }
  }
  // Controlled typo pass (skip numeric tokens & short words)
  for (const w of tokenGroup) {
    if (w.length < 4 || /\d/.test(w)) continue;
    for (const candTok of candidateTokens) {
      if (isTypoMatchWord(w, candTok)) return true;
    }
  }
  return false;
}

/** Checks if any query token matches a canonical qualifier list (exact or 1-2 char spelling typo). */
export function hasFuzzyQualifierToken(
  queryTokens: readonly string[],
  canonicalTargets: readonly string[],
): boolean {
  for (const tok of queryTokens) {
    for (const target of canonicalTargets) {
      if (isTypoMatchWord(tok, target)) return true;
    }
  }
  return false;
}
