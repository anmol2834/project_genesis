/**
 * Enterprise Schema-Bound Quotation Template System & 200-Template Curated Catalog
 * (100 Product-Based + 100 Service-Based) + Ultra-Fast Deterministic Renderer.
 *
 * Architecture guarantees:
 *  - ZERO AI auto-template selection: every workspace explicitly selects or designs
 *    its own isolated template schema.
 *  - Strict AI-safe semantic section contract: users can freely style, reorder,
 *    add, and remove sections like Canva (colors, fonts, sizes, backgrounds,
 *    logos, watermarks, spacing, labels) while core commercial slots (`line_items`,
 *    `totals`, `parties`) stay semantically bound to `QuoteDocument` so AI chat
 *    edits ("apply 10% discount", "add 18% GST", "update qty/buyer") ALWAYS work
 *    accurately with zero layout breakage.
 *  - Ultra-fast (<2ms) single-pass HTML generation without running 20-template scoring.
 */
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import type { QuoteDocument } from './quote-document.model.js';
import {
  esc,
  fmtDate as formatDate,
  fmtMoney as formatMoney,
  fmtQty as formatQty,
  isIssuedCommercialDocument,
} from './template-primitives.js';

function moneyDecimal(val: string | number | null | undefined): Decimal | null {
  if (val === null || val === undefined || val === '') return null;
  try {
    const d = new Decimal(val);
    return d.isFinite() ? d : null;
  } catch {
    return null;
  }
}

export type QuoteTemplateCategory = 'product' | 'service';

export type TemplateHeaderLayout =
  | 'split'
  | 'dark-hero'
  | 'gradient-banner'
  | 'centered-editorial'
  | 'left-rail-accent'
  | 'top-ribbon'
  | 'framed-card'
  | 'monogram-luxe'
  | 'minimal-hairline'
  | 'asymmetric-block';

export type TemplateTableStyle =
  | 'accent-header'
  | 'striped'
  | 'bordered-ledger'
  | 'minimal-hairline'
  | 'rounded-cards'
  | 'dark-header';

export type TemplatePageFrame =
  | 'none'
  | 'subtle'
  | 'border'
  | 'top-bar'
  | 'dual-bar'
  | 'corner-accent';

export type TemplateDensity = 'compact' | 'comfortable' | 'spacious';

export type TemplateStyleTag =
  | 'Minimal'
  | 'Executive'
  | 'Modern'
  | 'Luxury'
  | 'Bold'
  | 'Editorial'
  | 'Technical'
  | 'Dark Hero'
  | 'Compact'
  | 'Vibrant';

export type TemplateColorFamily =
  | 'slate'
  | 'indigo'
  | 'emerald'
  | 'teal'
  | 'amber'
  | 'rose'
  | 'violet'
  | 'navy'
  | 'charcoal'
  | 'crimson';

export type QuoteSectionType =
  | 'header'
  | 'meta_bar'
  | 'parties'
  | 'greeting'
  | 'project_scope'
  | 'line_items'
  | 'totals'
  | 'delivery_schedule'
  | 'warranty_sla'
  | 'notes_terms'
  | 'bank_details'
  | 'signature'
  | 'footer'
  | 'custom_text';

export interface TemplateSectionConfig {
  id: string;
  type: QuoteSectionType;
  visible: boolean;
  locked?: boolean;
  title?: string;
  customContent?: string;
  bgColor?: string | null;
  textColor?: string | null;
  accentColor?: string | null;
  fontSizePx?: number | null;
  paddingPx?: number | null;
  alignment?: 'left' | 'center' | 'right';
}

export interface WorkspaceQuoteTemplateSchema {
  id: string;
  name: string;
  category: QuoteTemplateCategory;
  presetId: string;
  styleTag: TemplateStyleTag;
  colorFamily: TemplateColorFamily;
  version: number;
  updatedAt?: string;
  theme: {
    primaryColor: string;
    accentColor: string;
    pageBg: string;
    surfaceBg: string;
    textColor: string;
    mutedColor: string;
    borderColor: string;
    headerTextColor: string;
    fontFamily: string;
    headingFontFamily: string;
    baseFontSizePx: number;
    borderRadiusPx: number;
    density: TemplateDensity;
    headerLayout: TemplateHeaderLayout;
    tableStyle: TemplateTableStyle;
    pageFrame: TemplatePageFrame;
  };
  logo: {
    enabled: boolean;
    alignment: 'left' | 'center' | 'right';
    sizePx: number;
    showCompanyName?: boolean;
  };
  watermark: {
    enabled: boolean;
    mode: 'company_name' | 'custom_text' | 'logo';
    text: string;
    opacity: number;
    angle: number;
    fontSizePx: number;
  };
  termsDefaults?: {
    paymentTerms?: string;
    deliveryTerms?: string;
    warrantyTerms?: string;
    notes?: string;
  };
  taxDefaults?: {
    mode: 'prompt_only' | 'fixed';
    label: string;
    ratePct: number | null;
    inclusive: boolean;
  };
  labels: {
    documentTitle: string;
    headerSubtitle?: string;
    dateLabel: string;
    refLabel: string;
    billToLabel: string;
    shipToLabel: string;
    itemsHeading: string;
    subtotalLabel: string;
    taxLabel: string;
    grandTotalLabel: string;
    termsHeading: string;
    signatureLabel: string;
    footerNote: string;
  };
  sections: TemplateSectionConfig[];
}

