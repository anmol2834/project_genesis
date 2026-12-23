/**
 * Generalized typed measure registry, unit conversion, Indian number parsing,
 * and strict qualifier-aware predicate evaluation.
 *
 * Replaces domain-specific hardcoding (e.g. flight-only checks) with one
 * auditable engine covering duration, length, mass, power, voltage, airflow,
 * sound, count, money, and workspace-defined custom measures.
 */
import { Decimal } from 'decimal.js';

export type MeasureOperator = '>=' | '<=' | '>' | '<' | '=' | 'between';

export type MeasureVerdict =
  | 'verified'
  | 'below_threshold'
  | 'above_threshold'
  | 'upper_bound_only'
  | 'lower_bound_only'
  | 'typical_only'
  | 'partial_range'
  | 'not_continuous'
  | 'different_measure'
  | 'incompatible_unit'
  | 'unknown';

export interface MeasureDefinitionSpec {
  measureKey: string;
  label: string;
  subjectRole: string;
  dimension: string;
  canonicalUnit: string;
  allowedOperators: MeasureOperator[];
  /** Map from lowercase unit token -> multiplier to reach canonicalUnit. */
  unitConversions: Record<string, number>;
  qualifierPolicy: 'strict_guarantee' | 'allow_typical';
  fieldAliases: RegExp[];
  excludedFieldAliases: RegExp[];
  continuityDisqualifiers?: RegExp[];
}

export interface MeasureFactInput {
  entityId: string;
  code: string;
  title: string;
  fieldKey: string;
  valueState: string;
  valueNumeric: string | null;
  rangeMin: string | null;
  rangeMax: string | null;
  minInclusive?: boolean | null;
  maxInclusive?: boolean | null;
  qualifier: string | null;
  unit: string | null;
  conditions: Record<string, unknown>;
  evidenceId: string;
  raw: string | null;
  header: string[];
}

export interface MeasurePredicate {
  measureKey: string;
  operator: MeasureOperator;
  /** Threshold value (or lower bound for 'between') in `unit`. */
  value: string | number;
  /** Upper bound for 'between' in `unit`. */
  maxValue?: string | number | null;
  unit: string;
  requiresContinuous?: boolean;
}

export interface MeasureEvaluationResult {
  entityId: string;
  code: string;
  title: string;
  fieldKey: string;
  verdict: MeasureVerdict;
  canonicalValue: string | null;
  canonicalRangeMin: string | null;
  canonicalRangeMax: string | null;
  canonicalUnit: string;
  qualifier: string | null;
  rawValue: string | null;
  reason: string;
  evidenceId: string;
}

/* --------------------------------------------------------------------------
 * Canonical unit conversion tables (exact Decimal multipliers)
 * -------------------------------------------------------------------------- */

