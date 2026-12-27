/**
 * Shared, domain-agnostic product/service relevance, role, qualifier,
 * and variant-resolution verifier for BOTH chat discovery and RFQ matching.
 *
 * Core invariant:
 *   Ranking (FTS / trigram / pgvector RRF) produces CANDIDATES.
 *   Identity, inventory role, head-item match, mandatory qualifiers, and
 *   commercial eligibility are verified explicitly before any candidate
 *   may be displayed as verified or entered into a quotation.
 *
 * Never hardcodes tenant names, SKUs, prices, or catalogue rows.
 */
import { inferOfferingRole, type CapabilityRole } from '../services/knowledge-capability.service.js';
import {
  fuzzyTokenGroupMatches,
  hasFuzzyQualifierToken,
  isTypoMatchWord,
  normalizeCompoundWords,
} from './identifier-fuzzy.js';

export type RequestedOfferingRole =
  | 'complete_equipment'
  | 'spare_part'
  | 'component'
  | 'accessory'
  | 'service'
  | 'consumable';

export interface NumericSpecConstraint {
  kind: 'magnification' | 'volume_ml' | 'power_w' | 'weight_kg';
  operator: '>=' | '>' | '<=' | '<' | '=';
  value: number;
  raw: string;
}

export interface AnalyzedDemand {
  rawQuery: string;
  normalizedQuery: string;
  requestedRole: RequestedOfferingRole;
  headTokenGroups: string[][];
  allMeaningfulTokens: string[];
  qualifiers: {
    automaticOrSensor: boolean;
    manualOperation: boolean;
    stainlessSteel: boolean;
    wallHung: boolean;
    wallMountedPreferred: boolean;
    commercialGrade: boolean;
    dualSided: boolean;
    oneSided: boolean;
    cordlessOrWireless: boolean;
    standaloneUnit: boolean;
    excludeConcealedBody: boolean;
    excludeWaterCloset: boolean;
    excludeToiletPaper: boolean;
    requiresCompatibilityProof: boolean;
  };
  numericConstraints: NumericSpecConstraint[];
  explicitPreferences: string[];
  softPreferences: string[];
}

export interface VerifiableCandidate {
  entityId?: string | null;
  entityKind?: string | null;
  code?: string | null;
  title?: string | null;
  categorySlug?: string | null;
  score?: number;
  contentSnippets?: string[];
  facts?: Array<{
    fieldKey: string;
    valueText?: string | null;
    valueNumeric?: string | null;
    valueState?: string;
  }>;
  observations?: Array<{
    kind: string;
    amount?: string | null;
    valueState?: string;
  }>;
  capabilities?: Array<{
    conceptKey: string;
    conceptLabel: string;
    role: CapabilityRole;
    polarity: string;
  }>;
}

export type CandidateRelevanceVerdict =
  | {
      accepted: true;
      matchStrength: 'exact' | 'strong' | 'standard';
      role: CapabilityRole;
      /** Higher means the candidate explicitly confirms more requested polarity/numeric/spec constraints. */
      constraintScore: number;
      /** True when source metadata explicitly marks this item as Finish Goods / complete_equipment (not noisy Spare Parts). */
      isPrimaryCompleteGoods: boolean;
      reasons: string[];
    }
  | { accepted: false; reasonCode: string; reason: string; needsCompatibilityClarification?: boolean };

const SELECTABLE_KINDS = new Set(['product_variant', 'service_offering', 'product_family', 'offer']);

const ACCOUNTING_NON_SELLABLE_RE =
  /^(?:discount|discounts|subtotal|sub[\s-]?total|grand\s+total|total|tax|gst|cgst|sgst|igst|vat|shipping|freight|delivery\s+charges?|rounding|round\s+off|adjustment|misc\s+adjustment|terms|conditions|note|notes|remarks|header|summary|opening\s+balance|migration)$/i;

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'for', 'with', 'in', 'on', 'at', 'to', 'by', 'from', 'and', 'or', 'as', 'is', 'are',
  'was', 'were', 'be', 'been', 'being', 'this', 'that', 'these', 'those', 'my', 'your', 'our', 'their', 'me', 'us', 'you', 'we', 'they', 'it',
  'hi', 'hii', 'hiii', 'hello', 'hey', 'namaste', 'dear', 'sir', 'madam', 'bhai', 'ji',
  'show', 'list', 'give', 'tell', 'find', 'search', 'get', 'display', 'fetch', 'lookup', 'browse', 'check', 'compare',
  'need', 'needs', 'want', 'wants', 'require', 'requires', 'looking', 'look', 'create', 'make', 'prepare', 'generate', 'draft', 'build', 'start', 'send',
  'please', 'pls', 'plz', 'can', 'could', 'would', 'should', 'will', 'do', 'does', 'have', 'has', 'had', 'what', 'which', 'how',
  'quote', 'quotation', 'quotations', 'qoute', 'qoutation', 'quation', 'qutation', 'price', 'prices', 'pricing', 'rate', 'rates', 'cost', 'costs', 'budget', 'estimate',
  'under', 'below', 'above', 'over', 'between', 'upto', 'less', 'more', 'than', 'max', 'min', 'maximum', 'minimum', 'around', 'approx', 'only', 'just',
  'rs', 'inr', 'usd', 'rupee', 'rupees', 'dollar', 'dollars',
  'all', 'some', 'any', 'good', 'best', 'new', 'top', 'available', 'verified', 'matching', 'options', 'option', 'suitable', 'relevant', 'known', 'called', 'also', 'carry', 'materials', 'supplies', 'hotel', 'hotels', 'room', 'rooms', 'guest', 'guests', 'entrance', 'entrances', 'washroom', 'washrooms', 'bathroom', 'bathrooms', 'office', 'offices', 'building', 'facility', 'functionality', 'feature', 'features', 'least', 'magnification', 'zoom', 'power', 'capacity', 'weight',
  'model', 'models', 'type', 'types', 'kind', 'kinds', 'item', 'items', 'product', 'products', 'unit', 'units', 'pcs', 'pc', 'piece', 'pieces', 'nos', 'no', 'qty', 'quantity', 'quantities',
  'mujhe', 'hume', 'hamein', 'hum', 'mera', 'meri', 'mere', 'chahiye', 'chaiye', 'dikhao', 'dikhaiye', 'batao', 'bataiye', 'sirf', 'aur', 'ka', 'ki', 'ke', 'ko', 'se', 'par', 'pe', 'mein', 'me', 'hai', 'hain', 'ek', 'koi', 'kya', 'karo', 'kar',
]);

/** General English / commercial synonym groups (domain-neutral linguistic equivalences). */
const SYNONYM_GROUPS: ReadonlyArray<readonly string[]> = [
  ['faucet', 'faucets', 'tap', 'taps', 'mixer', 'mixers'],
  ['bin', 'bins', 'dustbin', 'dustbins', 'trashbin', 'trashbins', 'garbage', 'receptacle', 'waste'],
  ['basin', 'basins', 'lavatory', 'lavatories', 'sink', 'sinks'],
  ['dryer', 'dryers', 'drier', 'driers'],
  ['dispenser', 'dispensers'],
  ['soap', 'sanitizer', 'sanitiser', 'liquid'],
  ['paper', 'towel', 'towels', 'napkin', 'napkins', 'tissue', 'hrt', 'jrt', 'mfold', 'cfold', 'multifold'],
  ['automatic', 'auto', 'sensor', 'touchless', 'infrared', 'handsfree', 'contactless', 'contactfree'],
  ['stainless', 'steel', 'ss', 'ss304', '304', 'ss202', '202'],
  ['mounting', 'mount', 'mounted', 'bracket', 'brackets', 'clip', 'clips', 'fixing', 'clamp'],
  ['kit', 'kits', 'set', 'sets', 'bracket', 'brackets', 'clip', 'clips'],
  ['commercial', 'industrial', 'heavy', 'jet', 'highspeed', 'hotel', 'public', 'airport', 'mall'],
  ['curtain', 'curtains'],
  ['cable', 'cables', 'wire', 'wires'],
  ['shape', 'shaped', 'shapes'],
  ['curve', 'curved'],
  ['brush', 'brushed', 'brushless'],
  ['rectangle', 'rectangular'],
  ['cart', 'carts', 'trolley', 'trolleys', 'caddy', 'caddies'],
  ['refrigerator', 'refrigerators', 'fridge', 'fridges', 'minibar', 'minibars', 'chiller', 'cooler'],
  ['barrier', 'barriers', 'stanchion', 'stanchions', 'queue', 'qmanager', 'manager', 'post', 'posts'],
  ['polisher', 'polishers', 'shiner', 'shining', 'cleaner', 'cleaners', 'cleaning'],
  ['shoe', 'shoes', 'sole', 'soles', 'footwear'],
  ['lock', 'locks', 'keycard', 'rfid', 'access'],
  ['combined', 'combo', 'recessed', 'integrated', 'panel'],
];

