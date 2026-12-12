/**
 * Devanagari → romanised Hindi ("Hinglish") for retrieval queries.
 *
 * Indian catalogues and buyers mix scripts: "खेत में दवाई छिड़कने वाला ड्रोन" and
 * "kheti ke liye dawai chhidakne wala drone" mean the same thing, but the
 * embedding model links them weakly across scripts. Search therefore also
 * embeds and matches a romanised form of a Devanagari query. This is a
 * deterministic, lossy phonetic mapping (not a translation): good enough for
 * similarity and trigram matching, never used to store or display data.
 */

const VOWELS: Record<string, string> = {
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ऋ': 'ri',
  'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o',
};

const MATRAS: Record<string, string> = {
  'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri',
  'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o',
};

const CONSONANTS: Record<string, string> = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n',
  'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
  'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
  'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'w', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
  'क़': 'q', 'ख़': 'kh', 'ग़': 'g', 'ज़': 'z', 'ड़': 'd', 'ढ़': 'dh', 'फ़': 'f', 'य़': 'y',
};

const NUKTA = '़';
const VIRAMA = '्';
const SIGNS: Record<string, string> = { 'ं': 'n', 'ँ': 'n', 'ः': 'h' };
const DIGITS = '०१२३४५६७८९';

export const hasDevanagari = (text: string) => /[ऀ-ॿ]/.test(text);

interface Syllable {
  consonant: string;
  vowel: string;
  /** The vowel is the consonant's inherent "a" (a candidate for schwa deletion). */
  inherent: boolean;
}

function wordToLatin(word: string): string {
  const chars = [...word.normalize('NFC')];
  const parts: Array<Syllable | string> = [];
  for (let i = 0; i < chars.length; i += 1) {
    let ch = chars[i];
    if (chars[i + 1] === NUKTA && CONSONANTS[ch + NUKTA]) {
      ch += NUKTA;
      i += 1;
    }
    const consonant = CONSONANTS[ch];
    if (consonant) {
      const next = chars[i + 1];
      if (next === VIRAMA) {
        parts.push({ consonant, vowel: '', inherent: false });
        i += 1;
      } else if (next && MATRAS[next]) {
        parts.push({ consonant, vowel: MATRAS[next], inherent: false });
        i += 1;
      } else {
        parts.push({ consonant, vowel: 'a', inherent: true });
      }
      continue;
    }
    if (VOWELS[ch]) parts.push({ consonant: '', vowel: VOWELS[ch], inherent: false });
    else if (MATRAS[ch]) parts.push({ consonant: '', vowel: MATRAS[ch], inherent: false });
    else if (SIGNS[ch]) parts.push(SIGNS[ch]);
    else if (DIGITS.includes(ch)) parts.push(String(DIGITS.indexOf(ch)));
    else if (ch !== VIRAMA && ch !== NUKTA) parts.push(ch);
  }

  // Schwa deletion, right to left: a word-final inherent "a" is silent ("dron",
  // not "drona"); a medial one is silent between two voiced syllables
  // ("milti", "chhidakne", "gahri").
  const syl = parts.filter((p): p is Syllable => typeof p !== 'string');
  for (let i = syl.length - 1; i >= 1; i -= 1) {
    const cur = syl[i];
    if (!cur.inherent || !cur.consonant) continue;
    const next = syl[i + 1];
    const prev = syl[i - 1];
    const isFinal = !next;
    if (isFinal || (next.vowel && prev.vowel)) cur.vowel = '';
  }
  if (syl.length === 1 && syl[0].inherent) syl[0].vowel = 'a';

  return parts
    .map((p) => (typeof p === 'string' ? p : p.consonant + p.vowel))
    .join('')
    // Hinglish spelling: long vowels are written short ("wala", "milti", "dur").
    .replace(/aa/g, 'a')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u');
}

export function devanagariToLatin(text: string): string {
  return text
    .split(/(\s+)/)
    .map((part) => (hasDevanagari(part) ? wordToLatin(part) : part))
    .join('');
}

/** The query as typed, plus its romanised form when it contains Devanagari. */
export function queryVariants(query: string): string[] {
  const trimmed = query.trim();
  if (!hasDevanagari(trimmed)) return [trimmed];
  const latin = devanagariToLatin(trimmed).trim();
  return latin && latin !== trimmed ? [trimmed, latin] : [trimmed];
}