export const DIMENSION_UNITS: Record<string, { canonical: string; factors: Record<string, number> }> = {
  duration: {
    canonical: 'min',
    factors: {
      s: 1 / 60,
      sec: 1 / 60,
      secs: 1 / 60,
      second: 1 / 60,
      seconds: 1 / 60,
      min: 1,
      mins: 1,
      minute: 1,
      minutes: 1,
      m: 1,
      h: 60,
      hr: 60,
      hrs: 60,
      hour: 60,
      hours: 60,
      ghanta: 60,
      ghante: 60,
      d: 1440,
      day: 1440,
      days: 1440,
      din: 1440,
    },
  },
  length: {
    canonical: 'mm',
    factors: {
      mm: 1,
      millimeter: 1,
      millimeters: 1,
      millimetre: 1,
      millimetres: 1,
      cm: 10,
      centimeter: 10,
      centimeters: 10,
      centimetre: 10,
      centimetres: 10,
      m: 1000,
      mtr: 1000,
      mtrs: 1000,
      meter: 1000,
      meters: 1000,
      metre: 1000,
      metres: 1000,
      in: 25.4,
      inch: 25.4,
      inches: 25.4,
      '"': 25.4,
      ft: 304.8,
      foot: 304.8,
      feet: 304.8,
      "'": 304.8,
    },
  },
  mass: {
    canonical: 'g',
    factors: {
      mg: 0.001,
      g: 1,
      gm: 1,
      gms: 1,
      gram: 1,
      grams: 1,
      kg: 1000,
      kgs: 1000,
      kilo: 1000,
      kilos: 1000,
      kilogram: 1000,
      kilograms: 1000,
      lb: 453.59237,
      lbs: 453.59237,
      pound: 453.59237,
      pounds: 453.59237,
      t: 1_000_000,
      ton: 1_000_000,
      tons: 1_000_000,
      tonne: 1_000_000,
      tonnes: 1_000_000,
      mt: 1_000_000,
    },
  },
  power: {
    canonical: 'W',
    factors: {
      w: 1,
      watt: 1,
      watts: 1,
      kw: 1000,
      kilowatt: 1000,
      kilowatts: 1000,
      hp: 745.7,
    },
  },
  voltage: {
    canonical: 'V',
    factors: {
      v: 1,
      volt: 1,
      volts: 1,
      vac: 1,
      vdc: 1,
      kv: 1000,
    },
  },
  flow_rate: {
    canonical: 'm3/h',
    factors: {
      'm3/h': 1,
      'm3/hr': 1,
      cmh: 1,
      cfm: 1.6990108,
      lpm: 0.06,
      'l/min': 0.06,
    },
  },
  sound: {
    canonical: 'dB',
    factors: {
      db: 1,
      dba: 1,
      'db(a)': 1,
    },
  },
  volume: {
    canonical: 'ml',
    factors: {
      ml: 1,
      milliliter: 1,
      milliliters: 1,
      millilitre: 1,
      millilitres: 1,
      cc: 1,
      cl: 10,
      dl: 100,
      l: 1000,
      ltr: 1000,
      ltrs: 1000,
      liter: 1000,
      liters: 1000,
      litre: 1000,
      litres: 1000,
      oz: 29.5735,
      floz: 29.5735,
      gal: 3785.411784,
      gallon: 3785.411784,
      gallons: 3785.411784,
    },
  },
  count: {
    canonical: 'count',
    factors: {
      count: 1,
      unit: 1,
      units: 1,
      pc: 1,
      pcs: 1,
      piece: 1,
      pieces: 1,
      nos: 1,
      no: 1,
      ea: 1,
      each: 1,
    },
  },
};

export function normalizeUnitToken(unit: string | null | undefined): string {
  return (unit ?? '').trim().toLowerCase().replace(/\s+/g, '');
}

export function convertUnit(
  value: string | number,
  fromUnit: string | null | undefined,
  dimension: string,
  customConversions?: Record<string, number>,
): { value: Decimal; canonicalUnit: string } | null {
  const table = DIMENSION_UNITS[dimension];
  const from = normalizeUnitToken(fromUnit);
  if (!from) return null;
  const factors = { ...(table?.factors ?? {}), ...(customConversions ?? {}) };
  const factor = factors[from];
  if (factor === undefined) return null;
  try {
    const dec = new Decimal(value);
    if (!dec.isFinite()) return null;
    return {
      value: dec.times(factor),
      canonicalUnit: table?.canonical ?? from,
    };
  } catch {
    return null;
  }
}

/* --------------------------------------------------------------------------
 * Built-in generic measure definitions (workspace definitions override/extend)
 * -------------------------------------------------------------------------- */

const CONTINUITY_DISQUALIFIERS = [
  /(swap|total|combined|with\s+(spare|extra)\s+batter|multiple\s+batter|cumulative|intermittent|duty\s*cycle)/i,
];