const SYNONYM_LOOKUP = new Map<string, string[]>();
const SYNONYM_BY_FIRST_CHAR = new Map<string, Array<[string, string[]]>>();
for (const grp of SYNONYM_GROUPS) {
  const arr = [...grp];
  for (const w of grp) {
    SYNONYM_LOOKUP.set(w, arr);
    if (w.length >= 4) {
      const bucket = SYNONYM_BY_FIRST_CHAR.get(w[0]) ?? [];
      bucket.push([w, arr]);
      SYNONYM_BY_FIRST_CHAR.set(w[0], bucket);
    }
  }
}

const FUZZY_QUALIFIERS_BY_FIRST_CHAR = new Map<string, string[]>();
for (const q of [
  'automatic', 'manual', 'sensor', 'touchless', 'infrared', 'electric',
  'stainless', 'steel', 'ceramic', 'plastic', 'brass', 'copper',
  'mounted', 'commercial', 'industrial', 'brushless', 'handicap',
  'standard', 'universal', 'slimmest', 'recessed', 'silver', 'chrome', 'bronze',
]) {
  const bucket = FUZZY_QUALIFIERS_BY_FIRST_CHAR.get(q[0]) ?? [];
  bucket.push(q);
  FUZZY_QUALIFIERS_BY_FIRST_CHAR.set(q[0], bucket);
}

function singularize(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith('ses') || word.endsWith('xes') || word.endsWith('ches') || word.endsWith('shes')) {
    return word.slice(0, -2);
  }
  if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us')) return word.slice(0, -1);
  return word;
}

function tokenizeNormalized(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[-_/]+/g, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

function expandTokenGroup(tok: string): string[] {
  const s = singularize(tok);
  const group = new Set<string>([tok, s]);
  const syn1 = SYNONYM_LOOKUP.get(tok);
  if (syn1) syn1.forEach((w) => group.add(w));
  const syn2 = SYNONYM_LOOKUP.get(s);
  if (syn2) syn2.forEach((w) => group.add(w));
  if (!syn1 && !syn2 && tok.length >= 4 && !/\d/.test(tok)) {
    const bucket = SYNONYM_BY_FIRST_CHAR.get(tok[0]);
    if (bucket) {
      for (const [key, grp] of bucket) {
        if (isTypoMatchWord(tok, key)) {
          grp.forEach((w) => group.add(w));
          break;
        }
      }
    }
  }
  return [...group];
}

/**
 * Generates synonym-expanded lexical query variants (e.g., "sensor faucet" ->
 * "sensor tap", "dustbin" -> "waste bin") reusing the single SYNONYM_GROUPS
 * dictionary so FTS lexical recall matches downstream relevance verification.
 * Returns at most `maxVariants` alternatives excluding the exact input.
 */
export function expandQuerySynonymsForSearch(rawQuery: string, maxVariants = 4): string[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];
  const lower = trimmed.toLowerCase();
  const words = tokenizeNormalized(lower);
  if (!words.length) return [];

  const EXPAND_CANDIDATES: ReadonlyArray<readonly [string, string]> = [
    ['faucet', 'tap'],
    ['faucets', 'taps'],
    ['tap', 'faucet'],
    ['taps', 'faucets'],
    ['dustbin', 'waste bin'],
    ['dustbins', 'waste bin'],
    ['trashbin', 'waste bin'],
    ['garbage bin', 'waste bin'],
    ['waste bin', 'dustbin'],
    ['paper towel dispenser', 'paper dispenser'],
    ['paper towel', 'paper dispenser'],
    ['hand towel dispenser', 'paper dispenser'],
    ['hrt roll paper dispenser', 'hrt roll dispenser'],
    ['hrt roll paper', 'hrt roll'],
    ['roll paper dispenser', 'roll dispenser'],
    ['roll paper', 'roll'],
    ['l-shaped', 'l-shape'],
    ['l shaped', 'l shape'],
    ['curve-neck', 'curve neck'],
    ['air-purifier', 'air purifier'],
    ['brush-motor', 'brushless'],
    ['brush motor', 'brushless'],
    ['wash basin', 'basin'],
    ['mini refrigerator', 'minibar'],
    ['mini fridge', 'minibar'],
    ['refrigerator', 'minibar'],
    ['queue barrier', 'queue manager'],
    ['queue manager', 'queue barrier'],
    ['housekeeping cart', 'housekeeping trolley'],
    ['housekeeping carts', 'housekeeping trolley'],
    ['cleaning cart', 'housekeeping trolley'],
    ['cleaning trolley', 'housekeeping trolley'],
    ['shoe sole', 'shoe shining'],
    ['cleaning shoe', 'shoe shining'],
    ['shoe cleaner', 'shoe shining'],
    ['card access', 'rfid lock'],
    ['key card', 'rfid lock'],
    ['cards to access', 'rfid hotel lock'],
    ['hand drier', 'hand dryer'],
    ['drier', 'dryer'],
    ['infrared sensor', 'automatic sensor'],
    ['infrared', 'sensor'],
    ['stainless steel', '304 ss'],
    ['stainless steel', 'ss'],
  ];

  const out: string[] = [];
  const seen = new Set<string>([lower]);
  for (const [from, to] of EXPAND_CANDIDATES) {
    const re = new RegExp(`\\b${from.replace(/\s+/g, '\\s+')}\\b`, 'gi');
    if (re.test(lower)) {
      const alt = lower
        .replace(re, to)
        .replace(/\b([a-z0-9]+)(?:\s+\1\b)+/gi, '$1')
        .replace(/\s+/g, ' ')
        .trim();
      if (alt && !seen.has(alt)) {
        seen.add(alt);
        out.push(alt);
        if (out.length >= maxVariants) return out;
      }
    }
  }
  return out;
}

/**
 * Extracts a relaxed core-noun lexical phrase by stripping optional finish,
 * material, and operation modifiers (e.g., "Rose Gold Infrared Sensor Faucets" ->
 * "sensor faucets" / "sensor tap"; "Stainless Steel Manual Soap Dispensers" ->
 * "soap dispensers"). Used as a lower-weighted FTS fallback alongside exact-AND FTS
 * so multi-adjective queries never suffer zero lexical recall.
 */
export function extractCoreLexicalPhrases(rawQuery: string): string[] {
  const normalized = rawQuery.trim().toLowerCase().replace(/\s+/g, ' ');
  const tokens = tokenizeNormalized(normalized).filter((t) => !STOP_WORDS.has(t));
  if (tokens.length < 2) return [];

  const coreOnly = tokens.filter((t) => !isQualifierWord(t) && !/^\d+(?:\.\d+)?$/.test(t));
  const phrases: string[] = [];
  const seen = new Set<string>([normalized]);
  const addPhrase = (p: string) => {
    const clean = p.trim().toLowerCase();
    if (!clean || clean.length < 3 || seen.has(clean)) return;
    seen.add(clean);
    phrases.push(clean);
  };

  const COLOR_OR_MOUNT_ONLY_RE =
    /^(?:white|black|silver|gold|bronze|copper|chrome|rose|grey|gray|matte|glossy|satin|polished|brushed|pvd|coated|finish|wall|hung|mounted|mount)$/i;
  const finishStripped = tokens.filter((t) => !COLOR_OR_MOUNT_ONLY_RE.test(t) && !/^\d+(?:\.\d+)?$/.test(t));
  if (finishStripped.length >= 2 && finishStripped.length < tokens.length) {
    const strippedPhrase = finishStripped.join(' ');
    addPhrase(strippedPhrase);
    for (const syn of expandQuerySynonymsForSearch(strippedPhrase, 2)) {
      addPhrase(syn);
    }
  }

  if (coreOnly.length >= 1 && coreOnly.length < tokens.length) {
    // Keep "sensor" paired with tap/faucet/dispenser when present so "sensor tap" stays sharp
    const hasSensorCue = tokens.some((t) => t === 'sensor' || t === 'automatic' || t === 'infrared');
    if (hasSensorCue && coreOnly.length === 1) {
      addPhrase(`sensor ${coreOnly[0]}`);
      for (const syn of expandQuerySynonymsForSearch(`sensor ${coreOnly[0]}`, 2)) {
        addPhrase(syn);
      }
    }
    const baseCore = coreOnly.join(' ');
    addPhrase(baseCore);
    for (const syn of expandQuerySynonymsForSearch(baseCore, 2)) {
      addPhrase(syn);
    }
  }
  return phrases.slice(0, 5);
}

