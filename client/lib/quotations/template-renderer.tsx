"use client";

import * as React from "react";
import type {
  TemplateSectionConfig,
  WorkspaceCompanyInfoFields,
  WorkspaceQuoteTemplateSchema,
} from "./template-api";

export interface LivePreviewSellerContext {
  companyInfo: WorkspaceCompanyInfoFields;
  logoDataUri: string | null;
  signatureDataUri?: string | null;
  fallbackCompanyName?: string;
}

const SAMPLE_PRODUCT_LINES = [
  {
    code: "SKU-PRO-401",
    title: "Commercial Stainless Steel Automatic Unit — Matte Finish",
    qty: "12 units",
    rate: "₹14,500.00",
    amount: "₹1,74,000.00",
  },
  {
    code: "SKU-MOD-215",
    title: "Heavy-Duty Wall Mount Assembly Kit (SS304 Grade)",
    qty: "25 sets",
    rate: "₹3,200.00",
    amount: "₹80,000.00",
  },
  {
    code: "SKU-ACC-088",
    title: "Precision Sensor Control Module with 2-Year Care Pack",
    qty: "10 units",
    rate: "₹5,400.00",
    amount: "₹54,000.00",
  },
] as const;

const SAMPLE_SERVICE_LINES = [
  {
    code: "SRV-ARCH-01",
    title: "Architecture Discovery, Audit & Technical Blueprint",
    qty: "1 engagement",
    rate: "₹85,000.00",
    amount: "₹85,000.00",
  },
  {
    code: "SRV-IMPL-02",
    title: "Core Implementation, API Integration & QA Verification",
    qty: "120 hours",
    rate: "₹2,400.00",
    amount: "₹2,88,000.00",
  },
  {
    code: "SRV-SLA-03",
    title: "Managed Production Support & 99.9% SLA Coverage",
    qty: "3 months",
    rate: "₹32,000.00",
    amount: "₹96,000.00",
  },
] as const;

