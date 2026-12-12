import { describe, expect, it } from 'vitest';
import { priceSubject } from '../services/knowledge-retrieval.service.js';
import { parseDate, parseDecimal, parseDuration, parseMoney, parseQuantity, preclassify } from './values.js';

describe('parseDuration', () => {
  it('reads "320 min" as exactly 320 minutes, not a minimum', () => {
    expect(parseDuration('320 min')).toMatchObject({ state: 'value', numeric: '320', qualifier: 'exact' });
  });
  it('keeps floors, upper bounds, typical values and ranges apart', () => {
    expect(parseDuration('min 300 minutes')).toMatchObject({ qualifier: 'min', numeric: '300' });
    expect(parseDuration('at least 5 hours')).toMatchObject({ qualifier: 'min', numeric: '300' });
    expect(parseDuration('up to 5 hours')).toMatchObject({ qualifier: 'up_to', numeric: '300' });
    expect(parseDuration('typ. 4h')).toMatchObject({ qualifier: 'typical', numeric: '240' });
    expect(parseDuration('4-6 h')).toMatchObject({ qualifier: 'range', rangeMin: '240', rangeMax: '360' });
    expect(parseDuration('5h 30m')).toMatchObject({ numeric: '330' });
  });
  it('understands Hinglish units and refuses a bare number without a unit', () => {
    expect(parseDuration('5 ghante')).toMatchObject({ state: 'value', numeric: '300' });
    expect(parseDuration('5')).toMatchObject({ state: 'invalid' });
    expect(parseDuration('5', 60)).toMatchObject({ state: 'value', numeric: '300' });
  });
});

describe('zero vs blank', () => {
  it('an explicit 0 is a zero; a blank or "NA" is not', () => {
    expect(parseMoney('0').state).toBe('zero');
    expect(parseMoney('').state).toBe('blank');
    expect(preclassify('NA')).toBe('unknown');
  });
});

describe('priceSubject', () => {
  it.each([
    ['M-42 ka price kya hai?', 'M-42'],
    ['XYZ ki rate', 'XYZ'],
    ['price of SkyHawk R-20', 'SkyHawk R-20'],
    ["what's the price of AC deep cleaning?", 'AC deep cleaning'],
    ['HB-0042 price', 'HB-0042'],
    ['HB-0042', 'HB-0042'],
  ])('%s → %s', (query, subject) => {
    expect(priceSubject(query)).toBe(subject);
  });
});

describe('queryVariants (Devanagari → Hinglish)', () => {
  it('adds a romanised form only for Devanagari queries', async () => {
    const { queryVariants } = await import('./transliterate.js');
    expect(queryVariants('AC ki safai')).toEqual(['AC ki safai']);
    expect(queryVariants('खेत में दवाई छिड़कने वाला ड्रोन')).toEqual(['खेत में दवाई छिड़कने वाला ड्रोन', 'khet men dawai chhidakne wala dron']);
    expect(queryVariants('5 घंटे उड़ने वाला')[1]).toBe('5 ghante udne wala');
  });
});

describe('parseMoney: Indian price lists', () => {
  it.each([
    ['Rs. 500', '500'],
    ['MRP Rs. 999', '999'],
    ['₹1,200/-', '1200'],
    ['Rs. 1,42,800.50', '142800.5'],
    ['₹1.5 lakh', '150000'],
    ['1.2 Cr', '12000000'],
    ['50k', '50000'],
    ['5L', '500000'],
    ['€1.234,50', '1234.5'],
    ['1.42.800', '142800'],
  ])('%s → %s', (raw, amount) => {
    expect(parseMoney(raw)).toMatchObject({ state: 'value', numeric: amount });
  });

  it('applies a magnitude written once to both ends of a range', () => {
    expect(parseMoney('2-5 lakh')).toMatchObject({ qualifier: 'range', rangeMin: '200000', rangeMax: '500000' });
    expect(parseMoney('₹2,000 se ₹5,000')).toMatchObject({ qualifier: 'range', rangeMin: '2000', rangeMax: '5000', currency: 'INR' });
  });

  it('keeps floors, ceilings and approximations as qualifiers', () => {
    expect(parseMoney('₹2,000 onwards')).toMatchObject({ numeric: '2000', qualifier: 'min' });
    expect(parseMoney('₹500+')).toMatchObject({ numeric: '500', qualifier: 'min' });
    expect(parseMoney('up to ₹800')).toMatchObject({ numeric: '800', qualifier: 'up_to' });
    expect(parseMoney('approx ₹900')).toMatchObject({ numeric: '900', qualifier: 'approx' });
  });

  it('keeps tax wording as a note and never folds the rate into the amount', () => {
    expect(parseMoney('Rs 1,200 excl. GST')).toMatchObject({ numeric: '1200', note: 'Tax excluded (stated in source)' });
    expect(parseMoney('₹500 + GST')).toMatchObject({ numeric: '500', note: 'Tax excluded (stated in source)' });
    expect(parseMoney('1200 (incl. 18% GST)')).toMatchObject({ numeric: '1200', note: 'Tax included (stated in source)' });
  });

  it('reports "call for price" as unknown and several numbers as invalid', () => {
    for (const raw of ['Call for price', 'Contact us', 'Negotiable', 'On call']) expect(parseMoney(raw).state).toBe('unknown');
    expect(parseMoney('2 x 500').state).toBe('invalid');
    expect(parseMoney('-500').state).toBe('invalid');
  });
});

describe('parseDecimal / parseQuantity', () => {
  it('reads the one number in a cell and ignores letters around it', () => {
    expect(parseDecimal('Qty. 40')).toBe('40');
    expect(parseQuantity('1,000 units available')).toMatchObject({ state: 'value', numeric: '1000' });
    expect(parseDecimal('1.5e3')).toBe('1500');
  });
  it('refuses a cell with two numbers instead of joining them', () => {
    expect(parseDecimal('2 x 500')).toBeNull();
    expect(parseQuantity('10 x 20 cm').state).toBe('invalid');
  });
});

describe('parseDate', () => {
  it('keeps the calendar day of written-out dates', () => {
    expect(parseDate('5 March 2026').text).toBe('2026-03-05');
    expect(parseDate('Mar 5, 2026').text).toBe('2026-03-05');
  });
  it('reads day/month first and an unambiguous month/day', () => {
    expect(parseDate('05/03/2026').text).toBe('2026-03-05');
    expect(parseDate('03/25/2026').text).toBe('2026-03-25');
    expect(parseDate('2026-03-05T10:00:00Z').text).toBe('2026-03-05');
  });
  it('rejects impossible dates', () => {
    expect(parseDate('2026-02-31').state).toBe('invalid');
    expect(parseDate('31/02/2026').state).toBe('invalid');
    expect(parseDate('12').state).toBe('invalid');
  });
});