function isQualifierWord(tok: string): boolean {
  if (
    /^(?:automatic|auto|manual|non|push|press|lever|sensor|touchless|infrared|electric|battery|operated|powered|driven|activated|controlled|enabled|equipped|based|grade|rated|proof|resistant|free|friendly|dual|double|single|one|two|sided|side|sides|cordless|wireless|wired|corded|combined|combo|integrated|modular|multi|brush|brushed|brushless|motor|motors|dc|ac|ss|ss304|304|stainless|steel|brass|copper|abs|plastic|ceramic|glass|acrylic|pvd|coated|finish|polished|satin|wall|hung|mounted|mount|counter|table|under|top|deck|pillar|recessed|behind|mirror|commercial|industrial|heavy|low|traffic|duty|high|speed|white|black|silver|gold|bronze|matte|glossy|chrome|rose|grey|gray|compact|mini|large|small|long|short|square|round|curve|curved|neck|shape|shaped|slim|slimmest|ultra|thin|jet|blade|hrt|jrt|handicap|safety|standard|universal|\d+(?:\.\d+)?(?:x|ml|l|ltr|w|kw|mm|cm|m|ft|kg|g|inch)?)$/i.test(
      tok,
    )
  ) {
    return true;
  }
  // Recognize 1-2 char spelling mistakes on common qualifier adjectives so typos like
  // "stanless", "automatc", "sensr", "manul", "commercal", "toucless" don't pollute head nouns.
  if (tok.length >= 5 && !/\d/.test(tok)) {
    const bucket = FUZZY_QUALIFIERS_BY_FIRST_CHAR.get(tok[0]);
    return bucket ? bucket.some((q) => isTypoMatchWord(tok, q)) : false;
  }
  return false;
}

/**
 * Analyzes a requested offering phrase into its target inventory role, core head nouns,
 * mandatory qualifiers, and exclusion guards.
 */
