// Hindi / Hinglish / English fixture for the real-model semantic check. Each
// query names the entity a buyer means; the catalogue is written in mixed
// languages the way Indian SMB price lists and FAQs actually are.
import type { ProjectionEntity } from '../../src/modules/knowledge/domain/projection.js';

const fact = (fieldKey: string, label: string, display: string) => ({
  fieldKey, label, display, visibility: 'buyer_facing' as const, qualifier: null, conditions: {}, evidenceId: `ev-${fieldKey}`,
});
const entity = (key: string, kind: string, title: string, summary: string, language: string, facts: ReturnType<typeof fact>[]): ProjectionEntity => ({
  id: `ent-${key}`, kind, key, title, summary, visibility: 'buyer_facing', audience: 'all', language,
  familyTitle: null, aliases: [], attributes: {}, facts, evidenceId: null,
});

export const CATALOG: ProjectionEntity[] = [
  entity('M-42', 'product_variant', 'SkyHawk M-42 mapping drone', 'Survey and mapping drone, continuous flight 320 minutes on one battery', 'en',
    [fact('attr.flight_time', 'Flight time', '320 min'), fact('details.specs', 'Specifications', 'RTK GPS, 4K camera')]),
  entity('K-11', 'product_variant', 'AgriFly K-11 spray drone', 'Kheti ke liye spray drone, 10 litre tank, fasal par dawai chhidakne ke liye', 'hi-Latn',
    [fact('details.specs', 'Specifications', '10 L tank, 6 nozzles')]),
  entity('SVC-AC', 'service_offering', 'AC deep cleaning', 'एसी की गहरी सफाई: इनडोर और आउटडोर यूनिट, फोम वॉश', 'hi',
    [fact('service.scope', 'Scope', 'Indoor + outdoor unit foam wash')]),
  entity('SVC-PL', 'service_offering', 'Plumbing leak repair', 'Nal aur pipe ka leakage theek karna, fitting badalna', 'hi-Latn',
    [fact('service.scope', 'Scope', 'Leak and fitting repair')]),
  entity('POL-RET', 'policy_clause', 'Return policy', 'Returns accepted within 7 days of delivery, except custom-built pumps', 'en',
    [fact('record.content', 'Clause', '7 day returns; custom-built excluded')]),
  entity('FAQ-WAR', 'faq', 'क्या वारंटी मिलती है?', 'हाँ, सभी पंपों पर 2 साल की वारंटी मिलती है', 'hi',
    [fact('faq.answer', 'Answer', '2 saal ki warranty')]),
  entity('FAQ-DEL', 'faq', 'Do you deliver to Nashik?', 'Yes, delivery to Nashik within 3 days', 'en',
    [fact('faq.answer', 'Answer', 'Yes within 3 days')]),
];

export const QUERIES: Array<{ query: string; expect: string; lang: string }> = [
  { query: '5 ghante non-stop udne wala drone chahiye mapping ke liye', expect: 'M-42', lang: 'hi-Latn' },
  { query: 'खेत में दवाई छिड़कने वाला ड्रोन', expect: 'K-11', lang: 'hi' },
  { query: 'AC ki safai karwani hai', expect: 'SVC-AC', lang: 'hi-Latn' },
  { query: 'pipe se paani tapak raha hai, plumber chahiye', expect: 'SVC-PL', lang: 'hi-Latn' },
  { query: 'can I return a product after a week?', expect: 'POL-RET', lang: 'en' },
  { query: 'warranty kitne saal ki hai', expect: 'FAQ-WAR', lang: 'hi-Latn' },
  { query: 'नासिक में डिलीवरी होती है क्या', expect: 'FAQ-DEL', lang: 'hi' },
];
