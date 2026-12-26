import { describe, expect, it } from 'vitest';
import {
  damerauLevenshtein,
  decideIdentifierMatch,
  isTypoMatchWord,
  normalizeCompoundWords,
  weightedCodeDistance,
  type IdentifierCandidate,
} from './identifier-fuzzy.js';
import { analyzeRequestedDemand, verifyCandidateRelevance } from './relevance-verifier.js';

const SAMPLE_CATALOG: IdentifierCandidate[] = [
  { entityId: 'e-62', code: 'DAHD0062', title: 'High Quality ABS With Slimmest High Speed Hand Dryer', entityKind: 'product_variant' },
  { entityId: 'e-63', code: 'DAHD0063', title: 'Air Purifier Hand Dryer With Brushless, UV Lamp Sterilizing, High Speed', entityKind: 'product_variant' },
  { entityId: 'e-61', code: 'DAHD0061', title: 'Slimmest High Speed Hand Dryer SS304', entityKind: 'product_variant' },
  { entityId: 'e-11', code: 'DAHD0011', title: 'Led Hand Dryer 2 Wave White 1800W (Warranty: 1 Year)', entityKind: 'product_variant' },
  { entityId: 'e-53', code: 'DSDR0053', title: 'New ABS Soap Dispenser 800ML', entityKind: 'product_variant' },
  { entityId: 'e-146', code: 'DSDR0146', title: '1200ML Stainless Steel Soap Dispenser', entityKind: 'product_variant' },
  { entityId: 'e-16rg', code: 'DAST0016-RG', title: 'Automatic Curve-Neck Sensor Tap Rose Gold', entityKind: 'product_variant' },
  { entityId: 'e-16b', code: 'DAST0016-B', title: 'Automatic Curve-Neck Sensor Tap Black', entityKind: 'product_variant' },
  { entityId: 'e-a10', code: 'A10', title: 'Compact Bracket A10', entityKind: 'product_variant' },
  { entityId: 'e-a11', code: 'A11', title: 'Compact Bracket A11', entityKind: 'product_variant' },
];

describe('identifier-fuzzy — fault-tolerant SKU & code recovery', () => {
  it('resolves exact and separator/Unicode-dash normalized SKUs', () => {
    const exact = decideIdentifierMatch('DSDR0146', SAMPLE_CATALOG);
    expect(exact.status).toBe('exact');
    if (exact.status === 'exact') expect(exact.match.code).toBe('DSDR0146');

    const enDash = decideIdentifierMatch('DAST0016–RG', SAMPLE_CATALOG);
    expect(enDash.status).toBe('exact');
    if (enDash.status === 'exact') expect(enDash.match.code).toBe('DAST0016-RG');

    const noDash = decideIdentifierMatch('DAST0016RG', SAMPLE_CATALOG);
    expect(noDash.status).toBe('exact');
    if (noDash.status === 'exact') expect(noDash.match.code).toBe('DAST0016-RG');
  });

  it('auto-recovers OCR confusables (O<->0, I/L<->1) cleanly without guessing', () => {
    const ocrZero = decideIdentifierMatch('DSDRO146', SAMPLE_CATALOG);
    expect(ocrZero.status).toBe('corrected');
    if (ocrZero.status === 'corrected') {
      expect(ocrZero.match.code).toBe('DSDR0146');
      expect(ocrZero.correctionKind).toBe('ocr_confusable');
      expect(ocrZero.correctedFrom).toBe('DSDRO146');
    }

    const ocrOne = decideIdentifierMatch('DAHD00II', SAMPLE_CATALOG);
    expect(ocrOne.status).toBe('corrected');
    if (ocrOne.status === 'corrected') {
      expect(ocrOne.match.code).toBe('DAHD0011');
      expect(ocrOne.correctionKind).toBe('ocr_confusable');
    }
  });

  it('auto-recovers missing leading zeros when structurally unique', () => {
    const droppedZero = decideIdentifierMatch('DSDR146', SAMPLE_CATALOG);
    expect(droppedZero.status).toBe('corrected');
    if (droppedZero.status === 'corrected') {
      expect(droppedZero.match.code).toBe('DSDR0146');
      expect(droppedZero.correctionKind).toBe('zero_padding');
    }

    const droppedTwoZeros = decideIdentifierMatch('DAHD62', SAMPLE_CATALOG);
    expect(droppedTwoZeros.status).toBe('corrected');
    if (droppedTwoZeros.status === 'corrected') {
      expect(droppedTwoZeros.match.code).toBe('DAHD0062');
      expect(droppedTwoZeros.correctionKind).toBe('zero_padding');
    }
  });

  it('auto-recovers an unambiguous single-edit adjacent transposition on >=6 char codes', () => {
    expect(damerauLevenshtein('dsdr0164', 'dsdr0146')).toBe(1);
    const transposed = decideIdentifierMatch('DSDR0164', SAMPLE_CATALOG);
    expect(transposed.status).toBe('corrected');
    if (transposed.status === 'corrected') {
      expect(transposed.match.code).toBe('DSDR0146');
      expect(transposed.correctionKind).toBe('single_typo');
    }
  });

  it('REFUSES to guess on ambiguous tied codes and surfaces exact close candidates instead', () => {
    // DAHD0069 is distance 1 from DAHD0061, DAHD0062, AND DAHD0063 -> MUST be ambiguous!
    const tied = decideIdentifierMatch('DAHD0069', SAMPLE_CATALOG);
    expect(tied.status).toBe('ambiguous');
    if (tied.status === 'ambiguous') {
      const codes = tied.candidates.map((c) => c.code);
      expect(codes).toContain('DAHD0061');
      expect(codes).toContain('DAHD0062');
      expect(codes).toContain('DAHD0063');
    }

    // Short 3-char codes (A12 vs A10/A11) must NEVER auto-correct!
    const shortTypo = decideIdentifierMatch('A12', SAMPLE_CATALOG);
    expect(shortTypo.status).not.toBe('corrected');
  });

  it('disambiguates a tied typo ONLY when accompanying description uniquely confirms one candidate', () => {
    const demand = analyzeRequestedDemand('Slimmest High Speed Hand Dryer SS304');
    const resolved = decideIdentifierMatch('DAHD0069', SAMPLE_CATALOG, {
      isDescriptionCompatible: (cand) =>
        verifyCandidateRelevance(demand, {
          entityId: cand.entityId,
          entityKind: cand.entityKind,
          code: cand.code,
          title: cand.title,
        }).accepted,
    });
    expect(resolved.status).toBe('corrected');
    if (resolved.status === 'corrected') {
      expect(resolved.match.code).toBe('DAHD0061');
      expect(resolved.correctionKind).toBe('description_disambiguated');
    }
  });

  it('returns not_found for completely unrelated codes rather than hallucinating a substitute', () => {
    const unknown = decideIdentifierMatch('ZZZZ9999', SAMPLE_CATALOG);
    expect(unknown.status).toBe('not_found');
    expect(weightedCodeDistance('DSDRO146', 'DSDR0146')).toBeLessThan(0.5);
  });
});