export function analyzeRequestedDemand(rawQuery: string): AnalyzedDemand {
  const normalizedQuery = normalizeCompoundWords(rawQuery.trim().toLowerCase()).replace(/\s+/g, ' ');
  const tokens = tokenizeNormalized(normalizedQuery).filter((t) => !STOP_WORDS.has(t));

  // Complete-equipment anchor: phrases like "Hand Dryers with Brush Motor" or "Brush-Motor Hand Dryers"
  // describe a motor specification on a complete machine, NOT a standalone spare motor!
  const mentionsCompleteEquipmentHead =
    /\b(?:hand\s+dryers?|dryers?|dispensers?|air\s+curtains?|air\s+purifiers?|purifiers?|taps?|faucets?|mixers?|basins?|urinals?|flushers?|grab\s+bars?|dustbins?|waste\s+bins?|bins?|fans?|cleaners?|vacuums?|pumps?|sanitizers?)\b/i.test(
      normalizedQuery,
    );
  const wantsSpare =
    /\b(?:spare|spares|replacement\s+part|spare\s+part|spare\s+motor|replacement\s+motor|motor\s+only|pcb|circuit|board|coil|housing|shell|body\s+only|spare\s+body|binding\s+wire|raw\s+material|cartridge\s+only|valve\s+only|nozzle\s+only)\b/i.test(
      normalizedQuery,
    ) ||
    (!mentionsCompleteEquipmentHead && /\bmotors?\b/i.test(normalizedQuery));
  const wantsAccessory =
    /\b(?:mounting\s+kits?|wall\s+mount(?:ing)?\s+kits?|mounting\s+brackets?|brackets?|clips?|fixing\s+kits?|stands?\s+only|adapters?|hoses?|accessory|accessories|covers?\s+only)\b/i.test(
      normalizedQuery,
    );
  const describesPhysicalCleaningEquipment =
    /\b(?:product|machine|equipment|device|unit|system|cart|carts|trolley|trolleys|cleaner|cleaners|polisher|shiner|vacuum|sweeper|scrubber|mop|bucket|station|dispenser)\b/i.test(
      normalizedQuery,
    );
  const wantsService =
    /\b(?:service|installation|commissioning|maintenance|amc|repair|visit|visits|consultation|consulting|audit|inspection|cleaning|calibration|training)\b/i.test(
      normalizedQuery,
    ) &&
    !/\b(?:service\s+cart|service\s+trolley|trolley|trolleys|cart|carts)\b/i.test(normalizedQuery) &&
    !(describesPhysicalCleaningEquipment && !/\b(?:amc|maintenance|visit|visits|consultation|consulting|audit|inspection|training|repair|calibration)\b/i.test(normalizedQuery));
  const wantsConsumable =
    /\b(?:refill|liquid\s+soap|foam\s+soap|sanitizer\s+liquid|paper\s+roll|tissue\s+roll|soap\s+solution|detergent)\b/i.test(
      normalizedQuery,
    ) && !/\bdispenser\b/i.test(normalizedQuery);

  const requestedRole: RequestedOfferingRole = wantsSpare
    ? 'spare_part'
    : wantsAccessory
      ? 'accessory'
      : wantsService
        ? 'service'
        : wantsConsumable
          ? 'consumable'
          : 'complete_equipment';

  const automaticOrSensor =
    /\b(?:automatic|auto|sensor|touchless|infrared)\b/i.test(normalizedQuery) ||
    hasFuzzyQualifierToken(tokens, ['automatic', 'sensor', 'touchless', 'infrared']);
  const manualOperation =
    (/\b(?:manual|non[\s-]?automatic|push[\s-]?button|hand[\s-]?press|lever)\b/i.test(normalizedQuery) ||
      hasFuzzyQualifierToken(tokens, ['manual'])) &&
    !automaticOrSensor;
  const stainlessSteel =
    /\b(?:ss|ss[\s-]?304|stainless\s+steel|stainless)\b/i.test(normalizedQuery) ||
    hasFuzzyQualifierToken(tokens, ['stainless']);
  const isSanitaryFixture = /\b(?:basin|basins|closet|commode|wc|urinal|toilet)\b/i.test(normalizedQuery);
  // Strict wall-hung enforcement applies when "wall hung" is asked OR for sanitaryware fixtures
  // (where wall-hung vs floor-standing/table-top is a critical plumbing incompatibility).
  // For wall-mounted dispensers/dryers/grab-bars/taps, reject incompatible floor/table/counter mounts
  // and prefer explicit "wall mounted" matches without falsely rejecting titles that omit "wall mounted".
  const wallHung = /\bwall[\s-]?hung\b/i.test(normalizedQuery) || (isSanitaryFixture && /\bwall[\s-]?mounted\b/i.test(normalizedQuery));
  const wallMountedPreferred = /\bwall[\s-]?mounted\b/i.test(normalizedQuery) && !wallHung;
  const commercialGrade =
    /\b(?:commercial|industrial|heavy[\s-]?duty|high[\s-]?traffic)\b/i.test(normalizedQuery) ||
    hasFuzzyQualifierToken(tokens, ['commercial', 'industrial']);

  const dualSided = /\b(?:dual[\s-]?sided?|double[\s-]?sided?|2[\s-]?sided?|two[\s-]?sided?|both\s+sides?)\b/i.test(
    normalizedQuery,
  );
  const oneSided =
    !dualSided && /\b(?:one[\s-]?sided?|single[\s-]?sided?|1[\s-]?sided?)\b/i.test(normalizedQuery);
  const cordlessOrWireless = /\b(?:cordless|wireless)\b/i.test(normalizedQuery);

  // Extract universal numeric specification constraints (e.g. "at least 5X magnification", "minimum 1000ml", ">= 1800W", "up to 30L")
  const numericConstraints: NumericSpecConstraint[] = [];
  const parseOp = (rawOp: string | undefined): NumericSpecConstraint['operator'] => {
    const s = (rawOp ?? '').toLowerCase().trim();
    if (/^(?:at\s+least|min(?:imum)?|>=|or\s+more|\+)$/.test(s)) return '>=';
    if (/^(?:more\s+than|above|over|greater\s+than|>)$/.test(s)) return '>';
    if (/^(?:at\s+most|max(?:imum)?|up\s*to|upto|<=)$/.test(s)) return '<=';
    if (/^(?:less\s+than|below|under|<)$/.test(s)) return '<';
    return '=';
  };
  // 1) Magnification (e.g., "at least 5X magnification", "5x zoom", "minimum 7×")
  const magRe =
    /\b(?:(at\s+least|min(?:imum)?|more\s+than|above|over|greater\s+than|at\s+most|max(?:imum)?|up\s*to|upto|less\s+than|below|under|>=|<=|>|<)\s+)?(\d+(?:\.\d+)?)\s*[x×](?:\s*(?:magnif(?:ication|ying)?|zoom))?\b/gi;
  const hasMagnifContext = /\b(?:magnif|mirror|lens|loupe|microscope|zoom|binocular|optical)\b/i.test(normalizedQuery);
  if (hasMagnifContext) {
    for (const m of normalizedQuery.matchAll(magRe)) {
      const val = Number(m[2]);
      if (Number.isFinite(val) && val > 0 && val <= 100) {
        numericConstraints.push({
          kind: 'magnification',
          operator: m[1] ? parseOp(m[1]) : '=',
          value: val,
          raw: m[0].trim(),
        });
      }
    }
  }
  // 2) Volume / capacity ("at least 1000ml", "minimum 30L", "up to 50 ltr")
  const volRe =
    /\b(at\s+least|min(?:imum)?|more\s+than|above|over|greater\s+than|at\s+most|max(?:imum)?|up\s*to|upto|less\s+than|below|under|>=|<=|>|<)\s+(\d+(?:\.\d+)?)\s*(ml|l|ltrs?|liters?|litres?)\b/gi;
  for (const m of normalizedQuery.matchAll(volRe)) {
    const val = Number(m[2]);
    const unit = m[3].toLowerCase();
    if (Number.isFinite(val) && val > 0) {
      numericConstraints.push({
        kind: 'volume_ml',
        operator: parseOp(m[1]),
        value: unit === 'ml' ? val : val * 1000,
        raw: m[0].trim(),
      });
    }
  }
  // 3) Power ("at least 1800W", "minimum 2kW")
  const powRe =
    /\b(at\s+least|min(?:imum)?|more\s+than|above|over|greater\s+than|at\s+most|max(?:imum)?|up\s*to|upto|less\s+than|below|under|>=|<=|>|<)\s+(\d+(?:\.\d+)?)\s*(w|watts?|kw)\b/gi;
  for (const m of normalizedQuery.matchAll(powRe)) {
    const val = Number(m[2]);
    const unit = m[3].toLowerCase();
    if (Number.isFinite(val) && val > 0) {
      numericConstraints.push({
        kind: 'power_w',
        operator: parseOp(m[1]),
        value: unit === 'kw' ? val * 1000 : val,
        raw: m[0].trim(),
      });
    }
  }
  // 4) Weight ("at least 10kg", "up to 5kg")
  const wtRe =
    /\b(at\s+least|min(?:imum)?|more\s+than|above|over|greater\s+than|at\s+most|max(?:imum)?|up\s*to|upto|less\s+than|below|under|>=|<=|>|<)\s+(\d+(?:\.\d+)?)\s*(kg|kgs?|g|grams?)\b/gi;
  for (const m of normalizedQuery.matchAll(wtRe)) {
    const val = Number(m[2]);
    const unit = m[3].toLowerCase();
    if (Number.isFinite(val) && val > 0) {
      numericConstraints.push({
        kind: 'weight_kg',
        operator: parseOp(m[1]),
        value: unit.startsWith('k') ? val : val / 1000,
        raw: m[0].trim(),
      });
    }
  }

  const asksComboPanel = /\b(?:2\s*in\s*1|2-in-1|3\s*in\s*1|3-in-1|4\s*in\s*1|combined|combo|all[\s-]?in[\s-]?one|recessed\s+panel|recessed\s+washroom|cabinet|behind\s+mirror|multi[\s-]?function|multiple\s+facilities)\b/i.test(
    normalizedQuery,
  );
  const asksConcealed = /\b(?:concealed|rough[\s-]?in|flush\s+valve|body\s+only)\b/i.test(normalizedQuery);
  const asksCloset = /\b(?:closet|commode|wc|toilet\s+seat|water\s+closet|urinal)\b/i.test(normalizedQuery);
  const asksToiletPaper = /\b(?:toilet\s+paper|toilet\s+roll|jumbo\s+roll|bath\s+tissue)\b/i.test(normalizedQuery);

  const isBasinRequest = /\b(?:wash\s+basin|basin)\b/i.test(normalizedQuery) && !/\b(?:faucet|tap|mixer)\b/i.test(normalizedQuery);
  const isFaucetRequest = /\b(?:faucet|faucets|tap|taps|mixer|mixers)\b/i.test(normalizedQuery);
  const isPaperTowelRequest = /\b(?:paper\s+towel|hand\s+towel|towel\s+dispenser)\b/i.test(normalizedQuery);

  // When a concrete equipment head noun precedes a functional-purpose infinitive tail
  // (e.g., "housekeeping carts to carry cleaning materials, towels and room supplies",
  // "racks to store network switches and cables"), derive headTokens from the equipment head
  // so auxiliary nouns inside the purpose tail don't cause false head-token rejection.
  const purposeSplitMatch =
    /^(.+?)\s+(?:to|used\s+to|designed\s+to|meant\s+to)\s+(?:carry|hold|store|transport|move|organize|keep|collect|dispense|manage|support|handle|house)\b/i.exec(
      normalizedQuery,
    );
  const purposePrefixCore = purposeSplitMatch?.[1]
    ? tokenizeNormalized(purposeSplitMatch[1]).filter(
        (t) => !STOP_WORDS.has(t) && !isQualifierWord(t) && !/^\d+(?:\.\d+)?$/.test(t),
      )
    : [];
  const coreTokens =
    purposePrefixCore.length > 0
      ? purposePrefixCore
      : tokens.filter((t) => !isQualifierWord(t) && !/^\d+(?:\.\d+)?$/.test(t));
  const headTokens = coreTokens.length > 0 ? coreTokens : tokens.filter((t) => !/^\d+(?:\.\d+)?$/.test(t));
  const headTokenGroups = headTokens.map(expandTokenGroup);

  const explicitPreferences = tokens.filter((t) =>
    /^(?:white|black|silver|gold|bronze|matte|glossy|chrome|rose|grey|gray|compact|mini|recessed|manual|brass|copper|abs|ceramic|\d+(?:ml|l|w|kw|mm|cm|m|ft))$/i.test(
      t,
    ),
  );
  const softPreferences = tokens.filter((t) =>
    /^(?:curve|curved|neck|square|round|slim|slimmest|hrt|jrt|mfold|cfold|multifold|jet|blade|brush|brushed|brushless|motor|handicap|safety|single|double|dual|wall|mounted|deck|pillar|low|high|traffic|speed|shape|shaped)$/i.test(
      t,
    ),
  );

  return {
    rawQuery,
    normalizedQuery,
    requestedRole,
    headTokenGroups,
    allMeaningfulTokens: tokens,
    qualifiers: {
      automaticOrSensor,
      manualOperation,
      stainlessSteel,
      wallHung,
      wallMountedPreferred,
      commercialGrade,
      dualSided,
      oneSided,
      cordlessOrWireless,
      standaloneUnit: requestedRole === 'complete_equipment' && !asksComboPanel,
      excludeConcealedBody: isFaucetRequest && !asksConcealed,
      excludeWaterCloset: isBasinRequest && !asksCloset,
      excludeToiletPaper: isPaperTowelRequest && !asksToiletPaper,
      requiresCompatibilityProof:
        requestedRole === 'accessory' && /\b(?:mounting\s+kits?|brackets?|clips?|fixing\s+kits?)\b/i.test(normalizedQuery),
    },
    numericConstraints,
    explicitPreferences,
    softPreferences,
  };
}

function getFactInventoryRole(cand: VerifiableCandidate): CapabilityRole | 'raw_material' | 'service' | 'non_sellable' | null {
  const typeFacts = (cand.facts ?? []).filter((f) =>
    /^(?:item[\s_-]?type|type|inventory[\s_-]?role|product[\s_-]?type|material[\s_-]?type|classification|category[\s_-]?type|group|item[\s_-]?group)$/i.test(
      f.fieldKey.trim(),
    ),
  );
  const joined = typeFacts.map((f) => f.valueText ?? '').join(' ').toLowerCase();
  if (!joined) return null;
  if (/\b(?:non[\s-]?sellable|accounting|discount|adjustment|internal\s+only|meta)\b/i.test(joined)) return 'non_sellable';
  if (/\b(?:raw\s+materials?|consumable\s+raw|packaging\s+material)\b/i.test(joined)) return 'raw_material';
  if (/\b(?:spare\s*parts?|spares?|replacement\s*parts?)\b/i.test(joined)) return 'spare_part';
  if (/\b(?:components?|sub[\s-]?assembly)\b/i.test(joined)) return 'component';
  if (/\b(?:accessories|accessory)\b/i.test(joined)) return 'accessory';
  if (/\b(?:service\s*items?|services?)\b/i.test(joined)) return 'service';
  if (/\b(?:finish(?:ed)?\s*goods?|complete\s*equipment|trading\s*goods?)\b/i.test(joined)) return 'complete_equipment';
  return null;
}

/**
 * Verifies whether a candidate passes strict identity, role, head-item, qualifier,
 * and commercial-eligibility proof for the analyzed demand.
 */