export interface CatalogTemplateSummary {
  id: string;
  name: string;
  category: QuoteTemplateCategory;
  styleTag: TemplateStyleTag;
  colorFamily: TemplateColorFamily;
  headerLayout: TemplateHeaderLayout;
  tableStyle: TemplateTableStyle;
  pageFrame: TemplatePageFrame;
  density: TemplateDensity;
  primaryColor: string;
  accentColor: string;
  pageBg: string;
  surfaceBg: string;
  headerTextColor: string;
  fontFamily: string;
  headingFontFamily: string;
  documentTitle: string;
  watermarkDefault: boolean;
  schema: WorkspaceQuoteTemplateSchema;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const safeColor = z
  .string()
  .trim()
  .regex(HEX_COLOR_RE, 'Must be a valid hex color');

export const templateSectionConfigSchema = z.object({
  id: z.string().trim().min(1).max(64),
  type: z.enum([
    'header',
    'meta_bar',
    'parties',
    'greeting',
    'project_scope',
    'line_items',
    'totals',
    'delivery_schedule',
    'warranty_sla',
    'notes_terms',
    'bank_details',
    'signature',
    'footer',
    'custom_text',
  ]),
  visible: z.boolean(),
  locked: z.boolean().optional(),
  title: z.string().trim().max(120).optional(),
  customContent: z.string().max(2000).optional(),
  bgColor: safeColor.nullable().optional(),
  textColor: safeColor.nullable().optional(),
  accentColor: safeColor.nullable().optional(),
  fontSizePx: z.number().min(8).max(24).nullable().optional(),
  paddingPx: z.number().min(0).max(40).nullable().optional(),
  alignment: z.enum(['left', 'center', 'right']).optional(),
});

export const workspaceQuoteTemplateInputSchema = z.object({
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(100),
  category: z.enum(['product', 'service']),
  presetId: z.string().trim().min(1).max(80),
  styleTag: z.enum([
    'Minimal',
    'Executive',
    'Modern',
    'Luxury',
    'Bold',
    'Editorial',
    'Technical',
    'Dark Hero',
    'Compact',
    'Vibrant',
  ]),
  colorFamily: z.enum([
    'slate',
    'indigo',
    'emerald',
    'teal',
    'amber',
    'rose',
    'violet',
    'navy',
    'charcoal',
    'crimson',
  ]),
  version: z.number().int().min(1).max(10_000).optional(),
  updatedAt: z.string().max(64).optional(),
  theme: z.object({
    primaryColor: safeColor,
    accentColor: safeColor,
    pageBg: safeColor,
    surfaceBg: safeColor,
    textColor: safeColor,
    mutedColor: safeColor,
    borderColor: safeColor,
    headerTextColor: safeColor,
    fontFamily: z.string().trim().min(1).max(140),
    headingFontFamily: z.string().trim().min(1).max(140),
    baseFontSizePx: z.number().min(9).max(15),
    borderRadiusPx: z.number().min(0).max(24),
    density: z.enum(['compact', 'comfortable', 'spacious']),
    headerLayout: z.enum([
      'split',
      'dark-hero',
      'gradient-banner',
      'centered-editorial',
      'left-rail-accent',
      'top-ribbon',
      'framed-card',
      'monogram-luxe',
      'minimal-hairline',
      'asymmetric-block',
    ]),
    tableStyle: z.enum([
      'accent-header',
      'striped',
      'bordered-ledger',
      'minimal-hairline',
      'rounded-cards',
      'dark-header',
    ]),
    pageFrame: z.enum(['none', 'subtle', 'border', 'top-bar', 'dual-bar', 'corner-accent']),
  }),
  logo: z.object({
    enabled: z.boolean(),
    alignment: z.enum(['left', 'center', 'right']),
    sizePx: z.number().min(24).max(110),
    showCompanyName: z.boolean().optional(),
  }),
  watermark: z.object({
    enabled: z.boolean(),
    mode: z.enum(['company_name', 'custom_text', 'logo']),
    text: z.string().max(100),
    opacity: z.number().min(0.02).max(0.22),
    angle: z.number().min(-60).max(60),
    fontSizePx: z.number().min(24).max(110),
  }),
  termsDefaults: z
    .object({
      paymentTerms: z.string().max(400).optional(),
      deliveryTerms: z.string().max(400).optional(),
      warrantyTerms: z.string().max(400).optional(),
      notes: z.string().max(1200).optional(),
    })
    .optional(),
  taxDefaults: z
    .object({
      mode: z.enum(['prompt_only', 'fixed']),
      label: z.string().max(60),
      ratePct: z.number().min(0).max(100).nullable(),
      inclusive: z.boolean(),
    })
    .optional(),
  labels: z.object({
    documentTitle: z.string().trim().min(1).max(80),
    headerSubtitle: z.string().max(160).optional(),
    dateLabel: z.string().trim().min(1).max(40),
    refLabel: z.string().trim().min(1).max(40),
    billToLabel: z.string().trim().min(1).max(40),
    shipToLabel: z.string().trim().min(1).max(40),
    itemsHeading: z.string().trim().min(1).max(80),
    subtotalLabel: z.string().trim().min(1).max(50),
    taxLabel: z.string().trim().min(1).max(50),
    grandTotalLabel: z.string().trim().min(1).max(50),
    termsHeading: z.string().trim().min(1).max(60),
    signatureLabel: z.string().trim().min(1).max(60),
    footerNote: z.string().max(300),
  }),
  sections: z.array(templateSectionConfigSchema).min(2).max(20),
});

export const FIXED_QUOTATION_SECTION_TYPES: ReadonlySet<QuoteSectionType> = new Set([
  'header',
  'meta_bar',
  'parties',
  'line_items',
  'totals',
  'notes_terms',
  'signature',
  'footer',
]);

export const OPTIONAL_USER_SECTION_TYPES: ReadonlySet<QuoteSectionType> = new Set([
  'greeting',
  'project_scope',
  'delivery_schedule',
  'warranty_sla',
  'bank_details',
  'custom_text',
]);

/**
 * Enforces strict commercial invariants on any customized workspace template:
 *  - Essential quotation sections (`header`, `meta_bar`, `parties`, `line_items`,
 *    `totals`, `notes_terms`, `signature`, `footer`) CANNOT be removed or hidden.
 *  - Users CAN customize Header Title/Subtitle, Terms & Conditions heading & default
 *    clauses, Tax Section defaults, Footer Note, AND add/edit/toggle/remove optional
 *    user-information sections (`greeting`, `project_scope`, `delivery_schedule`,
 *    `warranty_sla`, `bank_details`, `custom_text`).
 *  - `line_items`, `totals`, `meta_bar`, `parties`, and `signature` keep their
 *    canonical AI-bound structure so any chat prompt edit updates them cleanly.
 */
export function sanitizeWorkspaceQuoteTemplate(
  raw: WorkspaceQuoteTemplateSchema,
  basePreset?: WorkspaceQuoteTemplateSchema | null,
): WorkspaceQuoteTemplateSchema {
  const canonicalBase = basePreset ?? getCatalogPresetById(raw.presetId)?.schema ?? null;
  const baseByType = new Map<QuoteSectionType, TemplateSectionConfig>();
  if (canonicalBase) {
    for (const s of canonicalBase.sections) {
      if (!baseByType.has(s.type)) baseByType.set(s.type, s);
    }
  }

  const seenIds = new Set<string>();
  const seenFixedTypes = new Set<QuoteSectionType>();
  const sections: TemplateSectionConfig[] = [];
  let customCount = 0;

  for (const sec of raw.sections) {
    if (seenIds.has(sec.id)) continue;
    const isFixed = FIXED_QUOTATION_SECTION_TYPES.has(sec.type);
    if (isFixed) {
      if (seenFixedTypes.has(sec.type)) continue;
      seenFixedTypes.add(sec.type);
      seenIds.add(sec.id);
      const baseSec = baseByType.get(sec.type);
      // Header & Terms & Footer allow user-edited title/content; other fixed sections stay canonical
      const allowUserHeading = sec.type === 'notes_terms';
      const allowUserContent = sec.type === 'notes_terms' || sec.type === 'footer';
      sections.push({
        id: baseSec?.id ?? sec.id,
        type: sec.type,
        visible: true,
        locked: true,
        ...(allowUserHeading && sec.title?.trim()
          ? { title: sec.title.trim() }
          : baseSec?.title !== undefined
            ? { title: baseSec.title }
            : {}),
        ...(allowUserContent && sec.customContent !== undefined
          ? { customContent: sec.customContent }
          : baseSec?.customContent !== undefined
            ? { customContent: baseSec.customContent }
            : {}),
      });
      continue;
    }

    if (!OPTIONAL_USER_SECTION_TYPES.has(sec.type)) continue;
    if (sec.type === 'custom_text') {
      customCount += 1;
      if (customCount > 4) continue;
    }
    seenIds.add(sec.id);
    sections.push({
      ...sec,
      visible: Boolean(sec.visible),
      locked: false,
    });
  }

  // Ensure every essential fixed quotation section is present & visible
  const requiredOrder: Array<{ type: QuoteSectionType; fallbackId: string; fallbackTitle?: string }> = [
    { type: 'header', fallbackId: 'sec-header' },
    { type: 'meta_bar', fallbackId: 'sec-meta' },
    { type: 'parties', fallbackId: 'sec-parties' },
    { type: 'line_items', fallbackId: 'sec-line-items', fallbackTitle: canonicalBase?.labels.itemsHeading ?? raw.labels.itemsHeading },
    { type: 'totals', fallbackId: 'sec-totals' },
    { type: 'notes_terms', fallbackId: 'sec-terms', fallbackTitle: canonicalBase?.labels.termsHeading ?? raw.labels.termsHeading },
    { type: 'signature', fallbackId: 'sec-signature' },
    { type: 'footer', fallbackId: 'sec-footer' },
  ];

  for (const req of requiredOrder) {
    if (!seenFixedTypes.has(req.type)) {
      const baseSec = baseByType.get(req.type);
      const restored: TemplateSectionConfig = {
        id: baseSec?.id ?? req.fallbackId,
        type: req.type,
        visible: true,
        locked: true,
        ...(baseSec?.title !== undefined ? { title: baseSec.title } : req.fallbackTitle ? { title: req.fallbackTitle } : {}),
        ...(baseSec?.customContent !== undefined ? { customContent: baseSec.customContent } : {}),
      };
      if (req.type === 'header') {
        sections.unshift(restored);
      } else {
        sections.push(restored);
      }
      seenFixedTypes.add(req.type);
    }
  }

  const parsedAngle = Number(raw.watermark.angle);
  const parsedOpacity = Number(raw.watermark.opacity);
  const parsedWmSize = Number(raw.watermark.fontSizePx);
  const parsedLogoSize = Number(raw.logo.sizePx);
  const parsedBaseFont = Number(raw.theme.baseFontSizePx);
  const parsedRadius = Number(raw.theme.borderRadiusPx);

  return {
    ...raw,
    theme: {
      ...raw.theme,
      baseFontSizePx: Number.isFinite(parsedBaseFont) ? Math.max(9, Math.min(15, parsedBaseFont)) : 11,
      borderRadiusPx: Number.isFinite(parsedRadius) ? Math.max(0, Math.min(24, parsedRadius)) : 8,
    },
    // Keep canonical AI-bound labels while preserving user-editable Header, Terms, Tax & Footer labels
    labels: canonicalBase
      ? {
          ...canonicalBase.labels,
          documentTitle: raw.labels.documentTitle?.trim() || canonicalBase.labels.documentTitle,
          headerSubtitle:
            raw.labels.headerSubtitle !== undefined
              ? raw.labels.headerSubtitle.trim()
              : (canonicalBase.labels.headerSubtitle ?? ''),
          termsHeading: raw.labels.termsHeading?.trim() || canonicalBase.labels.termsHeading,
          taxLabel: raw.labels.taxLabel?.trim() || canonicalBase.labels.taxLabel,
          footerNote:
            raw.labels.footerNote !== undefined ? raw.labels.footerNote : canonicalBase.labels.footerNote,
        }
      : raw.labels,
    sections,
    watermark: {
      ...raw.watermark,
      mode: raw.watermark.mode === 'company_name' ? 'logo' : raw.watermark.mode,
      opacity: Number.isFinite(parsedOpacity) ? Math.max(0.02, Math.min(0.22, parsedOpacity)) : 0.06,
      angle: Number.isFinite(parsedAngle) ? Math.max(-60, Math.min(60, parsedAngle)) : -32,
      fontSizePx: Number.isFinite(parsedWmSize) ? Math.max(24, Math.min(110, parsedWmSize)) : 56,
    },
    logo: {
      ...raw.logo,
      sizePx: Number.isFinite(parsedLogoSize) ? Math.max(24, Math.min(110, parsedLogoSize)) : 44,
      showCompanyName: raw.logo.showCompanyName !== false,
    },
  };
}

/* =========================================================================
 * 200 CURATED TEMPLATES (100 PRODUCT-BASED + 100 SERVICE-BASED)
 * ========================================================================= */

interface PaletteSpec {
  family: TemplateColorFamily;
  label: string;
  primary: string;
  accent: string;
  surface: string;
  pageBg: string;
  text: string;
  muted: string;
  border: string;
  headerText: string;
}

const PALETTES: readonly PaletteSpec[] = [
  { family: 'slate', label: 'Obsidian Slate', primary: '#0f172a', accent: '#334155', surface: '#f8fafc', pageBg: '#ffffff', text: '#0f172a', muted: '#64748b', border: '#e2e8f0', headerText: '#ffffff' },
  { family: 'slate', label: 'Nordic Mist', primary: '#1e293b', accent: '#0284c7', surface: '#f1f5f9', pageBg: '#ffffff', text: '#0f172a', muted: '#475569', border: '#cbd5e1', headerText: '#ffffff' },
  { family: 'indigo', label: 'Royal Indigo', primary: '#312e81', accent: '#4f46e5', surface: '#eef2ff', pageBg: '#ffffff', text: '#1e1b4b', muted: '#6366f1', border: '#c7d2fe', headerText: '#ffffff' },
  { family: 'indigo', label: 'Cobalt Studio', primary: '#1d4ed8', accent: '#3b82f6', surface: '#eff6ff', pageBg: '#ffffff', text: '#0f172a', muted: '#475569', border: '#bfdbfe', headerText: '#ffffff' },
  { family: 'emerald', label: 'Emerald Grove', primary: '#064e3b', accent: '#059669', surface: '#ecfdf5', pageBg: '#ffffff', text: '#064e3b', muted: '#4b5563', border: '#a7f3d0', headerText: '#ffffff' },
  { family: 'emerald', label: 'Sage Executive', primary: '#14532d', accent: '#16a34a', surface: '#f0fdf4', pageBg: '#ffffff', text: '#111827', muted: '#4b5563', border: '#bbf7d0', headerText: '#ffffff' },
  { family: 'teal', label: 'Deep Teal', primary: '#134e4a', accent: '#0d9488', surface: '#f0fdfa', pageBg: '#ffffff', text: '#111827', muted: '#475569', border: '#99f6e4', headerText: '#ffffff' },
  { family: 'teal', label: 'Oceanic Cyan', primary: '#164e63', accent: '#0891b2', surface: '#ecfeff', pageBg: '#ffffff', text: '#0f172a', muted: '#475569', border: '#a5f3fc', headerText: '#ffffff' },
  { family: 'amber', label: 'Gilded Amber', primary: '#78350f', accent: '#d97706', surface: '#fffbeb', pageBg: '#ffffff', text: '#1c1917', muted: '#78716c', border: '#fde68a', headerText: '#ffffff' },
  { family: 'amber', label: 'Bronze Atelier', primary: '#451a03', accent: '#b45309', surface: '#fefce8', pageBg: '#fffdf7', text: '#1c1917', muted: '#57534e', border: '#e7e5e4', headerText: '#ffffff' },
  { family: 'rose', label: 'Velvet Rose', primary: '#881337', accent: '#e11d48', surface: '#fff1f2', pageBg: '#ffffff', text: '#1f2937', muted: '#6b7280', border: '#fecdd3', headerText: '#ffffff' },
  { family: 'rose', label: 'Blush Editorial', primary: '#9f1239', accent: '#f43f5e', surface: '#fdf2f8', pageBg: '#ffffff', text: '#111827', muted: '#6b7280', border: '#fbcfe8', headerText: '#ffffff' },
  { family: 'violet', label: 'Imperial Plum', primary: '#4c1d95', accent: '#7c3aed', surface: '#f5f3ff', pageBg: '#ffffff', text: '#1e1b4b', muted: '#6b7280', border: '#ddd6fe', headerText: '#ffffff' },
  { family: 'violet', label: 'Orchid Modern', primary: '#581c87', accent: '#9333ea', surface: '#faf5ff', pageBg: '#ffffff', text: '#1f2937', muted: '#6b7280', border: '#e9d5ff', headerText: '#ffffff' },
  { family: 'navy', label: 'Harbor Navy', primary: '#0c2340', accent: '#1d4ed8', surface: '#f0f5fa', pageBg: '#ffffff', text: '#0c2340', muted: '#475569', border: '#cbd5e1', headerText: '#ffffff' },
  { family: 'navy', label: 'Midnight Steel', primary: '#172554', accent: '#0284c7', surface: '#f8fafc', pageBg: '#ffffff', text: '#0f172a', muted: '#475569', border: '#dbeafe', headerText: '#ffffff' },
  { family: 'charcoal', label: 'Graphite Luxe', primary: '#18181b', accent: '#ca8a04', surface: '#fafafa', pageBg: '#ffffff', text: '#18181b', muted: '#52525b', border: '#e4e4e7', headerText: '#ffffff' },
  { family: 'charcoal', label: 'Carbon Mono', primary: '#27272a', accent: '#52525b', surface: '#f4f4f5', pageBg: '#ffffff', text: '#18181b', muted: '#71717a', border: '#d4d4d8', headerText: '#ffffff' },
  { family: 'crimson', label: 'Heritage Crimson', primary: '#7f1d1d', accent: '#dc2626', surface: '#fef2f2', pageBg: '#ffffff', text: '#1f2937', muted: '#6b7280', border: '#fecaca', headerText: '#ffffff' },
  { family: 'crimson', label: 'Terracotta Craft', primary: '#9a3412', accent: '#ea580c', surface: '#fff7ed', pageBg: '#ffffff', text: '#1c1917', muted: '#78716c', border: '#fed7aa', headerText: '#ffffff' },
];

interface ArchetypeSpec {
  styleTag: TemplateStyleTag;
  headerLayout: TemplateHeaderLayout;
  tableStyle: TemplateTableStyle;
  pageFrame: TemplatePageFrame;
  density: TemplateDensity;
  fontFamily: string;
  headingFontFamily: string;
  baseFontSizePx: number;
  borderRadiusPx: number;
  watermarkDefault: boolean;
  productNoun: string;
  serviceNoun: string;
  productTitle: string;
  serviceTitle: string;
}

const ARCHETYPES: readonly ArchetypeSpec[] = [
  {
    styleTag: 'Executive',
    headerLayout: 'split',
    tableStyle: 'accent-header',
    pageFrame: 'top-bar',
    density: 'comfortable',
    fontFamily: "'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif",
    headingFontFamily: "'Inter', 'Segoe UI', system-ui, sans-serif",
    baseFontSizePx: 11,
    borderRadiusPx: 8,
    watermarkDefault: false,
    productNoun: 'Executive Supply',
    serviceNoun: 'Executive Advisory',
    productTitle: 'COMMERCIAL QUOTATION',
    serviceTitle: 'SERVICE PROPOSAL',
  },
  {
    styleTag: 'Dark Hero',
    headerLayout: 'dark-hero',
    tableStyle: 'dark-header',
    pageFrame: 'none',
    density: 'comfortable',
    fontFamily: "'Plus Jakarta Sans', 'Segoe UI', system-ui, sans-serif",
    headingFontFamily: "'Plus Jakarta Sans', 'Segoe UI', system-ui, sans-serif",
    baseFontSizePx: 11,
    borderRadiusPx: 10,
    watermarkDefault: false,
    productNoun: 'Showcase Pro',
    serviceNoun: 'Studio Noir',
    productTitle: 'PRODUCT QUOTATION',
    serviceTitle: 'ENGAGEMENT PROPOSAL',
  },
  {
    styleTag: 'Minimal',
    headerLayout: 'minimal-hairline',
    tableStyle: 'minimal-hairline',
    pageFrame: 'none',
    density: 'spacious',
    fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
    headingFontFamily: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
    baseFontSizePx: 10.5,
    borderRadiusPx: 4,
    watermarkDefault: false,
    productNoun: 'Swiss Minimal',
    serviceNoun: 'Clarity Brief',
    productTitle: 'QUOTATION',
    serviceTitle: 'PROPOSAL & ESTIMATE',
  },
  {
    styleTag: 'Luxury',
    headerLayout: 'monogram-luxe',
    tableStyle: 'minimal-hairline',
    pageFrame: 'border',
    density: 'spacious',
    fontFamily: "'Georgia', 'Times New Roman', serif",
    headingFontFamily: "'Georgia', 'Palatino Linotype', serif",
    baseFontSizePx: 11,
    borderRadiusPx: 2,
    watermarkDefault: true,
    productNoun: 'Atelier Edition',
    serviceNoun: 'Bespoke Concierge',
    productTitle: 'BESPOKE QUOTATION',
    serviceTitle: 'BESPOKE PROPOSAL',
  },
  {
    styleTag: 'Modern',
    headerLayout: 'gradient-banner',
    tableStyle: 'rounded-cards',
    pageFrame: 'subtle',
    density: 'comfortable',
    fontFamily: "'DM Sans', 'Segoe UI', system-ui, sans-serif",
    headingFontFamily: "'DM Sans', 'Segoe UI', system-ui, sans-serif",
    baseFontSizePx: 11,
    borderRadiusPx: 14,
    watermarkDefault: false,
    productNoun: 'Horizon Grid',
    serviceNoun: 'Aurora Retainer',
    productTitle: 'SALES QUOTATION',
    serviceTitle: 'PROJECT PROPOSAL',
  },
  {
    styleTag: 'Bold',
    headerLayout: 'asymmetric-block',
    tableStyle: 'accent-header',
    pageFrame: 'corner-accent',
    density: 'comfortable',
    fontFamily: "'Outfit', 'Segoe UI', system-ui, sans-serif",
    headingFontFamily: "'Outfit', 'Segoe UI', system-ui, sans-serif",
    baseFontSizePx: 11,
    borderRadiusPx: 8,
    watermarkDefault: false,
    productNoun: 'Vanguard Trade',
    serviceNoun: 'Catalyst Agency',
    productTitle: 'OFFICIAL QUOTE',
    serviceTitle: 'SCOPE & ESTIMATE',
  },
  {
    styleTag: 'Editorial',
    headerLayout: 'centered-editorial',
    tableStyle: 'striped',
    pageFrame: 'dual-bar',
    density: 'spacious',
    fontFamily: "'Segoe UI', system-ui, sans-serif",
    headingFontFamily: "'Georgia', 'Cambria', serif",
    baseFontSizePx: 11,
    borderRadiusPx: 4,
    watermarkDefault: false,
    productNoun: 'Letterpress Formal',
    serviceNoun: 'Editorial Counsel',
    productTitle: 'FORMAL QUOTATION',
    serviceTitle: 'CONSULTING PROPOSAL',
  },
  {
    styleTag: 'Technical',
    headerLayout: 'left-rail-accent',
    tableStyle: 'bordered-ledger',
    pageFrame: 'subtle',
    density: 'compact',
    fontFamily: "'IBM Plex Sans', 'Segoe UI', system-ui, sans-serif",
    headingFontFamily: "'IBM Plex Sans', 'Segoe UI', system-ui, sans-serif",
    baseFontSizePx: 10,
    borderRadiusPx: 4,
    watermarkDefault: false,
    productNoun: 'Precision Ledger',
    serviceNoun: 'Engineering SOW',
    productTitle: 'TECHNICAL QUOTATION',
    serviceTitle: 'STATEMENT OF WORK',
  },
  {
    styleTag: 'Compact',
    headerLayout: 'top-ribbon',
    tableStyle: 'striped',
    pageFrame: 'top-bar',
    density: 'compact',
    fontFamily: "'Inter', 'Segoe UI', system-ui, sans-serif",
    headingFontFamily: "'Inter', 'Segoe UI', system-ui, sans-serif",
    baseFontSizePx: 10,
    borderRadiusPx: 6,
    watermarkDefault: false,
    productNoun: 'Wholesale Sheet',
    serviceNoun: 'Rate Card Compact',
    productTitle: 'WHOLESALE QUOTE',
    serviceTitle: 'SERVICE RATE CARD',
  },
  {
    styleTag: 'Vibrant',
    headerLayout: 'framed-card',
    tableStyle: 'rounded-cards',
    pageFrame: 'dual-bar',
    density: 'comfortable',
    fontFamily: "'Plus Jakarta Sans', 'Segoe UI', system-ui, sans-serif",
    headingFontFamily: "'Plus Jakarta Sans', 'Segoe UI', system-ui, sans-serif",
    baseFontSizePx: 11,
    borderRadiusPx: 12,
    watermarkDefault: true,
    productNoun: 'Prism Showcase',
    serviceNoun: 'Pulse Creative',
    productTitle: 'COMMERCIAL OFFER',
    serviceTitle: 'CREATIVE PROPOSAL',
  },
];

function buildDefaultSections(
  category: QuoteTemplateCategory,
  itemsHeading: string,
  termsHeading: string,
  archIndex: number,
): TemplateSectionConfig[] {
  if (category === 'product') {
    return [
      { id: 'sec-header', type: 'header', visible: true, locked: false },
      { id: 'sec-meta', type: 'meta_bar', visible: true, locked: false },
      { id: 'sec-parties', type: 'parties', visible: true, locked: false },
      { id: 'sec-greeting', type: 'greeting', visible: archIndex % 2 === 0, locked: false, customContent: 'Thank you for your inquiry. Please find our commercial quotation below.' },
      { id: 'sec-line-items', type: 'line_items', visible: true, locked: true, title: itemsHeading },
      { id: 'sec-totals', type: 'totals', visible: true, locked: true },
      { id: 'sec-delivery', type: 'delivery_schedule', visible: archIndex % 3 === 0, locked: false, title: 'Delivery & Dispatch', customContent: 'Standard dispatch timeline applies after order confirmation.' },
      { id: 'sec-warranty', type: 'warranty_sla', visible: archIndex % 4 === 0, locked: false, title: 'Product Warranty', customContent: 'Manufacturer warranty terms apply as per product specification.' },
      { id: 'sec-terms', type: 'notes_terms', visible: true, locked: false, title: termsHeading },
      { id: 'sec-bank', type: 'bank_details', visible: false, locked: false, title: 'Bank & Remittance Details', customContent: '' },
      { id: 'sec-signature', type: 'signature', visible: true, locked: false },
      { id: 'sec-footer', type: 'footer', visible: true, locked: false },
    ];
  }
  return [
    { id: 'sec-header', type: 'header', visible: true, locked: false },
    { id: 'sec-meta', type: 'meta_bar', visible: true, locked: false },
    { id: 'sec-parties', type: 'parties', visible: true, locked: false },
    { id: 'sec-greeting', type: 'greeting', visible: true, locked: false, customContent: 'We appreciate the opportunity to partner with you. Below is our proposed scope and investment summary.' },
    { id: 'sec-scope', type: 'project_scope', visible: true, locked: false, title: 'Scope of Services & Deliverables', customContent: 'Deliverables, milestones, and execution timelines are tailored to your business objectives.' },
    { id: 'sec-line-items', type: 'line_items', visible: true, locked: true, title: itemsHeading },
    { id: 'sec-totals', type: 'totals', visible: true, locked: true },
    { id: 'sec-sla', type: 'warranty_sla', visible: archIndex % 2 === 0, locked: false, title: 'Service Level & Support', customContent: 'Dedicated account coordination with agreed turnaround commitments.' },
    { id: 'sec-terms', type: 'notes_terms', visible: true, locked: false, title: termsHeading },
    { id: 'sec-bank', type: 'bank_details', visible: false, locked: false, title: 'Payment & Remittance Details', customContent: '' },
    { id: 'sec-signature', type: 'signature', visible: true, locked: false },
    { id: 'sec-footer', type: 'footer', visible: true, locked: false },
  ];
}

function buildCatalog200(): CatalogTemplateSummary[] {
  const catalog: CatalogTemplateSummary[] = [];

  // 100 Product-Based Templates: 10 Archetypes x 10 distinct Palettes (offset smoothly so every 20-item page shows rich visual variety!)
  for (let i = 0; i < 100; i += 1) {
    const num = String(i + 1).padStart(3, '0');
    const archIdx = i % ARCHETYPES.length;
    const palIdx = ((Math.floor(i / ARCHETYPES.length) * 2) + (archIdx % 2)) % PALETTES.length;
    const arch = ARCHETYPES[archIdx];
    const pal = PALETTES[palIdx];
    const id = `prod-${num}`;
    const name = `${pal.label.split(' ')[0]} ${arch.productNoun}`;
    const itemsHeading = arch.styleTag === 'Technical' ? 'TECHNICAL BILL OF QUANTITIES' : 'QUOTATION ITEMS & PRICING';
    const termsHeading = 'Terms & Conditions';
    const schema: WorkspaceQuoteTemplateSchema = {
      id,
      name,
      category: 'product',
      presetId: id,
      styleTag: arch.styleTag,
      colorFamily: pal.family,
      version: 1,
      theme: {
        primaryColor: pal.primary,
        accentColor: pal.accent,
        pageBg: pal.pageBg,
        surfaceBg: pal.surface,
        textColor: pal.text,
        mutedColor: pal.muted,
        borderColor: pal.border,
        headerTextColor: pal.headerText,
        fontFamily: arch.fontFamily,
        headingFontFamily: arch.headingFontFamily,
        baseFontSizePx: arch.baseFontSizePx,
        borderRadiusPx: arch.borderRadiusPx,
        density: arch.density,
        headerLayout: arch.headerLayout,
        tableStyle: arch.tableStyle,
        pageFrame: arch.pageFrame,
      },
      logo: {
        enabled: true,
        alignment: arch.headerLayout === 'centered-editorial' || arch.headerLayout === 'monogram-luxe' ? 'center' : 'left',
        sizePx: arch.density === 'compact' ? 38 : 46,
      },
      watermark: {
        enabled: arch.watermarkDefault,
        mode: 'logo',
        text: '',
        opacity: 0.06,
        angle: -32,
        fontSizePx: 54,
      },
      labels: {
        documentTitle: arch.productTitle,
        dateLabel: 'Date',
        refLabel: 'Quotation No.',
        billToLabel: 'BILL TO',
        shipToLabel: 'SHIP TO / DELIVERY',
        itemsHeading,
        subtotalLabel: 'Net Subtotal',
        taxLabel: 'Tax / GST',
        grandTotalLabel: 'Grand Total',
        termsHeading,
        signatureLabel: 'Authorized Signatory',
        footerNote: 'Prices are subject to commercial terms stated above.',
      },
      sections: buildDefaultSections('product', itemsHeading, termsHeading, archIdx),
    };

    catalog.push({
      id,
      name,
      category: 'product',
      styleTag: arch.styleTag,
      colorFamily: pal.family,
      headerLayout: arch.headerLayout,
      tableStyle: arch.tableStyle,
      pageFrame: arch.pageFrame,
      density: arch.density,
      primaryColor: pal.primary,
      accentColor: pal.accent,
      pageBg: pal.pageBg,
      surfaceBg: pal.surface,
      headerTextColor: pal.headerText,
      fontFamily: arch.fontFamily,
      headingFontFamily: arch.headingFontFamily,
      documentTitle: arch.productTitle,
      watermarkDefault: arch.watermarkDefault,
      schema,
    });
  }

  // 100 Service-Based Templates: 10 Archetypes x 10 distinct Palettes (shifted palette pairing for distinct service personality)
  for (let i = 0; i < 100; i += 1) {
    const num = String(i + 1).padStart(3, '0');
    const archIdx = i % ARCHETYPES.length;
    const palIdx = ((Math.floor(i / ARCHETYPES.length) * 2) + 1 + (archIdx % 2)) % PALETTES.length;
    const arch = ARCHETYPES[archIdx];
    const pal = PALETTES[palIdx];
    const id = `serv-${num}`;
    const name = `${pal.label.split(' ')[0]} ${arch.serviceNoun}`;
    const itemsHeading = arch.styleTag === 'Compact' ? 'SERVICE FEE SCHEDULE' : 'SCOPE & INVESTMENT BREAKDOWN';
    const termsHeading = 'Engagement Terms & Assumptions';
    const schema: WorkspaceQuoteTemplateSchema = {
      id,
      name,
      category: 'service',
      presetId: id,
      styleTag: arch.styleTag,
      colorFamily: pal.family,
      version: 1,
      theme: {
        primaryColor: pal.primary,
        accentColor: pal.accent,
        pageBg: pal.pageBg,
        surfaceBg: pal.surface,
        textColor: pal.text,
        mutedColor: pal.muted,
        borderColor: pal.border,
        headerTextColor: pal.headerText,
        fontFamily: arch.fontFamily,
        headingFontFamily: arch.headingFontFamily,
        baseFontSizePx: arch.baseFontSizePx,
        borderRadiusPx: arch.borderRadiusPx,
        density: arch.density,
        headerLayout: arch.headerLayout,
        tableStyle: arch.tableStyle,
        pageFrame: arch.pageFrame,
      },
      logo: {
        enabled: true,
        alignment: arch.headerLayout === 'centered-editorial' || arch.headerLayout === 'monogram-luxe' ? 'center' : 'left',
        sizePx: arch.density === 'compact' ? 38 : 46,
      },
      watermark: {
        enabled: arch.watermarkDefault,
        mode: 'logo',
        text: '',
        opacity: 0.06,
        angle: -32,
        fontSizePx: 54,
      },
      labels: {
        documentTitle: arch.serviceTitle,
        dateLabel: 'Date',
        refLabel: 'Proposal Ref.',
        billToLabel: 'PREPARED FOR',
        shipToLabel: 'SERVICE LOCATION',
        itemsHeading,
        subtotalLabel: 'Service Subtotal',
        taxLabel: 'Tax / GST',
        grandTotalLabel: 'Total Investment',
        termsHeading,
        signatureLabel: 'Client & Provider Acceptance',
        footerNote: 'Thank you for considering our services. Reach out for any scope refinements.',
      },
      sections: buildDefaultSections('service', itemsHeading, termsHeading, archIdx),
    };

    catalog.push({
      id,
      name,
      category: 'service',
      styleTag: arch.styleTag,
      colorFamily: pal.family,
      headerLayout: arch.headerLayout,
      tableStyle: arch.tableStyle,
      pageFrame: arch.pageFrame,
      density: arch.density,
      primaryColor: pal.primary,
      accentColor: pal.accent,
      pageBg: pal.pageBg,
      surfaceBg: pal.surface,
      headerTextColor: pal.headerText,
      fontFamily: arch.fontFamily,
      headingFontFamily: arch.headingFontFamily,
      documentTitle: arch.serviceTitle,
      watermarkDefault: arch.watermarkDefault,
      schema,
    });
  }

  return catalog;
}

export const CATALOG_200_TEMPLATES: readonly CatalogTemplateSummary[] = buildCatalog200();

const CATALOG_BY_ID = new Map<string, CatalogTemplateSummary>(
  CATALOG_200_TEMPLATES.map((t) => [t.id, t]),
);

export function getCatalogPresetById(presetId: string): CatalogTemplateSummary | null {
  return CATALOG_BY_ID.get(presetId) ?? null;
}

/* =========================================================================
 * ULTRA-FAST UNIFIED SCHEMA-BOUND HTML RENDERER (<2ms per quotation)
 * ========================================================================= */

function safeHex(val: string | null | undefined, fallback: string): string {
  return val && HEX_COLOR_RE.test(val.trim()) ? val.trim() : fallback;
}

function sectionInlineStyle(sec: TemplateSectionConfig): string {
  const styles: string[] = [];
  if (sec.bgColor && HEX_COLOR_RE.test(sec.bgColor)) styles.push(`background:${sec.bgColor}`);
  if (sec.textColor && HEX_COLOR_RE.test(sec.textColor)) styles.push(`color:${sec.textColor}`);
  if (sec.fontSizePx) styles.push(`font-size:${sec.fontSizePx}px`);
  if (sec.paddingPx != null) styles.push(`padding:${sec.paddingPx}px`);
  if (sec.alignment) styles.push(`text-align:${sec.alignment}`);
  return styles.length ? ` style="${styles.join(';')}"` : '';
}

function renderWatermarkLayer(doc: QuoteDocument, schema: WorkspaceQuoteTemplateSchema): string {
  if (!schema.watermark.enabled) return '';
  const opacity = Number.isFinite(schema.watermark.opacity)
    ? Math.max(0.02, Math.min(0.22, schema.watermark.opacity))
    : 0.06;
  const angle = Number.isFinite(schema.watermark.angle)
    ? Math.max(-60, Math.min(60, schema.watermark.angle))
    : 0;
  const size = Number.isFinite(schema.watermark.fontSizePx)
    ? Math.max(24, Math.min(110, schema.watermark.fontSizePx))
    : 56;
  if (schema.watermark.mode === 'logo') {
    if (!doc.sellerLogo?.dataUri) return '';
    const imgBox = Math.round(size * 4.5);
    return `<div class="wm-layer" style="opacity:${opacity};transform:translate(-50%,-50%) rotate(${angle}deg)"><img src="${esc(doc.sellerLogo.dataUri)}" alt="" style="width:${imgBox}px;height:${imgBox}px;object-fit:contain;display:block;mix-blend-mode:multiply;filter:grayscale(100%) contrast(1.1)" /></div>`;
  }
  const wmText = schema.watermark.text.trim();
  if (!wmText) return '';
  return `<div class="wm-layer wm-text" style="opacity:${opacity};font-size:${size}px;color:${safeHex(schema.theme.primaryColor, '#0f172a')};transform:translate(-50%,-50%) rotate(${angle}deg)">${esc(wmText)}</div>`;
}

function renderLogoMarkup(doc: QuoteDocument, schema: WorkspaceQuoteTemplateSchema, darkSurface: boolean): string {
  if (!schema.logo.enabled) return '';
  const sz = schema.logo.sizePx;
  const rad = Math.min(12, schema.theme.borderRadiusPx);
  if (doc.sellerLogo?.dataUri) {
    return `<div class="seller-logo-box" style="width:${sz}px;height:${sz}px;border-radius:${rad}px;overflow:hidden;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;background:${darkSurface ? 'rgba(255,255,255,0.12)' : '#ffffff'}"><img class="seller-logo" src="${esc(doc.sellerLogo.dataUri)}" alt="${esc(doc.seller?.legalName || '')}" style="width:100%;height:100%;object-fit:cover;display:block" /></div>`;
  }
  const initials = (doc.seller?.legalName || 'CO')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');
  const bg = darkSurface ? 'rgba(255,255,255,0.16)' : safeHex(schema.theme.primaryColor, '#0f172a');
  const fg = '#ffffff';
  return `<div class="logo-monogram" style="width:${sz}px;height:${sz}px;font-size:${Math.round(sz * 0.36)}px;background:${bg};color:${fg};border-radius:${rad}px">${esc(initials)}</div>`;
}

function renderCustomFieldsChips(
  doc: QuoteDocument,
  placement: 'header' | 'buyer' | 'summary' | 'footer',
): string {
  const fields = (doc.documentConfig?.customFields ?? []).filter(
    (f) => f.placement === placement && f.label.trim() && f.value.trim(),
  );
  if (!fields.length) return '';
  return `<div class="custom-fields-bar">${fields
    .map((f) => `<div class="cf-chip"><span class="meta-k">${esc(f.label)}</span><span class="meta-v">${esc(f.value)}</span></div>`)
    .join('')}</div>`;
}

function renderSellerContactLines(doc: QuoteDocument, darkSurface: boolean): string {
  const ov = doc.documentConfig?.sellerOverrides;
  const s = doc.seller;
  const address = ov?.address?.trim() || s?.address?.trim() || null;
  const email = ov?.email?.trim() || s?.email?.trim() || null;
  const phone = ov?.phone?.trim() || s?.phone?.trim() || null;
  const website = ov?.website?.trim() || s?.website?.trim() || null;
  const taxId = ov?.taxId?.trim() || s?.taxId?.trim() || null;
  const parts: string[] = [];
  if (address) parts.push(esc(address));
  if (s?.cityStateZip?.trim()) parts.push(esc(s.cityStateZip.trim()));
  const contactRow = [email, phone].filter(Boolean).map((v) => esc(v!)).join(' · ');
  if (contactRow) parts.push(contactRow);
  const webTax = [
    website ? esc(website) : null,
    taxId ? `${esc(s?.registrationLabel || 'GSTIN')}: ${esc(taxId)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  if (webTax) parts.push(webTax);
  if (!parts.length) return '';
  return `<div class="seller-meta ${darkSurface ? 'on-dark' : ''}">${parts.map((p) => `<div>${p}</div>`).join('')}</div>`;
}

function renderHeaderSection(
  doc: QuoteDocument,
  schema: WorkspaceQuoteTemplateSchema,
  sec: TemplateSectionConfig,
): string {
  if (doc.documentConfig?.hiddenSections?.sellerHeader) return '';
  const layout = schema.theme.headerLayout;
  const isDark = layout === 'dark-hero' || layout === 'gradient-banner';
  const primary = safeHex(sec.accentColor || schema.theme.primaryColor, '#0f172a');
  const accent = safeHex(schema.theme.accentColor, '#4f46e5');
  const sellerName = doc.documentConfig?.sellerOverrides?.legalName?.trim() || doc.seller?.legalName || 'Workspace';
  const showNameBesideLogo = schema.logo.showCompanyName !== false || !doc.sellerLogo?.dataUri;
  const logoHtml = renderLogoMarkup(doc, schema, isDark);
  const contactHtml = renderSellerContactLines(doc, isDark);
  const docTitle =
    doc.documentConfig?.documentTitle?.trim() ||
    doc.documentTitle?.trim() ||
    schema.labels.documentTitle;
  const subtitle = doc.projectTitle?.trim() || schema.labels.headerSubtitle?.trim() || '';
  const headerCustomHtml = renderCustomFieldsChips(doc, 'header');

  const extraBg = sec.bgColor
    ? `background:${safeHex(sec.bgColor, primary)};`
    : layout === 'dark-hero'
      ? `background:${primary};color:${safeHex(schema.theme.headerTextColor, '#ffffff')};`
      : layout === 'gradient-banner'
        ? `background:linear-gradient(135deg, ${primary} 0%, ${accent} 100%);color:${safeHex(schema.theme.headerTextColor, '#ffffff')};`
        : layout === 'framed-card'
          ? `background:${safeHex(schema.theme.surfaceBg, '#f8fafc')};border:1px solid ${safeHex(schema.theme.borderColor, '#e2e8f0')};border-radius:${schema.theme.borderRadiusPx}px;`
          : '';

  const textStyle = sec.textColor ? `color:${safeHex(sec.textColor, '#0f172a')};` : '';
  const padStyle = sec.paddingPx != null ? `padding:${sec.paddingPx}px;` : '';

  if (layout === 'centered-editorial' || layout === 'monogram-luxe' || schema.logo.alignment === 'center') {
    return `
    <header class="sec sec-header hdr-${layout} hdr-centered" style="${extraBg}${textStyle}${padStyle}">
      <div class="hdr-center-stack">
        ${logoHtml}
        ${showNameBesideLogo ? `<h1 class="seller-name">${esc(sellerName)}</h1>` : ''}
        ${contactHtml}
        <div class="doc-title-pill" style="color:${isDark ? '#fff' : primary};border-color:${isDark ? 'rgba(255,255,255,0.45)' : accent}">${esc(docTitle)}</div>
        ${subtitle ? `<div class="doc-subtitle ${isDark ? 'on-dark' : ''}">${esc(subtitle)}</div>` : ''}
        ${headerCustomHtml}
      </div>
    </header>`;
  }

  const alignClass = schema.logo.alignment === 'right' ? 'hdr-reverse' : '';
  const layoutInline =
    layout === 'left-rail-accent'
      ? `border-left:5px solid ${accent};padding-left:16px;`
      : layout === 'top-ribbon'
        ? `border-top:4px solid ${accent};padding-top:14px;`
        : layout === 'asymmetric-block'
          ? `border-left:6px solid ${primary};background:${safeHex(schema.theme.surfaceBg, '#f8fafc')};padding:16px 20px;border-radius:0 ${schema.theme.borderRadiusPx}px ${schema.theme.borderRadiusPx}px 0;`
          : layout === 'minimal-hairline'
            ? `border-bottom:1px solid ${safeHex(schema.theme.borderColor, '#e2e8f0')};padding-bottom:12px;`
            : '';
  return `
  <header class="sec sec-header hdr-${layout} ${alignClass}" style="${extraBg}${textStyle}${padStyle}${layoutInline}">
    <div class="hdr-brand">
      ${logoHtml}
      <div class="hdr-brand-text">
        ${showNameBesideLogo ? `<h1 class="seller-name">${esc(sellerName)}</h1>` : ''}
        ${showNameBesideLogo && doc.seller?.tradingName ? `<div class="seller-sub">${esc(doc.seller.tradingName)}</div>` : ''}
        ${contactHtml}
      </div>
    </div>
    <div class="hdr-title-box">
      <div class="doc-title" style="color:${isDark ? '#ffffff' : primary}">${esc(docTitle)}</div>
      ${subtitle ? `<div class="doc-subtitle ${isDark ? 'on-dark' : ''}">${esc(subtitle)}</div>` : ''}
      ${headerCustomHtml}
    </div>
  </header>`;
}

function renderMetaBarSection(
  doc: QuoteDocument,
  schema: WorkspaceQuoteTemplateSchema,
  sec: TemplateSectionConfig,
): string {
  const issued = isIssuedCommercialDocument(doc);
  const refValue =
    doc.documentConfig?.referenceCode?.trim() ||
    doc.referenceNumber?.trim() ||
    (issued ? doc.draftCode : 'PREVIEW');
  const dateStr = doc.documentConfig?.quoteDate?.trim() || formatDate(doc.createdAt, doc.locale);
  const validStr = doc.terms.validityDays ? `${doc.terms.validityDays} days` : null;
  return `
  <section class="sec sec-meta" data-section-id="${esc(sec.id)}"${sectionInlineStyle(sec)}>
    <div class="meta-item"><span class="meta-k">${esc(schema.labels.refLabel)}</span><span class="meta-v">${esc(refValue)}</span></div>
    <div class="meta-item"><span class="meta-k">${esc(schema.labels.dateLabel)}</span><span class="meta-v">${esc(dateStr)}</span></div>
    ${validStr ? `<div class="meta-item"><span class="meta-k">Valid For</span><span class="meta-v">${esc(validStr)}</span></div>` : ''}
    ${doc.totals.currency ? `<div class="meta-item"><span class="meta-k">Currency</span><span class="meta-v">${esc(doc.totals.currency)}</span></div>` : ''}
  </section>`;
}

function formatStructuredPartyAddressLines(p: {
  address?: string | null;
  city?: string | null;
  state?: string | null;
  stateCode?: string | null;
  postalCode?: string | null;
  cityStateZip?: string | null;
  country?: string | null;
}): string[] {
  const out: string[] = [];
  const addr = p.address?.trim() || '';
  if (addr) out.push(addr);
  const addrLow = addr.toLowerCase();
  const explicitParts: string[] = [];
  if (p.city?.trim() && !addrLow.includes(p.city.trim().toLowerCase())) {
    explicitParts.push(p.city.trim());
  }
  if (p.state?.trim()) {
    const stateDisplay = p.stateCode?.trim()
      ? `${p.state.trim()} (${p.stateCode.trim()})`
      : p.state.trim();
    if (!addrLow.includes(p.state.trim().toLowerCase())) {
      explicitParts.push(stateDisplay);
    } else if (p.stateCode?.trim() && !addrLow.includes(`(${p.stateCode.trim()})`) && !addrLow.includes(`state code`)) {
      explicitParts.push(`State Code: ${p.stateCode.trim()}`);
    }
  } else if (p.stateCode?.trim() && !addrLow.includes(p.stateCode.trim())) {
    explicitParts.push(`State Code: ${p.stateCode.trim()}`);
  }
  if (p.postalCode?.trim() && !addrLow.includes(p.postalCode.trim().toLowerCase())) {
    explicitParts.push(p.postalCode.trim());
  }
  if (p.country?.trim() && !addrLow.includes(p.country.trim().toLowerCase())) {
    explicitParts.push(p.country.trim());
  }
  if (explicitParts.length > 0) {
    out.push(explicitParts.join(', '));
  } else if (p.cityStateZip?.trim() && !addrLow.includes(p.cityStateZip.trim().toLowerCase())) {
    out.push(p.cityStateZip.trim());
  }
  return out;
}

function renderPartiesSection(
  doc: QuoteDocument,
  schema: WorkspaceQuoteTemplateSchema,
  sec: TemplateSectionConfig,
): string {
  if (doc.documentConfig?.hiddenSections?.buyerBlock) return '';
  const b = doc.buyer;
  const billAddrLines = formatStructuredPartyAddressLines(b);
  const billLines = [
    b.legalName?.trim() ? `<div class="party-name">${esc(b.legalName.trim())}</div>` : '',
    b.contactName?.trim() ? `<div>Attn: ${esc(b.contactName.trim())}</div>` : '',
    ...billAddrLines.map((ln) => `<div>${esc(ln)}</div>`),
    [b.phone?.trim(), b.email?.trim()].filter(Boolean).length
      ? `<div>${[b.phone?.trim(), b.email?.trim()].filter(Boolean).map((v) => esc(v!)).join(' · ')}</div>`
      : '',
    b.taxId?.trim() ? `<div>GSTIN / Tax ID: ${esc(b.taxId.trim())}</div>` : '',
  ]
    .filter(Boolean)
    .join('');

  const st = doc.documentConfig?.hiddenSections?.shipTo ? null : doc.shipTo;
  const shipAddrLines = st ? formatStructuredPartyAddressLines(st) : [];
  const shipLines = st
    ? [
        st.legalName?.trim() ? `<div class="party-name">${esc(st.legalName.trim())}</div>` : '',
        st.contactName?.trim() ? `<div>Attn: ${esc(st.contactName.trim())}</div>` : '',
        ...shipAddrLines.map((ln) => `<div>${esc(ln)}</div>`),
        st.phone?.trim() ? `<div>${esc(st.phone.trim())}</div>` : '',
        st.taxId?.trim() ? `<div>GSTIN / Tax ID: ${esc(st.taxId.trim())}</div>` : '',
      ]
        .filter(Boolean)
        .join('')
    : '';
  const buyerCustom = renderCustomFieldsChips(doc, 'buyer');

  if (!billLines && !shipLines && !buyerCustom) return '';
  return `
  <section class="sec sec-parties ${shipLines ? 'two-col' : 'one-col'}" data-section-id="${esc(sec.id)}"${sectionInlineStyle(sec)}>
    ${billLines ? `<div class="party-card"><div class="party-label">${esc(schema.labels.billToLabel)}</div>${billLines}${buyerCustom}</div>` : ''}
    ${shipLines ? `<div class="party-card"><div class="party-label">${esc(schema.labels.shipToLabel)}</div>${shipLines}</div>` : ''}
  </section>`;
}

function renderLineItemsSection(
  doc: QuoteDocument,
  schema: WorkspaceQuoteTemplateSchema,
  sec: TemplateSectionConfig,
): string {
  const cur = doc.totals.currency || 'INR';
  // Discount column appears STRICTLY ONLY when user requested a discount in prompt/RFQ!
  const showDiscount =
    !doc.documentConfig?.hiddenSections?.discountColumn &&
    doc.includedLines.some((l) => Number(l.discountPct || 0) > 0 || Number(l.discountAmount || 0) > 0);
  const showHsn = doc.includedLines.some((l) => Boolean(l.hsnSacCode?.trim()));
  const hideSku = Boolean(doc.documentConfig?.hiddenSections?.skuCodes);
  const isService = schema.category === 'service';
  const heading = sec.title?.trim() || schema.labels.itemsHeading;

  const rows = doc.includedLines
    .map((line, i) => {
      const displayOrd = i + 1;
      const qtyText = formatQty(line.quotedQuantity, line.unit);
      const unitRate = line.unitPrice ? formatMoney(line.unitPrice, line.currency || cur, doc.locale) : '—';
      const amtText = line.lineSubtotal ? formatMoney(line.lineSubtotal, line.currency || cur, doc.locale) : '—';
      const discVal = Number(line.discountPct || 0);
      const fixedDiscVal = Number(line.discountAmount || 0);
      const discLabel =
        discVal > 0 && fixedDiscVal > 0
          ? `${discVal.toFixed(discVal % 1 === 0 ? 0 : 2)}% + ${formatMoney(String(fixedDiscVal), line.currency || cur, doc.locale)}`
          : discVal > 0
            ? `${discVal.toFixed(discVal % 1 === 0 ? 0 : 2)}%`
            : fixedDiscVal > 0
              ? formatMoney(String(fixedDiscVal), line.currency || cur, doc.locale)
              : '—';
      const discCell = showDiscount ? `<td class="num">${esc(discLabel)}</td>` : '';
      const hsnCell = showHsn ? `<td class="num">${esc(line.hsnSacCode?.trim() || '—')}</td>` : '';
      const showCodeSub = !hideSku && Boolean(line.itemCode && line.itemCode.trim() && line.itemCode.trim() !== 'QUOTE-ONLY');
      const descSub = line.description?.trim() && line.description.trim().toLowerCase() !== (line.itemTitle || '').trim().toLowerCase()
        ? `<div class="item-code" style="font-family:inherit">${esc(line.description.trim())}</div>`
        : '';
      return `
      <tr>
        <td class="ord">${displayOrd}</td>
        <td class="desc-cell">
          <div class="item-title">${esc(line.itemTitle || line.requirementText)}</div>
          ${showCodeSub ? `<div class="item-code">${esc(line.itemCode!)}</div>` : ''}
          ${descSub}
        </td>
        ${hsnCell}
        <td class="num">${esc(qtyText)}</td>
        <td class="num">${esc(unitRate)}</td>
        ${discCell}
        <td class="num amt">${esc(amtText)}</td>
      </tr>`;
    })
    .join('');

  return `
  <section class="sec sec-items" data-section-id="${esc(sec.id)}"${sectionInlineStyle(sec)}>
    ${heading ? `<div class="sec-heading">${esc(heading)}</div>` : ''}
    <table class="items-table tbl-${schema.theme.tableStyle}">
      <thead>
        <tr>
          <th class="ord">#</th>
          <th>${isService ? 'SERVICE / DELIVERABLE' : 'ITEM & SPECIFICATION'}</th>
          ${showHsn ? '<th class="num">HSN/SAC</th>' : ''}
          <th class="num">${isService ? 'QTY / EFFORT' : 'QTY'}</th>
          <th class="num">${isService ? 'RATE' : 'UNIT PRICE'}</th>
          ${showDiscount ? '<th class="num">DISC.</th>' : ''}
          <th class="num">AMOUNT</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </section>`;
}

function renderTotalsSection(
  doc: QuoteDocument,
  schema: WorkspaceQuoteTemplateSchema,
  sec: TemplateSectionConfig,
): string {
  const t = doc.totals;
  const cur = t.currency || 'INR';
  const gross = moneyDecimal(t.grossSubtotal);
  const disc = moneyDecimal(t.discountTotal);
  const orderDisc = moneyDecimal(t.orderDiscountAmount);
  const netSub = moneyDecimal(t.subtotal);
  const freight = moneyDecimal(t.freightAmount);
  const tax = moneyDecimal(t.taxAmount);
  const grand = moneyDecimal(t.grandTotal) ?? netSub;

  const pctSet = new Set(
    doc.includedLines
      .map((l) => Number(l.discountPct || 0))
      .filter((v) => Number.isFinite(v) && v > 0),
  );
  const discPctSuffix =
    pctSet.size === 1
      ? ` (${[...pctSet][0]}%)`
      : t.orderDiscountPct && Number(t.orderDiscountPct) > 0
        ? ` (${t.orderDiscountPct}%)`
        : '';

  const rows: string[] = [];
  if (gross && ((disc && disc.gt(0)) || (orderDisc && orderDisc.gt(0)))) {
    rows.push(`<div class="tot-row"><span>Gross Amount</span><span>${esc(formatMoney(gross.toFixed(2), cur, doc.locale))}</span></div>`);
  }
  if (disc && disc.gt(0)) {
    rows.push(`<div class="tot-row tot-disc"><span>Total Discount${esc(discPctSuffix)}</span><span>-${esc(formatMoney(disc.toFixed(2), cur, doc.locale))}</span></div>`);
  }
  if (orderDisc && orderDisc.gt(0)) {
    rows.push(`<div class="tot-row tot-disc"><span>Order Discount${t.orderDiscountPct ? ` (${esc(t.orderDiscountPct)}%)` : ''}</span><span>-${esc(formatMoney(orderDisc.toFixed(2), cur, doc.locale))}</span></div>`);
  }
  if (netSub) {
    rows.push(`<div class="tot-row"><span>${esc(schema.labels.subtotalLabel)}</span><span>${esc(formatMoney(netSub.toFixed(2), cur, doc.locale))}</span></div>`);
  }
  if (freight && freight.gt(0)) {
    rows.push(`<div class="tot-row"><span>${esc(t.freightLabel || 'Shipping & Freight')}</span><span>${esc(formatMoney(freight.toFixed(2), cur, doc.locale))}</span></div>`);
  }
  for (const ch of t.additionalCharges ?? []) {
    const chAmt = moneyDecimal(ch.amount);
    if (chAmt && chAmt.gt(0)) {
      const taxTag =
        ch.taxable && ch.taxRatePct
          ? t.taxInclusive
            ? ` (incl. ${ch.taxRatePct}% tax)`
            : ` (+${ch.taxRatePct}% tax)`
          : '';
      rows.push(`<div class="tot-row"><span>${esc(ch.label)}${esc(taxTag)}</span><span>${esc(formatMoney(chAmt.toFixed(2), cur, doc.locale))}</span></div>`);
    }
  }
  if (t.taxConfirmed && tax && tax.gt(0)) {
    if (t.taxBreakdown && t.taxBreakdown.length > 0) {
      for (const comp of t.taxBreakdown) {
        const compAmt = moneyDecimal(comp.amount);
        if (compAmt && compAmt.gt(0)) {
          rows.push(`<div class="tot-row"><span>${esc(comp.label)}</span><span>${esc(formatMoney(compAmt.toFixed(2), cur, doc.locale))}</span></div>`);
        }
      }
    } else {
      const rawTaxLabel = t.taxLabel || schema.labels.taxLabel;
      const taxDisplayLabel =
        t.taxInclusive && !/\bincl/i.test(rawTaxLabel) ? `${rawTaxLabel} (incl.)` : rawTaxLabel;
      rows.push(`<div class="tot-row"><span>${esc(taxDisplayLabel)}</span><span>${esc(formatMoney(tax.toFixed(2), cur, doc.locale))}</span></div>`);
    }
  }
  if (grand) {
    rows.push(
      `<div class="tot-row tot-grand"><span>${esc(schema.labels.grandTotalLabel)}${t.taxConfirmed ? '' : ' (excl. tax)'}</span><span>${esc(formatMoney(grand.toFixed(2), cur, doc.locale))}</span></div>`,
    );
  }

  const summaryCustom = renderCustomFieldsChips(doc, 'summary');
  return `
  <section class="sec sec-totals" data-section-id="${esc(sec.id)}"${sectionInlineStyle(sec)}>
    ${summaryCustom}
    <div class="totals-card">${rows.join('')}</div>
  </section>`;
}

function renderNotesTermsSection(
  doc: QuoteDocument,
  schema: WorkspaceQuoteTemplateSchema,
  sec: TemplateSectionConfig,
): string {
  if (doc.documentConfig?.hiddenSections?.terms) return '';
  const td = schema.termsDefaults;
  const paymentTerms = doc.terms.paymentTerms?.trim() || td?.paymentTerms?.trim() || '';
  const deliveryTerms = doc.terms.deliveryTerms?.trim() || td?.deliveryTerms?.trim() || '';
  const warrantyTerms = doc.terms.warrantyTerms?.trim() || td?.warrantyTerms?.trim() || '';
  const notes = doc.terms.notes?.trim() || td?.notes?.trim() || '';

  const items: string[] = [];
  if (paymentTerms) items.push(`<li><strong>Payment Terms:</strong> ${esc(paymentTerms)}</li>`);
  if (deliveryTerms) items.push(`<li><strong>Delivery Terms:</strong> ${esc(deliveryTerms)}</li>`);
  if (warrantyTerms) items.push(`<li><strong>Warranty:</strong> ${esc(warrantyTerms)}</li>`);
  if (notes) items.push(`<li>${esc(notes)}</li>`);
  if (sec.customContent?.trim() && sec.customContent.trim() !== notes) {
    items.push(`<li>${esc(sec.customContent.trim())}</li>`);
  }
  if (!items.length) return '';
  return `
  <section class="sec sec-terms" data-section-id="${esc(sec.id)}"${sectionInlineStyle(sec)}>
    <div class="sec-heading">${esc(sec.title?.trim() || schema.labels.termsHeading)}</div>
    <ul class="terms-list">${items.join('')}</ul>
  </section>`;
}

function renderTextBlockSection(sec: TemplateSectionConfig): string {
  const content = sec.customContent?.trim();
  const title = sec.title?.trim();
  if (!content && !title) return '';
  return `
  <section class="sec sec-text-block" data-section-id="${esc(sec.id)}"${sectionInlineStyle(sec)}>
    ${title ? `<div class="sec-heading">${esc(title)}</div>` : ''}
    ${content ? `<p class="body-copy">${esc(content).replace(/\n/g, '<br/>')}</p>` : ''}
  </section>`;
}

function renderSignatureSection(
  doc: QuoteDocument,
  schema: WorkspaceQuoteTemplateSchema,
  sec: TemplateSectionConfig,
): string {
  if (doc.documentConfig?.hiddenSections?.signatory) return '';
  const sellerName = doc.documentConfig?.sellerOverrides?.legalName?.trim() || doc.seller?.legalName || 'Authorized Signatory';
  const buyerName = doc.buyer.legalName?.trim();
  const sigPerson = doc.signatory?.name?.trim();
  const sigRole = doc.signatory?.title?.trim();
  const sigImgHtml = doc.sellerSignature?.dataUri
    ? `<img src="${esc(doc.sellerSignature.dataUri)}" alt="Authorized Signature" style="max-height:46px;max-width:190px;object-fit:contain;display:block;margin-bottom:4px" />`
    : '';
  return `
  <section class="sec sec-signature" data-section-id="${esc(sec.id)}"${sectionInlineStyle(sec)}>
    <div class="sig-col">
      <div class="sig-line" style="display:flex;align-items:flex-end;height:${sigImgHtml ? '52px' : '34px'}">${sigImgHtml}</div>
      <div class="sig-label">${esc(sigPerson || sec.title?.trim() || schema.labels.signatureLabel)}</div>
      <div class="sig-sub">${esc(sigRole ? `${sigRole} · ${sellerName}` : `For ${sellerName}`)}</div>
    </div>
    ${
      buyerName
        ? `<div class="sig-col"><div class="sig-line" style="height:${sigImgHtml ? '52px' : '34px'}"></div><div class="sig-label">Client Acceptance</div><div class="sig-sub">${esc(buyerName)}</div></div>`
        : ''
    }
  </section>`;
}

function renderFooterSection(
  doc: QuoteDocument,
  schema: WorkspaceQuoteTemplateSchema,
  sec: TemplateSectionConfig,
): string {
  if (doc.documentConfig?.hiddenSections?.footer) return '';
  const note = sec.customContent?.trim() || schema.labels.footerNote?.trim();
  const footerCustom = renderCustomFieldsChips(doc, 'footer');
  if (!note && !footerCustom) return '';
  return `<footer class="sec sec-footer" data-section-id="${esc(sec.id)}"${sectionInlineStyle(sec)}>${footerCustom}${note ? `<div>${esc(note)}</div>` : ''}</footer>`;
}

/**
 * Renders any `QuoteDocument` into the workspace's chosen/customized `WorkspaceQuoteTemplateSchema`.
 * Fast (<2ms), deterministic, print-perfect A4 HTML, and 100% bound to commercial data slots.
 */
export function renderWorkspaceQuoteTemplateHtml(
  doc: QuoteDocument,
  rawSchema: WorkspaceQuoteTemplateSchema,
): { html: string; templateName: string; templateId: string } {
  const schema = sanitizeWorkspaceQuoteTemplate(rawSchema);
  const t = schema.theme;
  const primary = safeHex(t.primaryColor, '#0f172a');
  const accent = safeHex(t.accentColor, '#4f46e5');
  const pageBg = safeHex(t.pageBg, '#ffffff');
  const surfaceBg = safeHex(t.surfaceBg, '#f8fafc');
  const textColor = safeHex(t.textColor, '#0f172a');
  const mutedColor = safeHex(t.mutedColor, '#64748b');
  const borderColor = safeHex(t.borderColor, '#e2e8f0');

  const padY = t.density === 'compact' ? 22 : t.density === 'spacious' ? 36 : 28;
  const padX = t.density === 'compact' ? 26 : t.density === 'spacious' ? 40 : 32;
  const secGap = t.density === 'compact' ? 12 : t.density === 'spacious' ? 22 : 16;
  const cellPad = t.density === 'compact' ? '6px 8px' : t.density === 'spacious' ? '11px 12px' : '8px 10px';

  const frameCss =
    t.pageFrame === 'border'
      ? `border: 1.5px solid ${primary};`
      : t.pageFrame === 'subtle'
        ? `border: 1px solid ${borderColor};`
        : t.pageFrame === 'top-bar'
          ? `border-top: 6px solid ${primary};`
          : t.pageFrame === 'dual-bar'
            ? `border-top: 5px solid ${primary}; border-bottom: 5px solid ${accent};`
            : t.pageFrame === 'corner-accent'
              ? `border-top: 4px solid ${accent}; border-left: 4px solid ${primary};`
              : '';

  const renderedSections = schema.sections
    .filter((s) => s.visible)
    .map((sec) => {
      switch (sec.type) {
        case 'header':
          return renderHeaderSection(doc, schema, sec);
        case 'meta_bar':
          return renderMetaBarSection(doc, schema, sec);
        case 'parties':
          return renderPartiesSection(doc, schema, sec);
        case 'greeting': {
          if (doc.documentConfig?.hiddenSections?.greeting) return '';
          const text = doc.documentConfig?.greetingText?.trim() || sec.customContent?.trim();
          const salutation = doc.buyer.legalName?.trim() ? `Dear ${doc.buyer.legalName.trim()},` : '';
          if (!text && !salutation) return '';
          return `<section class="sec sec-greeting" data-section-id="${esc(sec.id)}"${sectionInlineStyle(sec)}>${salutation ? `<div class="salutation">${esc(salutation)}</div>` : ''}${text ? `<p class="body-copy">${esc(text)}</p>` : ''}</section>`;
        }
        case 'line_items':
          return renderLineItemsSection(doc, schema, sec);
        case 'totals':
          return renderTotalsSection(doc, schema, sec);
        case 'notes_terms':
          return renderNotesTermsSection(doc, schema, sec);
        case 'signature':
          return renderSignatureSection(doc, schema, sec);
        case 'footer':
          return renderFooterSection(doc, schema, sec);
        case 'bank_details': {
          const bd = doc.bankDetails;
          const bankLines: string[] = [];
          if (bd?.bankName) bankLines.push(`<strong>Bank:</strong> ${esc(bd.bankName)}`);
          if (bd?.accountName) bankLines.push(`<strong>Account Name:</strong> ${esc(bd.accountName)}`);
          if (bd?.accountNumber) bankLines.push(`<strong>Account No:</strong> ${esc(bd.accountNumber)}`);
          if (bd?.ifscCode) bankLines.push(`<strong>IFSC:</strong> ${esc(bd.ifscCode)}`);
          if (bd?.branchName) bankLines.push(`<strong>Branch:</strong> ${esc(bd.branchName)}`);
          if (bd?.swiftCode) bankLines.push(`<strong>SWIFT:</strong> ${esc(bd.swiftCode)}`);
          if (bd?.upiId) bankLines.push(`<strong>UPI:</strong> ${esc(bd.upiId)}`);
          if (bd?.notes) bankLines.push(esc(bd.notes));
          if (bankLines.length > 0) {
            return `<section class="sec sec-text-block sec-bank" data-section-id="${esc(sec.id)}"${sectionInlineStyle(sec)}><div class="sec-heading">${esc(sec.title?.trim() || 'Bank & Payment Details')}</div><div class="body-copy">${bankLines.join(' &nbsp;·&nbsp; ')}</div></section>`;
          }
          return renderTextBlockSection(sec);
        }
        case 'project_scope':
        case 'delivery_schedule':
        case 'warranty_sla':
        case 'custom_text':
        default:
          return renderTextBlockSection(sec);
      }
    })
    .filter(Boolean)
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(schema.labels.documentTitle)} — ${esc(doc.buyer.legalName || doc.seller?.legalName || '')}</title>
<style>
  @page { size: A4 portrait; margin: 12mm; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0;
    background: ${pageBg};
    color: ${textColor};
    font-family: ${t.fontFamily};
    font-size: ${t.baseFontSizePx}px;
    line-height: 1.48;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .page-sheet {
    position: relative;
    width: 100%;
    max-width: 794px;
    min-height: 1040px;
    margin: 0 auto;
    padding: ${padY}px ${padX}px;
    background: ${pageBg};
    overflow: hidden;
    ${frameCss}
  }
  .wm-layer {
    position: absolute;
    top: 50%;
    left: 50%;
    pointer-events: none;
    z-index: 0;
    user-select: none;
    white-space: nowrap;
  }
  @media print {
    .wm-layer { position: fixed; }
  }
  .wm-text {
    font-family: ${t.headingFontFamily};
    font-weight: 800;
    letter-spacing: 0.14em;
    text-transform: uppercase;
  }
  .sheet-content { position: relative; z-index: 1; display: flex; flex-direction: column; gap: ${secGap}px; }
  .sec-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 18px;
    padding-bottom: 14px;
    border-bottom: 1.5px solid ${borderColor};
  }
  .sec-header.hdr-dark-hero, .sec-header.hdr-gradient-banner {
    padding: 20px 22px;
    border-bottom: none;
    border-radius: ${t.borderRadiusPx}px;
  }
  .sec-header.hdr-framed-card { padding: 18px 20px; }
  .sec-header.hdr-reverse { flex-direction: row-reverse; }
  .sec-header.hdr-centered-editorial, .sec-header.hdr-monogram-luxe, .sec-header.hdr-centered {
    justify-content: center;
    text-align: center;
    border-bottom: 2px double ${primary};
    padding-bottom: 16px;
  }
  .sec-header.hdr-centered.hdr-dark-hero, .sec-header.hdr-centered.hdr-gradient-banner {
    border-bottom: none;
  }
  .hdr-center-stack { display: flex; flex-direction: column; align-items: center; gap: 6px; }
  .hdr-brand { display: flex; align-items: flex-start; gap: 12px; }
  .logo-monogram {
    display: flex; align-items: center; justify-content: center;
    font-family: ${t.headingFontFamily}; font-weight: 800; flex-shrink: 0;
  }
  .seller-name {
    margin: 0;
    font-family: ${t.headingFontFamily};
    font-size: ${Math.round(t.baseFontSizePx * 1.65)}px;
    font-weight: 800;
    letter-spacing: -0.02em;
    line-height: 1.2;
  }
  .seller-sub { font-size: 0.92em; opacity: 0.8; margin-top: 2px; }
  .seller-meta { margin-top: 5px; font-size: 0.86em; color: ${mutedColor}; line-height: 1.4; }
  .seller-meta.on-dark { color: rgba(255,255,255,0.85); }
  .hdr-title-box { text-align: right; flex-shrink: 0; }
  .doc-title {
    font-family: ${t.headingFontFamily};
    font-size: ${Math.round(t.baseFontSizePx * 1.55)}px;
    font-weight: 800;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .doc-title-pill {
    margin-top: 6px;
    padding: 4px 14px;
    border: 1px solid ${accent};
    border-radius: 999px;
    font-family: ${t.headingFontFamily};
    font-size: 0.9em;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }
  .doc-subtitle { margin-top: 3px; font-size: 0.9em; color: ${mutedColor}; }
  .doc-subtitle.on-dark { color: rgba(255,255,255,0.82); }
  .sec-meta {
    display: flex; flex-wrap: wrap; gap: 10px 22px;
    padding: 9px 14px;
    background: ${surfaceBg};
    border: 1px solid ${borderColor};
    border-radius: ${t.borderRadiusPx}px;
  }
  .meta-item { display: flex; gap: 6px; align-items: baseline; }
  .meta-k { font-size: 0.82em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: ${mutedColor}; }
  .meta-v { font-weight: 600; color: ${textColor}; }
  .sec-parties { display: grid; gap: 14px; break-inside: avoid; page-break-inside: avoid; }
  .sec-parties.two-col { grid-template-columns: 1fr 1fr; }
  .sec-parties.one-col { grid-template-columns: 1fr; }
  .party-card {
    padding: 12px 14px;
    background: ${surfaceBg};
    border: 1px solid ${borderColor};
    border-radius: ${t.borderRadiusPx}px;
    font-size: 0.94em;
    line-height: 1.48;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .party-label {
    font-size: 0.78em; font-weight: 800; letter-spacing: 0.08em;
    text-transform: uppercase; color: ${accent}; margin-bottom: 5px;
  }
  .party-name { font-weight: 700; font-size: 1.06em; color: ${textColor}; margin-bottom: 2px; }
  .salutation { font-weight: 700; margin-bottom: 4px; }
  .body-copy { margin: 0; color: ${textColor}; opacity: 0.9; }
  .sec-heading {
    font-family: ${t.headingFontFamily};
    font-size: 0.86em;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: ${primary};
    margin-bottom: 7px;
  }
  .items-table { width: 100%; border-collapse: collapse; }
  .items-table thead { display: table-header-group; }
  .items-table tbody tr { break-inside: avoid; page-break-inside: avoid; }
  .items-table th {
    padding: ${cellPad};
    font-size: 0.8em;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    text-align: left;
  }
  .items-table td { padding: ${cellPad}; vertical-align: top; }
  .items-table .ord { width: 32px; text-align: center; color: ${mutedColor}; }
  .items-table .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .items-table .amt { font-weight: 700; color: ${textColor}; }
  .item-title { font-weight: 600; color: ${textColor}; }
  .item-code { font-size: 0.82em; color: ${mutedColor}; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; margin-top: 2px; }

  /* Table Style Variants */
  .tbl-accent-header thead th { background: ${primary}; color: #ffffff; }
  .tbl-accent-header thead th:first-child { border-top-left-radius: ${Math.min(8, t.borderRadiusPx)}px; }
  .tbl-accent-header thead th:last-child { border-top-right-radius: ${Math.min(8, t.borderRadiusPx)}px; }
  .tbl-accent-header tbody td { border-bottom: 1px solid ${borderColor}; }

  .tbl-dark-header thead th { background: #0f172a; color: #ffffff; }
  .tbl-dark-header tbody tr:nth-child(even) td { background: ${surfaceBg}; }
  .tbl-dark-header tbody td { border-bottom: 1px solid ${borderColor}; }

  .tbl-striped thead th { background: ${surfaceBg}; color: ${primary}; border-top: 2px solid ${primary}; border-bottom: 1.5px solid ${borderColor}; }
  .tbl-striped tbody tr:nth-child(even) td { background: ${surfaceBg}; }
  .tbl-striped tbody td { border-bottom: 1px solid ${borderColor}; }

  .tbl-bordered-ledger { border: 1px solid ${borderColor}; }
  .tbl-bordered-ledger thead th { background: ${surfaceBg}; color: ${primary}; border: 1px solid ${borderColor}; }
  .tbl-bordered-ledger tbody td { border: 1px solid ${borderColor}; }

  .tbl-minimal-hairline thead th { border-bottom: 2px solid ${primary}; color: ${mutedColor}; }
  .tbl-minimal-hairline tbody td { border-bottom: 1px solid ${borderColor}; }

  .tbl-rounded-cards thead th { background: ${surfaceBg}; color: ${primary}; border-bottom: 1.5px solid ${accent}; }
  .tbl-rounded-cards tbody td { border-bottom: 1px solid ${borderColor}; }
  .tbl-rounded-cards tbody tr:nth-child(odd) td { background: rgba(255,255,255,0.6); }

  .sec-totals { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; break-inside: avoid; page-break-inside: avoid; }
  .custom-fields-bar { display: flex; flex-wrap: wrap; gap: 6px 14px; margin-top: 6px; font-size: 0.86em; }
  .cf-chip { display: inline-flex; gap: 5px; align-items: baseline; }
  .totals-card {
    width: 320px;
    padding: 12px 15px;
    background: ${surfaceBg};
    border: 1px solid ${borderColor};
    border-radius: ${t.borderRadiusPx}px;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .tot-row {
    display: flex; justify-content: space-between; align-items: baseline;
    padding: 4px 0; font-size: 0.95em; font-variant-numeric: tabular-nums;
  }
  .tot-disc { color: #b45309; }
  .tot-grand {
    margin-top: 6px; padding-top: 8px;
    border-top: 2px solid ${primary};
    font-family: ${t.headingFontFamily};
    font-size: 1.15em; font-weight: 800; color: ${primary};
  }
  .sec-terms, .sec-text-block {
    padding: 11px 14px;
    background: ${surfaceBg};
    border-left: 3px solid ${accent};
    border-radius: 0 ${t.borderRadiusPx}px ${t.borderRadiusPx}px 0;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .terms-list { margin: 0; padding-left: 16px; }
  .terms-list li { margin-bottom: 3px; }
  .sec-signature { display: flex; justify-content: space-between; gap: 36px; margin-top: 14px; break-inside: avoid; page-break-inside: avoid; }
  .sig-col { width: 220px; }
  .sig-line { height: 34px; border-bottom: 1.5px solid ${borderColor}; margin-bottom: 6px; }
  .sig-label { font-weight: 700; font-size: 0.9em; color: ${textColor}; }
  .sig-sub { font-size: 0.82em; color: ${mutedColor}; }
  .sec-footer {
    margin-top: auto;
    padding-top: 10px;
    border-top: 1px solid ${borderColor};
    font-size: 0.82em;
    color: ${mutedColor};
    text-align: center;
  }
  @media screen {
    body { background: #eef2f6; padding: 18px; }
    .page-sheet { box-shadow: 0 8px 30px rgba(15, 23, 42, 0.08); border-radius: 6px; }
  }
</style>
</head>
<body>
  <div class="page-sheet">
    ${renderWatermarkLayer(doc, schema)}
    <div class="sheet-content">
      ${renderedSections}
    </div>
  </div>
</body>
</html>`;

  return {
    html,
    templateName: schema.name,
    templateId: schema.id,
  };
}