describe('relevance-verifier — typo-tolerant & compound-word precision gate', () => {
  it('accepts genuine catalog matches despite user spelling mistakes while rejecting wrong items', () => {
    const dryerDemand = analyzeRequestedDemand('stanless steel hand dyer');
    expect(dryerDemand.qualifiers.stainlessSteel).toBe(true);

    const goodDryer = verifyCandidateRelevance(dryerDemand, {
      entityId: 'e-61',
      entityKind: 'product_variant',
      code: 'DAHD0061',
      title: 'Slimmest High Speed Hand Dryer SS304',
      observations: [{ kind: 'price', amount: '11855', valueState: 'value' }],
    });
    expect(goodDryer.accepted).toBe(true);

    const wrongSpare = verifyCandidateRelevance(dryerDemand, {
      entityId: 'e-sp',
      entityKind: 'product_variant',
      code: 'DAHD-MTR',
      title: 'Spare Motor For Hand Dryer SS304',
      observations: [{ kind: 'price', amount: '2400', valueState: 'value' }],
    });
    expect(wrongSpare.accepted).toBe(false);

    const wrongCategory = verifyCandidateRelevance(dryerDemand, {
      entityId: 'e-ac',
      entityKind: 'product_variant',
      code: 'DAAC0010',
      title: 'Stainless Steel Air Curtain 3ft',
      observations: [{ kind: 'price', amount: '18000', valueState: 'value' }],
    });
    expect(wrongCategory.accepted).toBe(false);
  });

  it('handles spelling mistakes on soap dispensers, sensor faucets, and joined compounds', () => {
    const soapDemand = analyzeRequestedDemand('automatc soab dispensor 1000ml');
    expect(soapDemand.qualifiers.automaticOrSensor).toBe(true);

    const autoSoap = verifyCandidateRelevance(soapDemand, {
      entityId: 'e-as',
      entityKind: 'product_variant',
      code: 'DSDR0099',
      title: 'Automatic Soap Dispenser 1000ML',
      observations: [{ kind: 'price', amount: '3500', valueState: 'value' }],
    });
    expect(autoSoap.accepted).toBe(true);

    const manualSoap = verifyCandidateRelevance(soapDemand, {
      entityId: 'e-ms',
      entityKind: 'product_variant',
      code: 'DSDR0046',
      title: 'Manual ABS Soap Dispenser Black 1000ML',
      observations: [{ kind: 'price', amount: '2180', valueState: 'value' }],
    });
    expect(manualSoap.accepted).toBe(false);

    expect(normalizeCompoundWords('handdryer and soapdispenser and sensortap')).toBe(
      'hand dryer and soap dispenser and sensor tap',
    );
    const compoundDemand = analyzeRequestedDemand('handdryer');
    expect(
      verifyCandidateRelevance(compoundDemand, {
        entityId: 'e-62',
        entityKind: 'product_variant',
        code: 'DAHD0062',
        title: 'High Quality ABS With Slimmest High Speed Hand Dryer',
        observations: [{ kind: 'price', amount: '9440', valueState: 'value' }],
      }).accepted,
    ).toBe(true);

    const faucetDemand = analyzeRequestedDemand('sensr fauset rose gold');
    expect(faucetDemand.qualifiers.automaticOrSensor).toBe(true);
    expect(
      verifyCandidateRelevance(faucetDemand, {
        entityId: 'e-16rg',
        entityKind: 'product_variant',
        code: 'DAST0016-RG',
        title: 'Automatic Curve-Neck Sensor Tap Rose Gold',
        observations: [{ kind: 'price', amount: '14900', valueState: 'value' }],
      }).accepted,
    ).toBe(true);
  });

  it('strictly protects numbers and short tokens from false fuzzy matches', () => {
    expect(isTypoMatchWord('1000ml', '800ml')).toBe(false);
    expect(isTypoMatchWord('304', '202')).toBe(false);
    expect(isTypoMatchWord('tap', 'cap')).toBe(false);
    expect(isTypoMatchWord('bin', 'pin')).toBe(false);
    expect(isTypoMatchWord('dyer', 'dryer')).toBe(true);
    expect(isTypoMatchWord('soab', 'soap')).toBe(true);
    expect(isTypoMatchWord('dispensor', 'dispenser')).toBe(true);
    expect(isTypoMatchWord('stanless', 'stainless')).toBe(true);
  });
});