export function verifyCandidateRelevance(
  demand: AnalyzedDemand,
  cand: VerifiableCandidate,
): CandidateRelevanceVerdict {
  const title = (cand.title ?? '').trim();
  const code = (cand.code ?? '').trim();
  if (!title && !code) {
    return { accepted: false, reasonCode: 'missing_identity', reason: 'Candidate lacks a verified title or code.' };
  }

  if (cand.entityKind && !SELECTABLE_KINDS.has(cand.entityKind)) {
    return {
      accepted: false,
      reasonCode: 'non_quotable_entity_kind',
      reason: `Entity kind "${cand.entityKind}" is informational and not a sellable offering.`,
    };
  }

  // 1) Accounting / non-sellable row classification (semantic, never hardcoded tenant SKUs)
  const hasAnyPrice = (cand.observations ?? []).some(
    (o) => o.kind === 'price' && o.amount !== null && o.valueState !== 'unknown' && o.valueState !== 'not_applicable',
  );
  if (
    ACCOUNTING_NON_SELLABLE_RE.test(title) ||
    (!hasAnyPrice && (cand.facts ?? []).length === 0 && (cand.capabilities ?? []).length === 0 && /^(?:mig|adj|disc|tax)[-_]?\d*$/i.test(code))
  ) {
    return {
      accepted: false,
      reasonCode: 'non_sellable_accounting_row',
      reason: `"${title || code}" is an accounting/metadata row rather than a sellable offering.`,
    };
  }

  const factRole = getFactInventoryRole(cand);
  if (factRole === 'non_sellable') {
    return {
      accepted: false,
      reasonCode: 'non_sellable_row',
      reason: `"${title}" is marked non-sellable in source metadata.`,
    };
  }

  const factText = (cand.facts ?? [])
    .map((f) => `${f.fieldKey} ${f.valueText ?? ''} ${f.valueNumeric ?? ''}`)
    .join(' ');
  const snippetText = (cand.contentSnippets ?? []).join(' ');
  const combinedText = `${title} ${code} ${factText} ${snippetText}`.toLowerCase();
  const titleLower = title.toLowerCase();
  const titleTokens = new Set(tokenizeNormalized(`${title} ${code}`));
  const allCandTokens = new Set(tokenizeNormalized(combinedText));

  // 2) Inventory Role Proof
  const capRoles = (cand.capabilities ?? []).map((c) => c.role);
  const inferredRole = inferOfferingRole(cand.entityKind ?? 'product_variant', `${title} ${factText} ${snippetText}`);
  // Smart ERP-misclassification guard: some uploaded ERP sheets mislabel complete sellable units
  // (e.g. "Automatic Curve-Neck Design Sensor Tap" or "Manual HRT Roll Dispenser" with a valid price)
  // under a noisy "Spare Parts" column. Trust `factRole = 'spare_part'` as a hard reject ONLY when
  // the title does NOT explicitly name a complete sellable product free of spare/part/component terms.
  const TITLE_SPARE_OR_COMPONENT_RE =
    /\b(?:spare|spares|replacement\s+part|part\s+only|motor\s+only|pcb|circuit|board|coil|gasket|o-?ring|seal\s+kit|fitting\s+kit|mounting\s+kit|cartridge|impeller|nozzle|valve\s+only|white\s+body|body\s+for|housing\s+only|binding\s+wire|concealed\s+body|mounting\s+clip|clip\s+for|bracket|adapter|cable|hose|refill|consumable)\b/i;
  const TITLE_COMPLETE_EQUIPMENT_RE =
    /\b(?:hand\s+dryer|soap\s+dispenser|paper\s+dispenser|roll\s+dispenser|towel\s+dispenser|sensor\s+tap|automatic\s+.*tap|faucet|urinal\s+flusher|grab\s+bar|air\s+curtain|air\s+purifier|wash\s+basin|dustbin|waste\s+bin)\b/i;
  const isNoisyErpSpareLabel =
    (factRole === 'spare_part' || inferredRole === 'spare_part') &&
    hasAnyPrice &&
    TITLE_COMPLETE_EQUIPMENT_RE.test(titleLower) &&
    !TITLE_SPARE_OR_COMPONENT_RE.test(titleLower);
  const effectiveRole: CapabilityRole | 'raw_material' | 'service' | 'unknown' = isNoisyErpSpareLabel
    ? 'complete_equipment'
    : (factRole ?? (capRoles.length === 1 ? capRoles[0] : inferredRole));

  if (demand.requestedRole === 'complete_equipment') {
    if (
      effectiveRole === 'spare_part' ||
      effectiveRole === 'component' ||
      effectiveRole === 'raw_material' ||
      effectiveRole === 'accessory'
    ) {
      return {
        accepted: false,
        reasonCode: 'incompatible_inventory_role',
        reason: `"${title}" is classified as ${effectiveRole.replace(/_/g, ' ')}, not a complete sellable unit.`,
      };
    }
    // Guard against explicit spare-part / body-only titles even when item_type wasn't populated
    if (
      /\b(?:spare\s+part|white\s+body\s+for|body\s+for\s+[a-z0-9-]+|binding\s+wire|concealed\s+body|mounting\s+clip|fitting\s+kit|mounting\s+kit|clip\s+for|spare\s+motor|replacement\s+pcb)\b/i.test(
        titleLower,
      )
    ) {
      return {
        accepted: false,
        reasonCode: 'spare_or_component_title',
        reason: `"${title}" is a spare part, body, or raw material rather than a complete unit.`,
      };
    }
  } else if (demand.requestedRole === 'accessory') {
    // Accessories MUST actually be accessories/mounting kits/brackets/clips, not unrelated complete units
    if (!/\b(?:mount|mounting|bracket|clip|kit|stand|adapter|hose|clamp|fixing|holder|accessor)\b/i.test(titleLower)) {
      return {
        accepted: false,
        reasonCode: 'not_an_accessory',
        reason: `"${title}" is not a mounting kit or accessory.`,
      };
    }
  } else if (demand.requestedRole === 'service') {
    if (cand.entityKind !== 'service_offering' && effectiveRole !== 'service' && !/\b(?:service|install|maintenance|amc|visit|clean|calibrat|consult|repair|train)\b/i.test(combinedText)) {
      return {
        accepted: false,
        reasonCode: 'not_a_service',
        reason: `"${title}" is not a service offering.`,
      };
    }
  }

  // 3) Structural Exclusion Guards (Combo Panels, Multi-Product Bundles, Recessed Mounts, Concealed Bodies, Closets, Toilet Paper)
  if (demand.qualifiers.standaloneUnit) {
    const isMultiProductBundle =
      /\b(?:2\s*in\s*1|2-in-1|3\s*in\s*1|3-in-1|4\s*in\s*1|4-in-1|all[\s-]?in[\s-]?one|combined\s+cabinet|recessed\s+washroom\s+panel|recessed\s+panel|recessed\s+mount(?:ed)?|in[\s-]?wall\s+recessed|multi[\s-]?function\s+recessed|behind\s+mirror)\b/i.test(
        titleLower,
      ) ||
      // Universal multi-appliance bundle detector: e.g. "Paper Dispenser With Hand Dryer & Waste Bin", "Hand Dryer + Paper Dispenser + Waste Bin"
      /\bwith\s+(?:hand\s+dryer|soap\s+dispenser|paper\s+dispenser|waste\s+bin|dustbin|sensor\s+tap)\s*(?:&|\+|and)\s*(?:hand\s+dryer|soap\s+dispenser|paper\s+dispenser|waste\s+bin|dustbin|sensor\s+tap)\b/i.test(
        titleLower,
      ) ||
      /\([^)]*\+\s*[^)]*\+[^)]*\)/.test(titleLower) ||
      (/\brecessed\s+panel\b/i.test(`${factText} ${snippetText}`) && !/\brecessed\b/i.test(demand.normalizedQuery));
    if (isMultiProductBundle) {
      return {
        accepted: false,
        reasonCode: 'combo_or_recessed_panel_mismatch',
        reason: `"${title}" is a multi-unit combo/recessed panel rather than a standard standalone unit.`,
      };
    }
  }
  if (demand.qualifiers.excludeConcealedBody && /\b(?:concealed\s+body|rough[\s-]?in|flush\s+valve|body\s+only)\b/i.test(titleLower)) {
    return {
      accepted: false,
      reasonCode: 'concealed_body_mismatch',
      reason: `"${title}" is a concealed body/valve rather than a complete faucet.`,
    };
  }
  if (
    demand.qualifiers.excludeWaterCloset &&
    /\b(?:water\s+closet|wall\s+hung\s+closet|\bcloset\b|\bcommode\b|\bwc\b|toilet\s+bowl|urinal)\b/i.test(titleLower) &&
    !/\bbasin\b/i.test(titleLower)
  ) {
    return {
      accepted: false,
      reasonCode: 'water_closet_not_wash_basin',
      reason: `"${title}" is a water closet/commode, not a wash basin.`,
    };
  }
  if (
    demand.qualifiers.excludeToiletPaper &&
    /\b(?:toilet\s+paper|toilet\s+roll|jumbo\s+roll|bath\s+tissue)\b/i.test(titleLower) &&
    !/\b(?:paper\s+towel|hand\s+towel|m[\s-]?fold|c[\s-]?fold|multifold)\b/i.test(titleLower)
  ) {
    return {
      accepted: false,
      reasonCode: 'toilet_paper_not_paper_towel',
      reason: `"${title}" is a toilet paper dispenser, not a paper towel dispenser.`,
    };
  }

  // 3b) Accessory / Mounting Kit Compatibility Proof (evaluate BEFORE full parent-fixture token check
  //     so a model-specific clip like "Mounting Clip for DWCB Series" triggers compatibility clarification!)
  if (demand.qualifiers.requiresCompatibilityProof) {
    const isUniversal = /\b(?:universal|all\s+models|multi[\s-]?model|standard\s+wall\s+mounting\s+kit)\b/i.test(
      `${title} ${factText}`,
    );
    const isModelSpecificClip =
      /\b(?:clip|bracket|mount(?:ing)?\s+kit)\b/i.test(titleLower) &&
      (/\bfor\s+[a-z0-9-]{3,}\b/i.test(titleLower) || /[A-Z]{2,}\d{2,}-[A-Z0-9]+/i.test(code));
    if (!isUniversal && isModelSpecificClip) {
      return {
        accepted: false,
        reasonCode: 'unverified_mounting_compatibility',
        reason: `"${title}" (${code}) appears specific to a particular model/series rather than a universal mounting kit; confirm target model compatibility first.`,
        needsCompatibilityClarification: true,
      };
    }
  }

  // 4) Strict Head-Item Match (every core head concept must be lexically, synonym-, or typo-proven
  //    in title/facts/approved capabilities — prevents unrelated products from sneaking in while
  //    never rejecting genuine pgvector/trigram matches due to human spelling mistakes like "hand dyer" or "soab dispensor"!)
  const hasApprovedSupportingCap = (cand.capabilities ?? []).some((c) => c.polarity === 'supports');
  if (demand.headTokenGroups.length > 0 && !hasApprovedSupportingCap) {
    let matchedHeadGroups = 0;
    let matchedInTitle = 0;
    for (const grp of demand.headTokenGroups) {
      const inTitle = fuzzyTokenGroupMatches(grp, titleTokens, titleLower);
      const inAll = inTitle || fuzzyTokenGroupMatches(grp, allCandTokens, combinedText);
      if (inAll) matchedHeadGroups += 1;
      if (inTitle) matchedInTitle += 1;
    }
    // Every core head concept must match in candidate text, and at least one core head noun must appear in the title itself
    // (prevents "Meal Delivery Cart", "Wireless Earbuds", "Service Cart" from sneaking in via incidental body words!)
    const requiredMatches = demand.headTokenGroups.length;
    if (matchedHeadGroups < requiredMatches || matchedInTitle === 0) {
      return {
        accepted: false,
        reasonCode: 'head_item_mismatch',
        reason: `"${title}" does not match the requested item "${demand.rawQuery}".`,
      };
    }
  }

  // 5) Mandatory Qualifier Proof
  if (demand.qualifiers.automaticOrSensor) {
    const provesAuto = /\b(?:automatic|auto|sensor|touchless|infrared|ir\s+sensor|hands[\s-]?free|motion\s+sensor)\b/i.test(
      `${title} ${factText}`,
    );
    const explicitlyManual = /\b(?:manual|push\s+button|hand\s+press|lever)\b/i.test(titleLower);
    if (!provesAuto || explicitlyManual) {
      return {
        accepted: false,
        reasonCode: 'missing_automatic_sensor_qualifier',
        reason: `"${title}" is not verified as an automatic/sensor unit.`,
      };
    }
  }

  if (demand.qualifiers.manualOperation) {
    // Reject explicitly automatic/sensor/electric units; standard non-automatic catalog
    // items that omit the word "Manual" remain eligible and are ranked below explicit "Manual" matches.
    const explicitlyAutomatic = /\b(?:automatic|auto\s+(?:soap|sanitizer|sensor|dispenser|tap|faucet|hand)|sensor|touchless|infrared|electric\s+operator)\b/i.test(
      titleLower,
    );
    if (explicitlyAutomatic) {
      return {
        accepted: false,
        reasonCode: 'automatic_unit_not_manual',
        reason: `"${title}" is an automatic/sensor unit rather than a manual unit.`,
      };
    }
  }

  if (demand.qualifiers.stainlessSteel) {
    const provesSS = /\b(?:ss|ss[\s-]?304|ss[\s-]?202|304|stainless\s+steel|stainless|steel)\b/i.test(
      `${title} ${factText}`,
    );
    if (!provesSS) {
      return {
        accepted: false,
        reasonCode: 'missing_stainless_steel_qualifier',
        reason: `"${title}" does not document stainless steel / SS construction.`,
      };
    }
  }

  if (demand.qualifiers.wallHung) {
    const provesWallHung = /\b(?:wall[\s-]?hung|wall[\s-]?mounted|wall[\s-]?mount)\b/i.test(`${title} ${factText}`);
    const explicitlyOtherMount = /\b(?:table[\s-]?top|counter[\s-]?top|over[\s-]?counter|under[\s-]?counter|pedestal|floor[\s-]?standing)\b/i.test(
      titleLower,
    );
    if (!provesWallHung || explicitlyOtherMount) {
      return {
        accepted: false,
        reasonCode: 'missing_wall_hung_qualifier',
        reason: `"${title}" is not verified as wall-hung / wall-mounted.`,
      };
    }
  } else if (demand.qualifiers.wallMountedPreferred) {
    const explicitlyOtherMount = /\b(?:table[\s-]?top|counter[\s-]?top|over[\s-]?counter|under[\s-]?counter|pedestal|floor[\s-]?standing|free[\s-]?standing)\b/i.test(
      titleLower,
    );
    if (explicitlyOtherMount) {
      return {
        accepted: false,
        reasonCode: 'incompatible_mount_type',
        reason: `"${title}" is a floor/counter/table-mounted model rather than wall-mounted.`,
      };
    }
  }

  if (demand.qualifiers.commercialGrade) {
    const provesCommercial =
      /\b(?:commercial|industrial|heavy[\s-]?duty|high[\s-]?speed|jet\s+hand\s+dryer|high[\s-]?traffic|public\s+washroom|airport|mall|hotel)\b/i.test(
        `${title} ${factText} ${snippetText}`,
      ) || (cand.capabilities ?? []).some((c) => c.polarity === 'supports' && /commercial|industrial|heavy/i.test(c.conceptLabel));
    if (!provesCommercial) {
      return {
        accepted: false,
        reasonCode: 'unverified_commercial_suitability',
        reason: `"${title}" does not document commercial/heavy-duty suitability.`,
      };
    }
  }

  // 6) Accessory / Mounting Kit Compatibility Proof
  //    A model-specific clip/bracket (e.g. "DAHD62-DWCB-CLIP" or "Mounting Clip for DWCB") must NOT be silently
  //    treated as a universal hand dryer mounting kit unless documented as universal!
  if (demand.qualifiers.requiresCompatibilityProof) {
    const isUniversal = /\b(?:universal|all\s+models|multi[\s-]?model|standard\s+wall\s+mounting\s+kit)\b/i.test(
      `${title} ${factText}`,
    );
    const isModelSpecificClip =
      /\b(?:clip|bracket)\b/i.test(titleLower) &&
      (/\bfor\s+[a-z0-9-]{3,}\b/i.test(titleLower) || /[A-Z]{2,}\d{2,}-[A-Z0-9]+/i.test(code));
    if (!isUniversal && isModelSpecificClip) {
      return {
        accepted: false,
        reasonCode: 'unverified_mounting_compatibility',
        reason: `"${title}" (${code}) appears specific to a particular model/series rather than a universal mounting kit; confirm target model compatibility first.`,
        needsCompatibilityClarification: true,
      };
    }
  }

  // 5b) Universal Opposing Structural Polarity & Numeric Spec Threshold Proof
  let constraintScore = 0;
  const specText = `${title} ${factText}`.toLowerCase();
  const candIsDualSided = /\b(?:dual[\s-]?sided?|double[\s-]?sided?|2[\s-]?sided?|two[\s-]?sided?|both\s+sides?)\b/i.test(
    specText,
  );
  const candIsOneSided =
    !candIsDualSided && /\b(?:one[\s-]?sided?|single[\s-]?sided?|1[\s-]?sided?)\b/i.test(specText);

  if (demand.qualifiers.dualSided) {
    if (candIsOneSided) {
      return {
        accepted: false,
        reasonCode: 'polarity_mismatch_one_sided',
        reason: `"${title}" is one-sided, which contradicts the dual-sided requirement.`,
      };
    }
    if (candIsDualSided) constraintScore += 3;
  }
  if (demand.qualifiers.oneSided) {
    if (candIsDualSided) {
      return {
        accepted: false,
        reasonCode: 'polarity_mismatch_dual_sided',
        reason: `"${title}" is dual-sided, which contradicts the one-sided requirement.`,
      };
    }
    if (candIsOneSided) constraintScore += 3;
  }
  if (demand.qualifiers.cordlessOrWireless) {
    const isExplicitlyWiredOnly =
      /\b(?:wired|corded)\b/i.test(titleLower) && !/\b(?:wireless|cordless|battery)\b/i.test(specText);
    if (isExplicitlyWiredOnly) {
      return {
        accepted: false,
        reasonCode: 'polarity_mismatch_wired',
        reason: `"${title}" is wired/corded, which contradicts the cordless/wireless requirement.`,
      };
    }
    if (/\b(?:wireless|cordless|battery)\b/i.test(specText)) constraintScore += 2;
  }

  const satisfiesNumeric = (actual: number, op: NumericSpecConstraint['operator'], target: number): boolean => {
    if (op === '>=') return actual >= target;
    if (op === '>') return actual > target;
    if (op === '<=') return actual <= target;
    if (op === '<') return actual < target;
    return Math.abs(actual - target) < 1e-6;
  };

  for (const nc of demand.numericConstraints ?? []) {
    const extractedVals: number[] = [];
    if (nc.kind === 'magnification') {
      // Matches "3X", "5X", "3×", AND compact ERP format "5x8 Inch" (meaning 5X magnification, 8 Inch diameter)
      const candMagRe = /\b(\d+(?:\.\d+)?)\s*[x×](?=\s|$|[^\da-z]|\d+\s*(?:inch|in|cm|mm)\b)/gi;
      for (const m of specText.matchAll(candMagRe)) {
        const v = Number(m[1]);
        if (Number.isFinite(v) && v > 0 && v <= 100) extractedVals.push(v);
      }
    } else if (nc.kind === 'volume_ml') {
      const candVolRe = /\b(\d+(?:\.\d+)?)\s*(ml|l|ltrs?|liters?|litres?)\b/gi;
      for (const m of specText.matchAll(candVolRe)) {
        const v = Number(m[1]);
        const u = m[2].toLowerCase();
        if (Number.isFinite(v) && v > 0) extractedVals.push(u === 'ml' ? v : v * 1000);
      }
    } else if (nc.kind === 'power_w') {
      const candPowRe = /\b(\d+(?:\.\d+)?)\s*(w|watts?|kw)\b/gi;
      for (const m of specText.matchAll(candPowRe)) {
        const v = Number(m[1]);
        const u = m[2].toLowerCase();
        if (Number.isFinite(v) && v > 0) extractedVals.push(u === 'kw' ? v * 1000 : v);
      }
    } else if (nc.kind === 'weight_kg') {
      const candWtRe = /\b(\d+(?:\.\d+)?)\s*(kg|kgs?|g|grams?)\b/gi;
      for (const m of specText.matchAll(candWtRe)) {
        const v = Number(m[1]);
        const u = m[2].toLowerCase();
        if (Number.isFinite(v) && v > 0) extractedVals.push(u.startsWith('k') ? v : v / 1000);
      }
    }

    if (extractedVals.length > 0) {
      const anySatisfies = extractedVals.some((v) => satisfiesNumeric(v, nc.operator, nc.value));
      if (!anySatisfies) {
        return {
          accepted: false,
          reasonCode: 'spec_threshold_mismatch',
          reason: `"${title}" states ${nc.kind} (${extractedVals.join('/')}), which does not satisfy "${nc.raw}".`,
        };
      }
      constraintScore += 3;
    }
  }

  // Exact title/code match vs strong head+qualifier match
  const exactNorm = titleLower.replace(/[^a-z0-9]+/g, ' ').trim();
  const reqNorm = demand.normalizedQuery.replace(/[^a-z0-9]+/g, ' ').trim();
  const matchStrength: 'exact' | 'strong' | 'standard' =
    exactNorm === reqNorm || code.toLowerCase() === reqNorm
      ? 'exact'
      : constraintScore >= 3 ||
          (demand.explicitPreferences.length > 0 &&
            demand.explicitPreferences.every((pref) => allCandTokens.has(pref) || combinedText.includes(pref)))
        ? 'strong'
        : 'standard';

  return {
    accepted: true,
    matchStrength,
    role:
      effectiveRole === 'raw_material'
        ? 'component'
        : effectiveRole === 'service' || effectiveRole === 'unknown'
          ? 'complete_equipment'
          : effectiveRole,
    constraintScore,
    isPrimaryCompleteGoods: factRole === 'complete_equipment' || (factRole !== 'spare_part' && !isNoisyErpSpareLabel),
    reasons: ['head_item_verified', 'role_verified', 'qualifiers_verified'],
  };
}