export const BUILTIN_MEASURES: Record<string, MeasureDefinitionSpec> = {
  continuous_airborne_duration: {
    measureKey: 'continuous_airborne_duration',
    label: 'Continuous airborne duration',
    subjectRole: 'vehicle',
    dimension: 'duration',
    canonicalUnit: 'min',
    allowedOperators: ['>=', '<=', '>', '<', '=', 'between'],
    unitConversions: DIMENSION_UNITS.duration.factors,
    qualifierPolicy: 'strict_guarantee',
    fieldAliases: [/(flight|flying|endurance|airborne|air[_ ]?time|hover|udan|udne)/i],
    excludedFieldAliases: [/(controller|remote|transmitter|charging|charge[_ ]?time|standby|battery[_ ]?life[_ ]?of[_ ]?controller)/i],
    continuityDisqualifiers: CONTINUITY_DISQUALIFIERS,
  },
  operating_duration: {
    measureKey: 'operating_duration',
    label: 'Operating / runtime duration',
    subjectRole: 'offering',
    dimension: 'duration',
    canonicalUnit: 'min',
    allowedOperators: ['>=', '<=', '>', '<', '=', 'between'],
    unitConversions: DIMENSION_UNITS.duration.factors,
    qualifierPolicy: 'strict_guarantee',
    fieldAliases: [/(runtime|run[_ ]?time|operating[_ ]?time|duration|backup|endurance|flight|battery[_ ]?life)/i],
    excludedFieldAliases: [/(charging|charge[_ ]?time|standby|warranty|lead[_ ]?time|delivery)/i],
    continuityDisqualifiers: CONTINUITY_DISQUALIFIERS,
  },
  service_duration: {
    measureKey: 'service_duration',
    label: 'Service / visit duration',
    subjectRole: 'service',
    dimension: 'duration',
    canonicalUnit: 'min',
    allowedOperators: ['>=', '<=', '>', '<', '=', 'between'],
    unitConversions: DIMENSION_UNITS.duration.factors,
    qualifierPolicy: 'strict_guarantee',
    fieldAliases: [/(service\.duration|visit[_ ]?duration|session[_ ]?duration|turnaround|duration)/i],
    excludedFieldAliases: [/(warranty|validity|contract)/i],
  },
  response_sla: {
    measureKey: 'response_sla',
    label: 'Response SLA',
    subjectRole: 'service',
    dimension: 'duration',
    canonicalUnit: 'min',
    allowedOperators: ['<=', '<', '=', 'between'],
    unitConversions: DIMENSION_UNITS.duration.factors,
    qualifierPolicy: 'strict_guarantee',
    fieldAliases: [/(sla|response[_ ]?time|resolution[_ ]?time|tat)/i],
    excludedFieldAliases: [/(charging|flight|warranty)/i],
  },
  opening_width: {
    measureKey: 'opening_width',
    label: 'Width / opening coverage',
    subjectRole: 'offering',
    dimension: 'length',
    canonicalUnit: 'mm',
    allowedOperators: ['>=', '<=', '>', '<', '=', 'between'],
    unitConversions: DIMENSION_UNITS.length.factors,
    qualifierPolicy: 'strict_guarantee',
    fieldAliases: [/(width|door[_ ]?width|opening[_ ]?width|span|length|coverage[_ ]?width|size)/i],
    excludedFieldAliases: [/(package|packaging|box|carton|shipping|mounting[_ ]?height|height|depth)/i],
  },
  mounting_height: {
    measureKey: 'mounting_height',
    label: 'Mounting / operating height',
    subjectRole: 'offering',
    dimension: 'length',
    canonicalUnit: 'mm',
    allowedOperators: ['>=', '<=', '>', '<', '=', 'between'],
    unitConversions: DIMENSION_UNITS.length.factors,
    qualifierPolicy: 'strict_guarantee',
    fieldAliases: [/(mount(?:ing)?[_ ]?height|install(?:ation)?[_ ]?height|max[_ ]?height|effective[_ ]?height|height|throw)/i],
    excludedFieldAliases: [/(package|packaging|box|carton|shipping|width)/i],
  },
  weight: {
    measureKey: 'weight',
    label: 'Weight / mass',
    subjectRole: 'offering',
    dimension: 'mass',
    canonicalUnit: 'g',
    allowedOperators: ['>=', '<=', '>', '<', '=', 'between'],
    unitConversions: DIMENSION_UNITS.mass.factors,
    qualifierPolicy: 'strict_guarantee',
    fieldAliases: [/(weight|mass|payload|load[_ ]?capacity)/i],
    excludedFieldAliases: [/(shipping[_ ]?weight|gross[_ ]?weight|package)/i],
  },
  power_rating: {
    measureKey: 'power_rating',
    label: 'Power rating',
    subjectRole: 'offering',
    dimension: 'power',
    canonicalUnit: 'W',
    allowedOperators: ['>=', '<=', '>', '<', '=', 'between'],
    unitConversions: DIMENSION_UNITS.power.factors,
    qualifierPolicy: 'strict_guarantee',
    fieldAliases: [/(power|wattage|watt|consumption|motor[_ ]?power|output[_ ]?power)/i],
    excludedFieldAliases: [],
  },
  noise_level: {
    measureKey: 'noise_level',
    label: 'Noise level',
    subjectRole: 'offering',
    dimension: 'sound',
    canonicalUnit: 'dB',
    allowedOperators: ['<=', '<', '>=', '>', '=', 'between'],
    unitConversions: DIMENSION_UNITS.sound.factors,
    qualifierPolicy: 'strict_guarantee',
    fieldAliases: [/(noise|sound|decibel|db)/i],
    excludedFieldAliases: [],
  },
  capacity: {
    measureKey: 'capacity',
    label: 'Volume / capacity',
    subjectRole: 'offering',
    dimension: 'volume',
    canonicalUnit: 'ml',
    allowedOperators: ['=', '>=', '<=', '>', '<', 'between'],
    unitConversions: DIMENSION_UNITS.volume.factors,
    qualifierPolicy: 'strict_guarantee',
    fieldAliases: [/(capacity|volume|tank|reservoir|bottle[_ ]?size|container[_ ]?size|fill[_ ]?capacity|ml|litr|liter)/i],
    excludedFieldAliases: [/(package|packaging|carton|shipping|dosage|drop[_ ]?volume|dispense[_ ]?volume)/i],
  },
};