function formatInrAmount(val: number): string {
  return `₹${val.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const PREVIEW_DATE = "27 Dec 2026";

function getInitials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? "")
      .join("") || "CO"
  );
}

const SECTION_BADGE_LABELS: Record<string, string> = {
  header: "Company Header",
  meta_bar: "Reference & Date Bar",
  parties: "Bill To / Ship To",
  greeting: "Opening Message",
  project_scope: "Project Scope",
  line_items: "Items & Pricing",
  totals: "Totals & Tax",
  delivery_schedule: "Delivery Schedule",
  warranty_sla: "Warranty & SLA",
  notes_terms: "Terms & Conditions",
  bank_details: "Bank Details",
  signature: "Authorized Signatory",
  footer: "Footer Note",
  custom_text: "Custom Section",
};

/**
 * Pure zero-API-cost client-side A4 Quotation Sheet renderer (794px canonical width).
 * Mirrors `renderWorkspaceQuoteTemplateHtml` on the backend 1:1 so:
 *  - Every card in the 200-template gallery shows a REAL preview populated from
 *    the one-time fetched workspace `companyInfo` & `logo` (ZERO preview API calls!).
 *  - Full-screen Demo & Canva Studio Canvas render at 60fps with 0ms latency and
 *    ZERO nested iframe double-scrollbars!
 */
export const LiveQuoteSheet = React.memo(function LiveQuoteSheet({
  schema,
  seller,
  compact = false,
  activeSectionId = null,
  onSelectSection,
}: {
  schema: WorkspaceQuoteTemplateSchema;
  seller: LivePreviewSellerContext;
  /** Slight optimization when rendered at thumbnail scale inside gallery cards */
  compact?: boolean;
  /** Highlights the section currently being edited in Template Studio */
  activeSectionId?: string | null;
  /** Allows clicking any section on the A4 artboard to focus it in the editor */
  onSelectSection?: (sectionId: string) => void;
}) {
  const t = schema.theme;
  const isService = schema.category === "service";
  const lines = isService ? SAMPLE_SERVICE_LINES : SAMPLE_PRODUCT_LINES;

  const sellerName =
    seller.companyInfo.legalName?.trim() ||
    seller.fallbackCompanyName?.trim() ||
    "Your Company Pvt. Ltd.";
  const sellerAddress = seller.companyInfo.address?.trim() || "";
  const sellerContact = [
    seller.companyInfo.email?.trim(),
    seller.companyInfo.phone?.trim(),
  ]
    .filter(Boolean)
    .join(" · ");
  const sellerWebTax = [
    seller.companyInfo.website?.trim(),
    seller.companyInfo.taxId?.trim() ? `GSTIN: ${seller.companyInfo.taxId.trim()}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const padY =
    t.density === "compact" ? 26 : t.density === "spacious" ? 42 : 34;
  const padX =
    t.density === "compact" ? 28 : t.density === "spacious" ? 44 : 36;
  const secGap =
    t.density === "compact" ? 12 : t.density === "spacious" ? 20 : 16;
  const cellPad =
    t.density === "compact"
      ? "6px 8px"
      : t.density === "spacious"
        ? "11px 12px"
        : "8px 10px";

  const frameStyle: React.CSSProperties =
    t.pageFrame === "border"
      ? { border: `1.5px solid ${t.borderColor}` }
      : t.pageFrame === "subtle"
        ? { border: `1px solid ${t.borderColor}` }
        : t.pageFrame === "top-bar"
          ? { borderTop: `7px solid ${t.primaryColor}` }
          : t.pageFrame === "dual-bar"
            ? {
                borderTop: `7px solid ${t.primaryColor}`,
                borderBottom: `7px solid ${t.accentColor}`,
              }
            : t.pageFrame === "corner-accent"
              ? {
                  border: `1.5px solid ${t.primaryColor}`,
                  boxShadow: `inset 0 0 0 4px ${t.pageBg}, inset 0 0 0 5px ${t.accentColor}`,
                }
              : {};

  const renderLogo = (darkSurface: boolean) => {
    if (!schema.logo.enabled) return null;
    const sz = schema.logo.sizePx;
    const rad = Math.min(12, t.borderRadiusPx);
    if (seller.logoDataUri) {
      return (
        <div
          style={{
            width: sz,
            height: sz,
            borderRadius: rad,
            overflow: "hidden",
            flexShrink: 0,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            background: darkSurface ? "rgba(255,255,255,0.12)" : "#ffffff",
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={seller.logoDataUri}
            alt={sellerName}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              display: "block",
            }}
          />
        </div>
      );
    }
    return (
      <div
        style={{
          width: sz,
          height: sz,
          fontSize: Math.round(sz * 0.36),
          background: darkSurface ? "rgba(255,255,255,0.18)" : t.primaryColor,
          color: "#ffffff",
          borderRadius: rad,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          fontWeight: 800,
          letterSpacing: "0.04em",
          flexShrink: 0,
        }}
      >
        {getInitials(sellerName)}
      </div>
    );
  };

  const sectionInline = (sec: TemplateSectionConfig): React.CSSProperties => ({
    ...(sec.bgColor ? { background: sec.bgColor } : {}),
    ...(sec.textColor ? { color: sec.textColor } : {}),
    ...(sec.fontSizePx ? { fontSize: `${sec.fontSizePx}px` } : {}),
    ...(sec.paddingPx != null ? { padding: `${sec.paddingPx}px` } : {}),
    ...(sec.alignment ? { textAlign: sec.alignment } : {}),
  });

  const renderSection = (sec: TemplateSectionConfig) => {
    if (!sec.visible) return null;
    const inline = sectionInline(sec);

    switch (sec.type) {
      case "header": {
        const layout = t.headerLayout;
        const isDark = layout === "dark-hero" || layout === "gradient-banner";
        const primary = sec.accentColor || t.primaryColor;
        const docTitle = schema.labels.documentTitle || sec.title?.trim() || "QUOTATION";
        const headerSubtitle =
          schema.labels.headerSubtitle !== undefined
            ? schema.labels.headerSubtitle.trim()
            : isService
              ? "Enterprise Cloud & Automation Retainer"
              : "Commercial Supply & Fit-Out Order";
        const showNameBesideLogo = schema.logo.showCompanyName !== false || !seller.logoDataUri;
        const hdrStyle: React.CSSProperties = {
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 18,
          ...(layout === "dark-hero"
            ? {
                background: primary,
                color: t.headerTextColor,
                padding: "20px 24px",
                borderRadius: t.borderRadiusPx,
              }
            : layout === "gradient-banner"
              ? {
                  background: `linear-gradient(135deg, ${primary} 0%, ${t.accentColor} 100%)`,
                  color: t.headerTextColor,
                  padding: "20px 24px",
                  borderRadius: t.borderRadiusPx,
                }
              : layout === "framed-card"
                ? {
                    background: t.surfaceBg,
                    border: `1px solid ${t.borderColor}`,
                    padding: "16px 20px",
                    borderRadius: t.borderRadiusPx,
                  }
                : layout === "left-rail-accent"
                  ? {
                      borderLeft: `5px solid ${t.accentColor}`,
                      paddingLeft: 16,
                    }
                  : layout === "top-ribbon"
                    ? {
                        borderTop: `4px solid ${t.accentColor}`,
                        paddingTop: 14,
                      }
                    : layout === "asymmetric-block"
                      ? {
                          borderLeft: `6px solid ${primary}`,
                          background: t.surfaceBg,
                          padding: "16px 20px",
                          borderRadius: `0 ${t.borderRadiusPx}px ${t.borderRadiusPx}px 0`,
                        }
                      : layout === "minimal-hairline"
                        ? {
                            paddingBottom: 12,
                            borderBottom: `1px solid ${t.borderColor}`,
                          }
                        : {
                            paddingBottom: 14,
                            borderBottom: `1.5px solid ${t.borderColor}`,
                          }),
          ...(schema.logo.alignment === "right" ? { flexDirection: "row-reverse" } : {}),
          ...inline,
        };

        if (
          layout === "centered-editorial" ||
          layout === "monogram-luxe" ||
          schema.logo.alignment === "center"
        ) {
          return (
            <header
              key={sec.id}
              style={{
                ...hdrStyle,
                flexDirection: "column",
                textAlign: "center",
                gap: 6,
                ...(isDark
                  ? {}
                  : {
                      paddingBottom: 14,
                      borderBottom: `1.5px solid ${t.borderColor}`,
                    }),
              }}
            >
              {renderLogo(isDark)}
              {showNameBesideLogo ? (
                <div
                  style={{
                    fontFamily: t.headingFontFamily,
                    fontSize: "1.55em",
                    fontWeight: 800,
                    letterSpacing: "-0.02em",
                  }}
                >
                  {sellerName}
                </div>
              ) : null}
              {(sellerAddress || sellerContact || sellerWebTax) ? (
                <div style={{ fontSize: "0.84em", color: isDark ? "rgba(255,255,255,0.85)" : t.mutedColor, lineHeight: 1.4 }}>
                  {sellerAddress ? <div>{sellerAddress}</div> : null}
                  {sellerContact ? <div>{sellerContact}</div> : null}
                  {sellerWebTax ? <div>{sellerWebTax}</div> : null}
                </div>
              ) : null}
              <div
                style={{
                  display: "inline-block",
                  marginTop: 4,
                  padding: "4px 14px",
                  border: `1.5px solid ${isDark ? "rgba(255,255,255,0.45)" : t.accentColor}`,
                  borderRadius: 999,
                  fontSize: "0.85em",
                  fontWeight: 800,
                  letterSpacing: "0.1em",
                  textTransform: "uppercase",
                  color: isDark ? "#ffffff" : primary,
                }}
              >
                {docTitle}
              </div>
              {headerSubtitle ? (
                <div
                  style={{
                    fontSize: "0.84em",
                    color: isDark ? "rgba(255,255,255,0.82)" : t.mutedColor,
                  }}
                >
                  {headerSubtitle}
                </div>
              ) : null}
            </header>
          );
        }

        return (
          <header key={sec.id} style={hdrStyle}>
            <div style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0 }}>
              {renderLogo(isDark)}
              <div style={{ minWidth: 0 }}>
                {showNameBesideLogo ? (
                  <div
                    style={{
                      fontFamily: t.headingFontFamily,
                      fontSize: "1.45em",
                      fontWeight: 800,
                      letterSpacing: "-0.02em",
                      lineHeight: 1.15,
                    }}
                  >
                    {sellerName}
                  </div>
                ) : null}
                {(sellerAddress || sellerContact || sellerWebTax) ? (
                  <div
                    style={{
                      marginTop: showNameBesideLogo ? 4 : 0,
                      fontSize: "0.84em",
                      color: isDark ? "rgba(255,255,255,0.86)" : t.mutedColor,
                      lineHeight: 1.4,
                    }}
                  >
                    {sellerAddress ? <div>{sellerAddress}</div> : null}
                    {sellerContact ? <div>{sellerContact}</div> : null}
                    {sellerWebTax ? <div>{sellerWebTax}</div> : null}
                  </div>
                ) : null}
              </div>
            </div>
            <div style={{ textAlign: "right", flexShrink: 0 }}>
              <div
                style={{
                  fontFamily: t.headingFontFamily,
                  fontSize: "1.35em",
                  fontWeight: 800,
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  color: isDark ? "#ffffff" : primary,
                }}
              >
                {docTitle}
              </div>
              {headerSubtitle ? (
                <div
                  style={{
                    marginTop: 3,
                    fontSize: "0.84em",
                    color: isDark ? "rgba(255,255,255,0.82)" : t.mutedColor,
                  }}
                >
                  {headerSubtitle}
                </div>
              ) : null}
            </div>
          </header>
        );
      }

      case "meta_bar":
        return (
          <section
            key={sec.id}
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "8px 22px",
              padding: "9px 14px",
              background: t.surfaceBg,
              border: `1px solid ${t.borderColor}`,
              borderRadius: t.borderRadiusPx,
              ...inline,
            }}
          >
            {[
              { k: schema.labels.refLabel, v: isService ? "PROP-2026-042" : "QT-2026-108" },
              { k: schema.labels.dateLabel, v: PREVIEW_DATE },
              { k: "Valid For", v: "30 days" },
              { k: "Currency", v: "INR" },
            ].map((m) => (
              <div key={m.k} style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
                <span
                  style={{
                    fontSize: "0.78em",
                    fontWeight: 700,
                    textTransform: "uppercase",
                    letterSpacing: "0.06em",
                    color: t.mutedColor,
                  }}
                >
                  {m.k}
                </span>
                <span style={{ fontWeight: 700, color: t.textColor }}>{m.v}</span>
              </div>
            ))}
          </section>
        );

      case "parties":
        return (
          <section
            key={sec.id}
            style={{
              display: "grid",
              gridTemplateColumns: isService ? "1fr" : "1fr 1fr",
              gap: 14,
              ...inline,
            }}
          >
            <div
              style={{
                padding: "11px 14px",
                background: t.surfaceBg,
                border: `1px solid ${t.borderColor}`,
                borderRadius: t.borderRadiusPx,
                lineHeight: 1.45,
              }}
            >
              <div
                style={{
                  fontSize: "0.75em",
                  fontWeight: 800,
                  letterSpacing: "0.08em",
                  textTransform: "uppercase",
                  color: t.accentColor,
                  marginBottom: 4,
                }}
              >
                {schema.labels.billToLabel}
              </div>
              <div style={{ fontWeight: 700, fontSize: "1.05em", color: t.textColor }}>
                Meridian Horizon Enterprises Pvt. Ltd.
              </div>
              <div>Attn: Rohan Kulkarni</div>
              <div>408 Corporate Park, Linking Road, Mumbai, MH 400050</div>
              <div>+91 98201 44510 · procurement@meridianhorizon.example</div>
              <div>GSTIN / Tax ID: 27AABCM1234F1Z5</div>
            </div>
            {!isService ? (
              <div
                style={{
                  padding: "11px 14px",
                  background: t.surfaceBg,
                  border: `1px solid ${t.borderColor}`,
                  borderRadius: t.borderRadiusPx,
                  lineHeight: 1.45,
                }}
              >
                <div
                  style={{
                    fontSize: "0.75em",
                    fontWeight: 800,
                    letterSpacing: "0.08em",
                    textTransform: "uppercase",
                    color: t.accentColor,
                    marginBottom: 4,
                  }}
                >
                  {schema.labels.shipToLabel}
                </div>
                <div style={{ fontWeight: 700, fontSize: "1.05em", color: t.textColor }}>
                  Meridian Logistics Hub — Pune
                </div>
                <div>Plot 14, Chakan Industrial Area Phase II, Pune, MH 410501</div>
              </div>
            ) : null}
          </section>
        );

      case "greeting":
        return (
          <section key={sec.id} style={{ lineHeight: 1.5, ...inline }}>
            <div style={{ fontWeight: 700, marginBottom: 3 }}>
              Dear Meridian Horizon Enterprises Pvt. Ltd.,
            </div>
            <div>
              {sec.customContent?.trim() ||
                "Thank you for your inquiry. We are pleased to submit our commercial quotation below."}
            </div>
          </section>
        );

      case "line_items": {
        const ts = t.tableStyle;
        const thStyle: React.CSSProperties =
          ts === "accent-header"
            ? { background: t.primaryColor, color: "#ffffff" }
            : ts === "dark-header"
              ? { background: "#0f172a", color: "#ffffff" }
              : ts === "striped"
                ? {
                    background: t.surfaceBg,
                    color: t.primaryColor,
                    borderTop: `2px solid ${t.primaryColor}`,
                    borderBottom: `1.5px solid ${t.borderColor}`,
                  }
                : ts === "bordered-ledger"
                  ? {
                      background: t.surfaceBg,
                      color: t.primaryColor,
                      border: `1px solid ${t.borderColor}`,
                    }
                  : ts === "minimal-hairline"
                    ? {
                        borderBottom: `2px solid ${t.primaryColor}`,
                        color: t.mutedColor,
                      }
                    : {
                        background: t.surfaceBg,
                        color: t.primaryColor,
                        borderBottom: `1.5px solid ${t.accentColor}`,
                      };

        return (
          <section key={sec.id} style={inline}>
            <div
              style={{
                fontFamily: t.headingFontFamily,
                fontSize: "0.86em",
                fontWeight: 800,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
                color: t.primaryColor,
                marginBottom: 7,
              }}
            >
              {sec.title?.trim() || schema.labels.itemsHeading}
            </div>
            <table
              style={{
                width: "100%",
                borderCollapse: "collapse",
                ...(ts === "bordered-ledger" ? { border: `1px solid ${t.borderColor}` } : {}),
              }}
            >
              <thead>
                <tr>
                  {[
                    { label: "#", align: "center" as const, w: 30 },
                    {
                      label: isService ? "SERVICE / DELIVERABLE" : "ITEM & SPECIFICATION",
                      align: "left" as const,
                    },
                    { label: isService ? "EFFORT" : "QTY", align: "right" as const },
                    { label: isService ? "RATE" : "UNIT PRICE", align: "right" as const },
                    { label: "AMOUNT", align: "right" as const },
                  ].map((col, idx, arr) => (
                    <th
                      key={col.label}
                      style={{
                        ...thStyle,
                        padding: cellPad,
                        fontSize: "0.78em",
                        fontWeight: 700,
                        letterSpacing: "0.06em",
                        textTransform: "uppercase",
                        textAlign: col.align,
                        width: col.w,
                        whiteSpace: col.align === "right" ? "nowrap" : undefined,
                        ...(ts === "accent-header" && idx === 0
                          ? { borderTopLeftRadius: Math.min(8, t.borderRadiusPx) }
                          : {}),
                        ...(ts === "accent-header" && idx === arr.length - 1
                          ? { borderTopRightRadius: Math.min(8, t.borderRadiusPx) }
                          : {}),
                      }}
                    >
                      {col.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {lines.map((line, i) => {
                  const rowBg =
                    (ts === "striped" || ts === "dark-header") && i % 2 === 1
                      ? t.surfaceBg
                      : undefined;
                  const tdBorder: React.CSSProperties =
                    ts === "bordered-ledger"
                      ? { border: `1px solid ${t.borderColor}` }
                      : { borderBottom: `1px solid ${t.borderColor}` };
                  return (
                    <tr key={line.code} style={{ background: rowBg }}>
                      <td
                        style={{
                          ...tdBorder,
                          padding: cellPad,
                          textAlign: "center",
                          color: t.mutedColor,
                          verticalAlign: "top",
                        }}
                      >
                        {i + 1}
                      </td>
                      <td style={{ ...tdBorder, padding: cellPad, verticalAlign: "top" }}>
                        <div style={{ fontWeight: 600, color: t.textColor }}>{line.title}</div>
                        <div
                          style={{
                            fontSize: "0.8em",
                            color: t.mutedColor,
                            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                            marginTop: 2,
                          }}
                        >
                          {line.code}
                        </div>
                      </td>
                      <td
                        style={{
                          ...tdBorder,
                          padding: cellPad,
                          textAlign: "right",
                          whiteSpace: "nowrap",
                          verticalAlign: "top",
                        }}
                      >
                        {line.qty}
                      </td>
                      <td
                        style={{
                          ...tdBorder,
                          padding: cellPad,
                          textAlign: "right",
                          whiteSpace: "nowrap",
                          fontVariantNumeric: "tabular-nums",
                          verticalAlign: "top",
                        }}
                      >
                        {line.rate}
                      </td>
                      <td
                        style={{
                          ...tdBorder,
                          padding: cellPad,
                          textAlign: "right",
                          whiteSpace: "nowrap",
                          fontWeight: 700,
                          fontVariantNumeric: "tabular-nums",
                          verticalAlign: "top",
                        }}
                      >
                        {line.amount}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        );
      }

      case "totals": {
        // Discount is NEVER fixed in templates — only added when requested in user prompt!
        const baseSubtotal = isService ? 469000 : 308000;
        const taxCfg = schema.taxDefaults;
        const showFixedTax = taxCfg?.mode === "fixed" && taxCfg.ratePct != null && taxCfg.ratePct > 0;
        const taxPct = showFixedTax ? Number(taxCfg.ratePct) : 0;
        const taxAmt = showFixedTax
          ? taxCfg.inclusive
            ? +(baseSubtotal - baseSubtotal / (1 + taxPct / 100)).toFixed(2)
            : +((baseSubtotal * taxPct) / 100).toFixed(2)
          : 0;
        const grandTotal = showFixedTax
          ? taxCfg.inclusive
            ? baseSubtotal
            : baseSubtotal + taxAmt
          : baseSubtotal;
        const taxLabelText = taxCfg?.label?.trim() || `GST (${taxPct}%)`;

        return (
          <section
            key={sec.id}
            style={{ display: "flex", justifyContent: "flex-end", ...inline }}
          >
            <div
              style={{
                width: 300,
                padding: "12px 15px",
                background: t.surfaceBg,
                border: `1px solid ${t.borderColor}`,
                borderRadius: t.borderRadiusPx,
                fontVariantNumeric: "tabular-nums",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", padding: "3px 0" }}>
                <span>{schema.labels.subtotalLabel}</span>
                <span>{formatInrAmount(baseSubtotal)}</span>
              </div>
              {showFixedTax ? (
                <div style={{ display: "flex", justifyContent: "space-between", padding: "3px 0" }}>
                  <span>
                    {taxLabelText}
                    {taxCfg.inclusive ? " (incl.)" : ""}
                  </span>
                  <span>{formatInrAmount(taxAmt)}</span>
                </div>
              ) : null}
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  marginTop: 6,
                  paddingTop: 8,
                  borderTop: `2px solid ${t.primaryColor}`,
                  fontFamily: t.headingFontFamily,
                  fontSize: "1.14em",
                  fontWeight: 800,
                  color: t.primaryColor,
                }}
              >
                <span>
                  {schema.labels.grandTotalLabel}
                  {!showFixedTax ? " (excl. tax)" : ""}
                </span>
                <span>{formatInrAmount(grandTotal)}</span>
              </div>
            </div>
          </section>
        );
      }

      case "notes_terms": {
        const td = schema.termsDefaults;
        const paymentText =
          td?.paymentTerms !== undefined
            ? td.paymentTerms.trim()
            : isService
              ? "40% mobilization advance, 60% on milestone sign-off."
              : "50% advance with PO, 50% prior to dispatch.";
        const deliveryText =
          td?.deliveryTerms !== undefined
            ? td.deliveryTerms.trim()
            : isService
              ? "Kickoff within 5 business days of sign-off."
              : "Dispatch within 7–10 business days across India.";
        const warrantyText =
          td?.warrantyTerms !== undefined
            ? td.warrantyTerms.trim()
            : isService
              ? "90-day post-go-live defect remediation included."
              : "12-month standard manufacturer warranty.";
        const extraNotes = td?.notes?.trim() || sec.customContent?.trim() || "";
        return (
          <section
            key={sec.id}
            style={{
              padding: "11px 14px",
              background: t.surfaceBg,
              borderLeft: `3px solid ${t.accentColor}`,
              borderRadius: `0 ${t.borderRadiusPx}px ${t.borderRadiusPx}px 0`,
              ...inline,
            }}
          >
            <div
              style={{
                fontFamily: t.headingFontFamily,
                fontSize: "0.84em",
                fontWeight: 800,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
                color: t.primaryColor,
                marginBottom: 5,
              }}
            >
              {sec.title?.trim() || schema.labels.termsHeading}
            </div>
            <ul style={{ margin: 0, paddingLeft: 16, lineHeight: 1.45 }}>
              {paymentText ? (
                <li>
                  <strong>Payment Terms:</strong> {paymentText}
                </li>
              ) : null}
              {deliveryText ? (
                <li>
                  <strong>Delivery:</strong> {deliveryText}
                </li>
              ) : null}
              {warrantyText ? (
                <li>
                  <strong>Warranty:</strong> {warrantyText}
                </li>
              ) : null}
              {extraNotes ? <li>{extraNotes}</li> : null}
            </ul>
          </section>
        );
      }

      case "project_scope":
      case "delivery_schedule":
      case "warranty_sla":
      case "bank_details":
      case "custom_text": {
        if (!sec.title?.trim() && !sec.customContent?.trim()) return null;
        return (
          <section
            key={sec.id}
            style={{
              padding: "11px 14px",
              background: t.surfaceBg,
              borderLeft: `3px solid ${t.accentColor}`,
              borderRadius: `0 ${t.borderRadiusPx}px ${t.borderRadiusPx}px 0`,
              ...inline,
            }}
          >
            {sec.title?.trim() ? (
              <div
                style={{
                  fontFamily: t.headingFontFamily,
                  fontSize: "0.84em",
                  fontWeight: 800,
                  letterSpacing: "0.08em",
                  textTransform: "uppercase",
                  color: t.primaryColor,
                  marginBottom: 4,
                }}
              >
                {sec.title.trim()}
              </div>
            ) : null}
            {sec.customContent?.trim() ? (
              <div style={{ whiteSpace: "pre-line", lineHeight: 1.5 }}>{sec.customContent.trim()}</div>
            ) : null}
          </section>
        );
      }

      case "signature":
        return (
          <section
            key={sec.id}
            style={{
              display: "flex",
              justifyContent: "space-between",
              gap: 36,
              marginTop: 10,
              ...inline,
            }}
          >
            <div style={{ width: 220 }}>
              <div
                style={{
                  height: seller.signatureDataUri ? 52 : 30,
                  borderBottom: `1.5px solid ${t.borderColor}`,
                  marginBottom: 6,
                  display: "flex",
                  alignItems: "flex-end",
                  paddingBottom: 3,
                }}
              >
                {seller.signatureDataUri ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={seller.signatureDataUri}
                    alt="Authorized Signature"
                    style={{
                      maxHeight: 46,
                      maxWidth: 190,
                      objectFit: "contain",
                      display: "block",
                    }}
                  />
                ) : null}
              </div>
              <div style={{ fontWeight: 700, fontSize: "0.9em" }}>
                {sec.title?.trim() || schema.labels.signatureLabel}
              </div>
              <div style={{ fontSize: "0.82em", color: t.mutedColor }}>{sellerName}</div>
            </div>
            <div style={{ width: 220 }}>
              <div
                style={{
                  height: seller.signatureDataUri ? 52 : 30,
                  borderBottom: `1.5px solid ${t.borderColor}`,
                  marginBottom: 6,
                }}
              />
              <div style={{ fontWeight: 700, fontSize: "0.9em" }}>Client Acceptance</div>
              <div style={{ fontSize: "0.82em", color: t.mutedColor }}>
                Meridian Horizon Enterprises Pvt. Ltd.
              </div>
            </div>
          </section>
        );

      case "footer": {
        const footerText = sec.customContent?.trim() || schema.labels.footerNote;
        if (!footerText) return null;
        return (
          <footer
            key={sec.id}
            style={{
              marginTop: "auto",
              paddingTop: 10,
              borderTop: `1px solid ${t.borderColor}`,
              fontSize: "0.82em",
              color: t.mutedColor,
              textAlign: "center",
              ...inline,
            }}
          >
            {footerText}
          </footer>
        );
      }

      default:
        return null;
    }
  };

  return (
    <div
      style={{
        position: "relative",
        width: 794,
        minHeight: compact ? 1050 : 1123,
        background: t.pageBg,
        color: t.textColor,
        fontFamily: t.fontFamily,
        fontSize: `${t.baseFontSizePx}px`,
        lineHeight: 1.45,
        padding: `${padY}px ${padX}px`,
        boxSizing: "border-box",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        ...frameStyle,
      }}
    >
      {/* Background Watermark (Logo or Custom Text — scaled cleanly by fontSizePx, white bg removed via multiply) */}
      {schema.watermark.enabled &&
      ((schema.watermark.mode === "logo" && Boolean(seller.logoDataUri)) ||
        (schema.watermark.mode === "custom_text" && Boolean(schema.watermark.text.trim()))) ? (
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            top: "50%",
            left: "50%",
            transform: `translate(-50%, -50%) rotate(${Number.isFinite(schema.watermark.angle) ? schema.watermark.angle : 0}deg)`,
            opacity: Number.isFinite(schema.watermark.opacity) ? schema.watermark.opacity : 0.06,
            pointerEvents: "none",
            zIndex: 0,
            userSelect: "none",
            whiteSpace: "nowrap",
          }}
        >
          {schema.watermark.mode === "logo" && seller.logoDataUri ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={seller.logoDataUri}
              alt=""
              style={{
                width: Math.round((schema.watermark.fontSizePx || 54) * 4.5),
                height: Math.round((schema.watermark.fontSizePx || 54) * 4.5),
                objectFit: "contain",
                display: "block",
                mixBlendMode: "multiply",
                filter: "grayscale(100%) contrast(1.1)",
              }}
            />
          ) : (
            <span
              style={{
                fontFamily: t.headingFontFamily,
                fontSize: `${schema.watermark.fontSizePx}px`,
                fontWeight: 900,
                letterSpacing: "0.14em",
                textTransform: "uppercase",
                color: t.primaryColor,
              }}
            >
              {schema.watermark.text.trim()}
            </span>
          )}
        </div>
      ) : null}

      <div
        style={{
          position: "relative",
          zIndex: 1,
          display: "flex",
          flexDirection: "column",
          gap: secGap,
          flex: 1,
        }}
      >
        {schema.sections.map((sec) => {
          const content = renderSection(sec);
          if (!content) return null;
          const isHighlighted = Boolean(activeSectionId && activeSectionId === sec.id);
          if (!activeSectionId && !onSelectSection) {
            return <React.Fragment key={sec.id}>{content}</React.Fragment>;
          }
          return (
            <div
              key={sec.id}
              data-studio-section-id={sec.id}
              onClick={
                onSelectSection
                  ? (e) => {
                      e.stopPropagation();
                      onSelectSection(sec.id);
                    }
                  : undefined
              }
              style={{
                position: "relative",
                borderRadius: Math.max(8, t.borderRadiusPx + 2),
                outline: isHighlighted ? "2.5px solid #4f46e5" : "2px solid transparent",
                outlineOffset: isHighlighted ? 4 : 2,
                boxShadow: isHighlighted
                  ? "0 0 0 6px rgba(99, 102, 241, 0.14)"
                  : undefined,
                transition: "outline-color 0.18s ease, box-shadow 0.18s ease",
                cursor: onSelectSection ? "pointer" : undefined,
              }}
            >
              {isHighlighted ? (
                <div
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    top: -13,
                    right: 8,
                    zIndex: 10,
                    padding: "2px 9px",
                    borderRadius: 999,
                    background: "#4f46e5",
                    color: "#ffffff",
                    fontSize: "10px",
                    fontWeight: 700,
                    letterSpacing: "0.03em",
                    boxShadow: "0 4px 12px rgba(79, 70, 229, 0.35)",
                    pointerEvents: "none",
                    whiteSpace: "nowrap",
                  }}
                >
                  Editing · {SECTION_BADGE_LABELS[sec.type] || "Section"}
                </div>
              ) : null}
              {content}
            </div>
          );
        })}
      </div>
    </div>
  );
});