export interface VariantResolutionInput<T extends VerifiableCandidate> {
  demand: AnalyzedDemand;
  verifiedCandidates: T[];
  /** Optional tenant-approved default entity IDs scoped to this workspace. */
  tenantDefaultEntityIds?: ReadonlySet<string>;
}

export type VariantResolutionOutcome<T extends VerifiableCandidate> =
  | {
      status: 'resolved';
      chosen: T;
      basis: 'exact_code' | 'unique_proven' | 'user_preference' | 'tenant_default' | 'standard_default';
      auditNote: string;
    }
  | {
      status: 'needs_deciding_requirement';
      question: string;
      differingDimensions: string[];
    }
  | {
      status: 'no_match';
      message: string;
    };

/**
 * Deterministic variant resolution WITHOUT product pickers or numbered SKU tables (§6.4):
 *   1. Exact code / exact title match
 *   2. Unique proven match after strict relevance checks
 *   3. Explicit user preference (finish, capacity, wattage, etc.)
 *   4. Tenant-approved default rule (versioned & org-scoped)
 *   5. Standard deterministic default when verified candidates belong to the same clean offering class
 *      (or plain-language deciding-requirement question if zero match / incompatibility).
 */
export function resolveVariantForDemand<T extends VerifiableCandidate>(
  input: VariantResolutionInput<T>,
): VariantResolutionOutcome<T> {
  const { demand, verifiedCandidates, tenantDefaultEntityIds } = input;
  if (verifiedCandidates.length === 0) {
    return {
      status: 'no_match',
      message: `No verified catalog item matched "${demand.rawQuery}".`,
    };
  }

  // 1) Exact code or exact normalized title
  const reqNorm = demand.normalizedQuery.replace(/[^a-z0-9]+/g, ' ').trim();
  const exactHits = verifiedCandidates.filter((c) => {
    const codeNorm = (c.code ?? '').trim().toLowerCase();
    const titleNorm = (c.title ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    return codeNorm === reqNorm || titleNorm === reqNorm;
  });
  if (exactHits.length === 1) {
    return {
      status: 'resolved',
      chosen: exactHits[0],
      basis: 'exact_code',
      auditNote: 'Matched exact identifier/title.',
    };
  }

  // 2) Unique proven match
  if (verifiedCandidates.length === 1) {
    return {
      status: 'resolved',
      chosen: verifiedCandidates[0],
      basis: 'unique_proven',
      auditNote: 'Unique verified catalog match after role and qualifier checks.',
    };
  }

  // 3) Explicit user preference matching (supports both descriptive text AND standard industry SKU finish suffixes like -RG, -G, -B, -BZ, -W, -S)
  const isComboTitle = (title?: string | null): boolean =>
    /\b(?:2\s*in\s*1|2-in-1|3\s*in\s*1|3-in-1|4\s*in\s*1|all[\s-]?in[\s-]?one|cum\s+(?:auto\s+)?(?:soap|sanitizer|hand\s+dryer|dispenser)|combined\s+cabinet|recessed\s+washroom\s+panel)\b/i.test(
      title ?? '',
    ) ||
    /\bwith\s+(?:hand\s+dryer|soap\s+dispenser|paper\s+dispenser|waste\s+bin|dustbin|sensor\s+tap)\s*(?:&|\+|and)\s*(?:hand\s+dryer|soap\s+dispenser|paper\s+dispenser|waste\s+bin|dustbin|sensor\s+tap)\b/i.test(
      title ?? '',
    );
  const isCustomLogoTitle = (title?: string | null): boolean =>
    /\b(?:with\s+[a-z0-9]+\s+logo|custom\s+logo|co[\s-]?branded)\b/i.test(title ?? '');
  const hasPositivePrice = (c: T): boolean =>
    (c.observations ?? []).some(
      (o) =>
        o.kind === 'price' &&
        o.amount !== null &&
        o.valueState !== 'unknown' &&
        Number(o.amount) > 0,
    );

  const candidateMatchesPreferences = (c: T, prefs: string[]): boolean => {
    const title = (c.title ?? '').toLowerCase();
    const code = (c.code ?? '').trim().toUpperCase();
    const factsText = (c.facts ?? []).map((f) => f.valueText ?? '').join(' ').toLowerCase();
    const hay = `${title} ${code.toLowerCase()} ${factsText}`;
    const wantsRoseGold = prefs.includes('rose') && prefs.includes('gold');
    const codeHasRoseGold = /(?:^|[-_/])(?:RG|ROSEGOLD)(?:$|[-_/])/.test(code);
    const codeHasGold = !codeHasRoseGold && /(?:^|[-_/])(?:G|GLD|GOLD|BG|BGL)(?:$|[-_/])/.test(code);
    const codeHasBlack = /(?:^|[-_/])(?:B|BLK|BLACK)(?:$|[-_/])/.test(code);
    const codeHasBronze = /(?:^|[-_/])(?:BZ|BRZ|BRONZE)(?:$|[-_/])/.test(code);
    const codeHasWhite = /(?:^|[-_/])(?:W|WHT|WHITE)(?:$|[-_/])/.test(code);
    const codeHasSilver = /(?:^|[-_/])(?:S|SLV|SILVER|SS)(?:$|[-_/])/.test(code);
    const codeHasChrome = /(?:^|[-_/])(?:CH|CHR|CHROME)(?:$|[-_/])/.test(code);

    for (const pref of prefs) {
      if (pref === 'manual') {
        // Explicit "manual" is handled as a soft ranking boost below rather than hard-eliminating non-automatic standard models
        continue;
      }
      if (wantsRoseGold && (pref === 'rose' || pref === 'gold')) {
        if (/(?:rose\s*gold)/i.test(hay) || codeHasRoseGold) continue;
        return false;
      }
      if (pref === 'gold' && (/\bgold\b/.test(hay) || codeHasGold)) continue;
      if (pref === 'black' && (/\bblack\b/.test(hay) || codeHasBlack)) continue;
      if (pref === 'bronze' && (/\bbronze\b/.test(hay) || codeHasBronze)) continue;
      if (pref === 'white' && (/\bwhite\b/.test(hay) || codeHasWhite)) continue;
      if (pref === 'silver' && (/\bsilver\b/.test(hay) || codeHasSilver)) continue;
      if (pref === 'chrome' && (/\bchrome\b/.test(hay) || codeHasChrome)) continue;
      if (hay.includes(pref)) continue;
      return false;
    }
    return true;
  };

  const softPrefMatchCount = (c: T): number => {
    const prefs = demand.softPreferences ?? [];
    if (prefs.length === 0) return 0;
    const hay = `${(c.title ?? '').toLowerCase()} ${(c.code ?? '').toLowerCase()} ${(c.facts ?? []).map((f) => f.valueText ?? '').join(' ').toLowerCase()}`;
    const hayTokens = new Set(tokenizeNormalized(hay));
    let hits = 0;
    for (const p of prefs) {
      const grp = expandTokenGroup(p);
      if (grp.some((w) => hayTokens.has(w) || hay.includes(w))) {
        // Extra weight for high-specificity design/model tokens (curve, neck, hrt, jrt, slim, handicap, safety)
        hits += /^(?:curve|curved|neck|hrt|jrt|mfold|cfold|slim|slimmest|handicap|safety|brush|brushless)$/.test(p) ? 2 : 1;
      }
    }
    return hits;
  };

  const userAskedToiletPaper = /\b(?:toilet|jumbo|bath\s+tissue)\b/i.test(demand.normalizedQuery);
  const userAskedLogo = /\blogo\b/i.test(demand.normalizedQuery);
  const sortPool = (items: T[]): T[] =>
    items.slice().sort((a, b) => {
      const aPriced = hasPositivePrice(a);
      const bPriced = hasPositivePrice(b);
      if (aPriced !== bPriced) return aPriced ? -1 : 1;
      if (demand.qualifiers.standaloneUnit) {
        const aCombo = isComboTitle(a.title);
        const bCombo = isComboTitle(b.title);
        if (aCombo !== bCombo) return aCombo ? 1 : -1;
      }
      if (!userAskedLogo) {
        const aLogo = isCustomLogoTitle(a.title);
        const bLogo = isCustomLogoTitle(b.title);
        if (aLogo !== bLogo) return aLogo ? 1 : -1;
      }
      if (!userAskedToiletPaper && /\bpaper\b/i.test(demand.normalizedQuery)) {
        const aToilet = /\b(?:toilet\s+paper|toilet\s+roll|jumbo\s+roll)\b/i.test(a.title ?? '');
        const bToilet = /\b(?:toilet\s+paper|toilet\s+roll|jumbo\s+roll)\b/i.test(b.title ?? '');
        if (aToilet !== bToilet) return aToilet ? 1 : -1;
      }
      if (demand.qualifiers.manualOperation) {
        const aExplicitManual = /\bmanual\b/i.test(a.title ?? '');
        const bExplicitManual = /\bmanual\b/i.test(b.title ?? '');
        if (aExplicitManual !== bExplicitManual) return aExplicitManual ? -1 : 1;
      }
      const softDiff = softPrefMatchCount(b) - softPrefMatchCount(a);
      if (softDiff !== 0) return softDiff;
      const scoreDiff = (b.score ?? 0) - (a.score ?? 0);
      if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;
      return (a.code ?? a.entityId ?? '').localeCompare(b.code ?? b.entityId ?? '');
    });

  const nonManualPrefs = demand.explicitPreferences.filter((p) => p !== 'manual');
  if (nonManualPrefs.length > 0) {
    const prefHits = verifiedCandidates.filter((c) => candidateMatchesPreferences(c, nonManualPrefs));
    if (prefHits.length === 1) {
      return {
        status: 'resolved',
        chosen: prefHits[0],
        basis: 'user_preference',
        auditNote: `Resolved using requested preference (${nonManualPrefs.join(', ')}).`,
      };
    }
    if (prefHits.length > 1) {
      const pricedPref = prefHits.filter((c) =>
        (c.observations ?? []).some((o) => o.kind === 'price' && o.amount !== null && o.valueState !== 'unknown'),
      );
      const rankedPref = sortPool(pricedPref.length > 0 ? pricedPref : prefHits);
      return {
        status: 'resolved',
        chosen: rankedPref[0],
        basis: 'user_preference',
        auditNote: `Selected verified match matching requested preference (${nonManualPrefs.join(', ')}).`,
      };
    }
  }

  // 4) Tenant-approved default rule
  if (tenantDefaultEntityIds && tenantDefaultEntityIds.size > 0) {
    const defHits = verifiedCandidates.filter((c) => c.entityId && tenantDefaultEntityIds.has(c.entityId));
    if (defHits.length >= 1) {
      return {
        status: 'resolved',
        chosen: defHits[0],
        basis: 'tenant_default',
        auditNote: 'Resolved using workspace-approved default offering rule.',
      };
    }
  }

  // 5) Prefer standard verified offering (highest score with valid price; deprioritize colored/exotic finish
  //    suffixes like -B, -RG, -G, -BZ, -W when the user did NOT ask for a color/finish so base SKUs win!)
  const priced = verifiedCandidates.filter((c) =>
    (c.observations ?? []).some((o) => o.kind === 'price' && o.amount !== null && o.valueState !== 'unknown'),
  );
  const pool = priced.length > 0 ? priced : verifiedCandidates;
  const userRequestedColorOrExotic =
    /\b(?:black|white|silver|chrome|gold|rose|bronze|copper|grey|gray|matte|sound|behind\s+mirror|uv)\b/i.test(
      demand.normalizedQuery,
    );
  const standardPool = userRequestedColorOrExotic
    ? pool
    : pool.filter(
        (c) =>
          !/\b(?:gold|rose\s+gold|bronze|copper|sound\s+system|behind\s+mirror|with\s+uv)\b/i.test(c.title ?? '') &&
          !/(?:^|[-_/])(?:rg|g|bz|b|blk|black|w|wht|white)$/i.test((c.code ?? '').trim()),
      );
  const ranked = sortPool(standardPool.length > 0 ? standardPool : pool);

  return {
    status: 'resolved',
    chosen: ranked[0],
    basis: 'standard_default',
    auditNote: 'Selected standard verified match (reply in chat to switch finish, capacity, or model).',
  };
}