export function fromWorkspaceMeasureRow(row: {
  measure_key: string;
  label: string;
  subject_role: string;
  dimension: string;
  canonical_unit: string;
  allowed_operators: string[];
  unit_conversions: Record<string, number> | null;
  qualifier_policy: string;
  field_aliases: string[];
  excluded_field_aliases: string[];
}): MeasureDefinitionSpec {
  const safeRegex = (pattern: string): RegExp | null => {
    try {
      return new RegExp(pattern, 'i');
    } catch {
      return null;
    }
  };
  return {
    measureKey: row.measure_key,
    label: row.label,
    subjectRole: row.subject_role,
    dimension: row.dimension,
    canonicalUnit: row.canonical_unit,
    allowedOperators: (row.allowed_operators ?? ['>=', '<=', '=', 'between']) as MeasureOperator[],
    unitConversions: {
      ...(DIMENSION_UNITS[row.dimension]?.factors ?? {}),
      ...(row.unit_conversions ?? {}),
    },
    qualifierPolicy: row.qualifier_policy === 'allow_typical' ? 'allow_typical' : 'strict_guarantee',
    fieldAliases: (row.field_aliases ?? []).map(safeRegex).filter((r): r is RegExp => r !== null),
    excludedFieldAliases: (row.excluded_field_aliases ?? []).map(safeRegex).filter((r): r is RegExp => r !== null),
    continuityDisqualifiers: row.dimension === 'duration' ? CONTINUITY_DISQUALIFIERS : undefined,
  };
}

