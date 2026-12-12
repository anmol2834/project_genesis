/** The six Knowledge Center categories (the client registry mirrors this list). */
export const KNOWLEDGE_CATEGORIES = [
  'company-info',
  'products-services',
  'policies-sla',
  'coupons-offers',
  'faqs-playbooks',
  'brand-collateral',
] as const;

export type KnowledgeCategorySlug = (typeof KNOWLEDGE_CATEGORIES)[number];

export const SOURCE_FORMATS = ['xlsx', 'xls', 'csv', 'pdf', 'docx', 'doc', 'md', 'txt'] as const;
export type SourceFormat = (typeof SOURCE_FORMATS)[number];

export const VISIBILITIES = ['public', 'buyer_facing', 'internal_only'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export const TABULAR_FORMATS: readonly SourceFormat[] = ['xlsx', 'xls', 'csv'];
export const DOCUMENT_FORMATS: readonly SourceFormat[] = ['pdf', 'docx', 'doc', 'md', 'txt'];

/** Accepted upload formats per category; Company Info is a form only. */
export const CATEGORY_FORMATS: Record<KnowledgeCategorySlug, readonly SourceFormat[]> = {
  'company-info': [],
  'products-services': ['xlsx', 'xls', 'csv'],
  'policies-sla': ['pdf', 'docx', 'doc', 'md', 'txt'],
  'coupons-offers': ['xlsx', 'xls', 'csv'],
  'faqs-playbooks': ['pdf', 'docx', 'doc', 'csv', 'xlsx', 'xls', 'md', 'txt'],
  'brand-collateral': ['pdf', 'docx', 'doc', 'md', 'txt'],
};

export const REQUIRED_CATEGORIES: readonly KnowledgeCategorySlug[] = ['company-info', 'products-services'];

export const CATEGORY_LABELS: Record<KnowledgeCategorySlug, string> = {
  'company-info': 'Company Info',
  'products-services': 'Products & Services',
  'policies-sla': 'Policies & SLAs',
  'coupons-offers': 'Coupons & Offers',
  'faqs-playbooks': 'FAQs & Sales Playbooks',
  'brand-collateral': 'Brand & Templates',
};

export function isCategory(value: string): value is KnowledgeCategorySlug {
  return (KNOWLEDGE_CATEGORIES as readonly string[]).includes(value);
}

export function formatFromFileName(fileName: string): SourceFormat | null {
  const match = /\.([A-Za-z0-9]+)$/.exec(fileName.trim());
  const ext = match?.[1]?.toLowerCase();
  return ext && (SOURCE_FORMATS as readonly string[]).includes(ext) ? (ext as SourceFormat) : null;
}

/** Projections: buyer-facing chunks may only come from public/buyer_facing content. */
export function projectionsFor(visibility: Visibility): Array<'buyer' | 'internal'> {
  return visibility === 'internal_only' ? ['internal'] : ['buyer', 'internal'];
}

/** Parser / projection versions: bump to force reparse or re-embedding. */
export const PARSER_VERSION = 'knowledge-parser-1';
export const PREPROCESSING_VERSION = 'knowledge-projection-1';