/**
 * Evaluates a single typed fact against a numeric/measure predicate.
 * Never treats `up_to`, `typical`, `approx`, or non-continuous figures as a
 * verified minimum guarantee.
 */
export function evaluateMeasureFact(
  fact: MeasureFactInput,
  predicate: MeasurePredicate,
  definition: MeasureDefinitionSpec,
): MeasureEvaluationResult {
  const base = {
    entityId: fact.entityId,
    code: fact.code,
    title: fact.title,
    fieldKey: fact.fieldKey,
    canonicalUnit: definition.canonicalUnit,
    qualifier: fact.qualifier,
    rawValue: fact.raw,
    evidenceId: fact.evidenceId,
  };

  const labelText = `${fact.fieldKey} ${(fact.header ?? []).join(' ')} ${fact.raw ?? ''} ${JSON.stringify(fact.conditions ?? {})}`;
  const matchesExcluded = definition.excludedFieldAliases.some((re) => re.test(fact.fieldKey) || re.test((fact.header ?? []).join(' ')));
  const matchesIncluded =
    definition.fieldAliases.length === 0 ||
    definition.fieldAliases.some((re) => re.test(fact.fieldKey) || re.test((fact.header ?? []).join(' ')));

  if (matchesExcluded || !matchesIncluded) {
    return {
      ...base,
      verdict: 'different_measure',
      canonicalValue: null,
      canonicalRangeMin: null,
      canonicalRangeMax: null,
      reason: `Field "${fact.fieldKey}" measures a different attribute than ${definition.label}.`,
    };
  }

  if (predicate.requiresContinuous && definition.continuityDisqualifiers?.some((re) => re.test(labelText))) {
    return {
      ...base,
      verdict: 'not_continuous',
      canonicalValue: null,
      canonicalRangeMin: null,
      canonicalRangeMax: null,
      reason: 'Source figure describes cumulative, intermittent, or battery-swapped operation rather than continuous operation.',
    };
  }

  if (fact.valueState !== 'value' && fact.valueState !== 'zero') {
    return {
      ...base,
      verdict: 'unknown',
      canonicalValue: null,
      canonicalRangeMin: null,
      canonicalRangeMax: null,
      reason: `Field "${fact.fieldKey}" has state "${fact.valueState}".`,
    };
  }

  const target = convertUnit(predicate.value, predicate.unit, definition.dimension, definition.unitConversions);
  const targetMax =
    predicate.maxValue !== undefined && predicate.maxValue !== null
      ? convertUnit(predicate.maxValue, predicate.unit, definition.dimension, definition.unitConversions)
      : null;
  if (!target) {
    return {
      ...base,
      verdict: 'incompatible_unit',
      canonicalValue: null,
      canonicalRangeMin: null,
      canonicalRangeMax: null,
      reason: `Predicate unit "${predicate.unit}" is incompatible with dimension "${definition.dimension}".`,
    };
  }

  const factUnit = fact.unit ?? definition.canonicalUnit;
  const valConverted =
    fact.valueState === 'zero'
      ? { value: new Decimal(0), canonicalUnit: definition.canonicalUnit }
      : fact.valueNumeric !== null
        ? convertUnit(fact.valueNumeric, factUnit, definition.dimension, definition.unitConversions)
        : null;
  const minConverted =
    fact.rangeMin !== null ? convertUnit(fact.rangeMin, factUnit, definition.dimension, definition.unitConversions) : null;
  const maxConverted =
    fact.rangeMax !== null ? convertUnit(fact.rangeMax, factUnit, definition.dimension, definition.unitConversions) : null;

  if (!valConverted && !(minConverted && maxConverted)) {
    return {
      ...base,
      verdict: 'incompatible_unit',
      canonicalValue: null,
      canonicalRangeMin: null,
      canonicalRangeMax: null,
      reason: `Fact unit "${factUnit}" could not be converted to ${definition.canonicalUnit}.`,
    };
  }

  const canonicalValue = valConverted?.value.toString() ?? minConverted?.value.toString() ?? null;
  const canonicalRangeMin = minConverted?.value.toString() ?? null;
  const canonicalRangeMax = maxConverted?.value.toString() ?? null;
  const qualifier = fact.qualifier ?? 'exact';

  // Qualifier checks for strict guarantee
  if (definition.qualifierPolicy === 'strict_guarantee' && (qualifier === 'typical' || qualifier === 'approx')) {
    return {
      ...base,
      verdict: 'typical_only',
      canonicalValue,
      canonicalRangeMin,
      canonicalRangeMax,
      reason: `Source states a "${qualifier}" value (${fact.raw ?? canonicalValue}), which does not establish a hard guarantee.`,
    };
  }

  const op = predicate.operator;
  const isLowerCheck = op === '>=' || op === '>';
  const isUpperCheck = op === '<=' || op === '<';

  if (qualifier === 'up_to' && isLowerCheck) {
    return {
      ...base,
      verdict: 'upper_bound_only',
      canonicalValue,
      canonicalRangeMin,
      canonicalRangeMax,
      reason: `Source states an upper bound ("up to ${fact.raw ?? canonicalValue}"), which cannot guarantee at least ${predicate.value} ${predicate.unit}.`,
    };
  }

  if (qualifier === 'min' && isUpperCheck) {
    return {
      ...base,
      verdict: 'lower_bound_only',
      canonicalValue,
      canonicalRangeMin,
      canonicalRangeMax,
      reason: `Source states only a minimum floor ("min ${fact.raw ?? canonicalValue}"), which cannot guarantee at most ${predicate.value} ${predicate.unit}.`,
    };
  }

  // Range evaluation
  if (qualifier === 'range' && minConverted && maxConverted) {
    const lo = minConverted.value;
    const hi = maxConverted.value;
    if (op === '>=') {
      if (lo.greaterThanOrEqualTo(target.value)) {
        return { ...base, verdict: 'verified', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range minimum ${lo} ${definition.canonicalUnit} meets >= ${target.value} ${definition.canonicalUnit}.` };
      }
      if (hi.lessThan(target.value)) {
        return { ...base, verdict: 'below_threshold', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range maximum ${hi} ${definition.canonicalUnit} is below ${target.value} ${definition.canonicalUnit}.` };
      }
      return { ...base, verdict: 'partial_range', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range ${lo}–${hi} ${definition.canonicalUnit} straddles threshold ${target.value} ${definition.canonicalUnit}.` };
    }
    if (op === '>') {
      if (lo.greaterThan(target.value)) {
        return { ...base, verdict: 'verified', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range minimum ${lo} exceeds ${target.value} ${definition.canonicalUnit}.` };
      }
      if (hi.lessThanOrEqualTo(target.value)) {
        return { ...base, verdict: 'below_threshold', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range maximum ${hi} does not exceed ${target.value} ${definition.canonicalUnit}.` };
      }
      return { ...base, verdict: 'partial_range', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range ${lo}–${hi} straddles ${target.value} ${definition.canonicalUnit}.` };
    }
    if (op === '<=') {
      if (hi.lessThanOrEqualTo(target.value)) {
        return { ...base, verdict: 'verified', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range maximum ${hi} meets <= ${target.value} ${definition.canonicalUnit}.` };
      }
      if (lo.greaterThan(target.value)) {
        return { ...base, verdict: 'above_threshold', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range minimum ${lo} exceeds ${target.value} ${definition.canonicalUnit}.` };
      }
      return { ...base, verdict: 'partial_range', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range ${lo}–${hi} straddles ceiling ${target.value} ${definition.canonicalUnit}.` };
    }
    if (op === '<') {
      if (hi.lessThan(target.value)) {
        return { ...base, verdict: 'verified', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range maximum ${hi} is below ${target.value} ${definition.canonicalUnit}.` };
      }
      if (lo.greaterThanOrEqualTo(target.value)) {
        return { ...base, verdict: 'above_threshold', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range minimum ${lo} is not below ${target.value} ${definition.canonicalUnit}.` };
      }
      return { ...base, verdict: 'partial_range', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range ${lo}–${hi} straddles ${target.value} ${definition.canonicalUnit}.` };
    }
    if (op === 'between' && targetMax) {
      if (lo.greaterThanOrEqualTo(target.value) && hi.lessThanOrEqualTo(targetMax.value)) {
        return { ...base, verdict: 'verified', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range ${lo}–${hi} lies within ${target.value}–${targetMax.value} ${definition.canonicalUnit}.` };
      }
      if (hi.lessThan(target.value)) {
        return { ...base, verdict: 'below_threshold', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range ${lo}–${hi} is below ${target.value} ${definition.canonicalUnit}.` };
      }
      if (lo.greaterThan(targetMax.value)) {
        return { ...base, verdict: 'above_threshold', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range ${lo}–${hi} is above ${targetMax.value} ${definition.canonicalUnit}.` };
      }
      return { ...base, verdict: 'partial_range', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `Range ${lo}–${hi} partially overlaps ${target.value}–${targetMax.value} ${definition.canonicalUnit}.` };
    }
  }

  // Scalar evaluation
  const v = valConverted!.value;
  if (op === '>=') {
    const ok = fact.minInclusive === false ? v.greaterThan(target.value) : v.greaterThanOrEqualTo(target.value);
    return {
      ...base,
      verdict: ok ? 'verified' : 'below_threshold',
      canonicalValue,
      canonicalRangeMin,
      canonicalRangeMax,
      reason: ok ? `${v} ${definition.canonicalUnit} meets >= ${target.value} ${definition.canonicalUnit}.` : `${v} ${definition.canonicalUnit} is below ${target.value} ${definition.canonicalUnit}.`,
    };
  }
  if (op === '>') {
    const ok = v.greaterThan(target.value);
    return { ...base, verdict: ok ? 'verified' : 'below_threshold', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: ok ? `${v} > ${target.value}` : `${v} <= ${target.value}` };
  }
  if (op === '<=') {
    const ok = fact.maxInclusive === false ? v.lessThan(target.value) : v.lessThanOrEqualTo(target.value);
    return {
      ...base,
      verdict: ok ? 'verified' : 'above_threshold',
      canonicalValue,
      canonicalRangeMin,
      canonicalRangeMax,
      reason: ok ? `${v} ${definition.canonicalUnit} meets <= ${target.value} ${definition.canonicalUnit}.` : `${v} ${definition.canonicalUnit} exceeds ${target.value} ${definition.canonicalUnit}.`,
    };
  }
  if (op === '<') {
    const ok = v.lessThan(target.value);
    return { ...base, verdict: ok ? 'verified' : 'above_threshold', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: ok ? `${v} < ${target.value}` : `${v} >= ${target.value}` };
  }
  if (op === '=') {
    const ok = v.equals(target.value);
    return { ...base, verdict: ok ? 'verified' : v.lessThan(target.value) ? 'below_threshold' : 'above_threshold', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: ok ? `Exact match ${v}` : `${v} != ${target.value}` };
  }
  if (op === 'between' && targetMax) {
    if (v.greaterThanOrEqualTo(target.value) && v.lessThanOrEqualTo(targetMax.value)) {
      return { ...base, verdict: 'verified', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: `${v} is within ${target.value}–${targetMax.value} ${definition.canonicalUnit}.` };
    }
    return {
      ...base,
      verdict: v.lessThan(target.value) ? 'below_threshold' : 'above_threshold',
      canonicalValue,
      canonicalRangeMin,
      canonicalRangeMax,
      reason: `${v} is outside ${target.value}–${targetMax.value} ${definition.canonicalUnit}.`,
    };
  }

  return { ...base, verdict: 'unknown', canonicalValue, canonicalRangeMin, canonicalRangeMax, reason: 'Unsupported comparison.' };
}

/* --------------------------------------------------------------------------
 * Indian & Hinglish number parsing (exact Decimal strings)
 * -------------------------------------------------------------------------- */

const HINDI_UNITS: Record<string, number> = {
  ek: 1,
  one: 1,
  do: 2,
  two: 2,
  teen: 3,
  three: 3,
  chaar: 4,
  char: 4,
  four: 4,
  paanch: 5,
  panch: 5,
  five: 5,
  chhe: 6,
  che: 6,
  six: 6,
  saat: 7,
  sat: 7,
  seven: 7,
  aath: 8,
  ath: 8,
  eight: 8,
  nau: 9,
  nine: 9,
  das: 10,
  ten: 10,
  gyarah: 11,
  barah: 12,
  pandrah: 15,
  bees: 20,
  pachees: 25,
  pachis: 25,
  tees: 30,
  chalees: 40,
  pachaas: 50,
  pachas: 50,
  saath: 60,
  sattar: 70,
  assi: 80,
  nabbe: 90,
  sau: 100,
  dedh: 1.5,
  dhai: 2.5,
  aadha: 0.5,
  adha: 0.5,
};

const INDIAN_SCALES: Record<string, number> = {
  k: 1_000,
  thousand: 1_000,
  hazaar: 1_000,
  hajar: 1_000,
  hazar: 1_000,
  lakh: 100_000,
  lakhs: 100_000,
  lac: 100_000,
  lacs: 100_000,
  crore: 10_000_000,
  crores: 10_000_000,
  cr: 10_000_000,
};

/**
 * Parses Indian numeric expressions such as:
 *   "1,00,000" -> "100000"
 *   "1 lakh" -> "100000"
 *   "10 hazaar" -> "10000"
 *   "das hazaar" -> "10000"
 *   "dedh lakh" -> "150000"
 *   "₹2,50,000" -> "250000"
 *   "50k" -> "50000"
 */
export function parseIndianNumberExpression(raw: string): string | null {
  const cleaned = raw
    .normalize('NFKC')
    .replace(/[₹$€£]/g, '')
    .replace(/\b(rs\.?|inr|usd|eur|gbp|aed|rupees?|rupaye|rupay)\b/gi, '')
    .trim()
    .toLowerCase();
  if (!cleaned) return null;

  // 1) Digit + optional Indian scale word: "1,00,000", "1.5 lakh", "10 hazaar", "50k"
  const numScale = /^(\d(?:[\d,]*\d)?(?:\.\d+)?)\s*(k|thousand|hazaar|hajar|hazar|lakhs?|lacs?|crores?|cr)?$/i.exec(cleaned);
  if (numScale) {
    const digits = numScale[1].replace(/,/g, '');
    const scale = numScale[2] ? INDIAN_SCALES[numScale[2].toLowerCase()] ?? 1 : 1;
    try {
      const dec = new Decimal(digits).times(scale);
      return dec.isFinite() ? dec.toString() : null;
    } catch {
      return null;
    }
  }

  // 2) Hindi/English word + scale word: "das hazaar", "ek lakh", "dedh lakh", "pachaas hazaar"
  const wordScale = /^([a-z]+)\s+(k|thousand|hazaar|hajar|hazar|lakhs?|lacs?|crores?|cr)$/i.exec(cleaned);
  if (wordScale) {
    const base = HINDI_UNITS[wordScale[1]];
    const scale = INDIAN_SCALES[wordScale[2]];
    if (base !== undefined && scale !== undefined) {
      return new Decimal(base).times(scale).toString();
    }
  }

  // 3) Single Hindi/English number word: "das", "pachaas"
  if (HINDI_UNITS[cleaned] !== undefined) {
    return new Decimal(HINDI_UNITS[cleaned]).toString();
  }

  return null;
}
