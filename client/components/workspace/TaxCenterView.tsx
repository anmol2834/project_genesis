"use client";

import * as React from "react";
import { motion } from "motion/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Check,
  CheckCircle2,
  Coins,
  FileSpreadsheet,
  Lock,
  PanelLeft,
  Percent,
  Receipt,
  RotateCcw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import {
  formatCurrencyAmount,
  updateWorkspaceTaxSettings,
  type WorkspaceTaxSettingsView,
} from "@/lib/commercial/api";
import {
  commercialQueryKeys,
  useWorkspaceTaxSettings,
} from "@/lib/commercial/hooks";
import { describeApiError } from "@/lib/api/errors";
import { useCan, useWorkspaceAccess } from "./WorkspaceAccessContext";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import { WorkspaceRestrictedCard } from "./WorkspaceRestrictedCard";
import styles from "./TaxCenter.module.scss";

interface TaxFormDraft {
  configured: boolean;
  taxMode: string;
  taxLabel: string;
  ratePct: string;
  taxInclusive: boolean;
  defaultCurrency: string;
  requireManagerApproval: boolean;
  approvalThreshold: string;
  enforceSeparation: boolean;
}

interface SmartTaxPreset {
  id: string;
  badge: string;
  tag: string;
  title: string;
  description: string;
  apply: (current: TaxFormDraft) => TaxFormDraft;
  matches: (form: TaxFormDraft) => boolean;
}

const SMART_PRESETS: readonly SmartTaxPreset[] = [
  {
    id: "gst-18",
    badge: "18%",
    tag: "Most Popular",
    title: "Standard B2B GST",
    description: "18% GST added on quote totals (INR).",
    apply: (cur) => ({
      ...cur,
      configured: true,
      taxMode: "gst_standard",
      taxLabel: "GST 18%",
      ratePct: "18",
      taxInclusive: false,
      defaultCurrency: "INR",
    }),
    matches: (f) =>
      f.configured &&
      f.taxMode === "gst_standard" &&
      Number(f.ratePct) === 18 &&
      !f.taxInclusive &&
      (f.defaultCurrency.toUpperCase() === "INR" || f.defaultCurrency === ""),
  },
  {
    id: "gst-12",
    badge: "12%",
    tag: "Equipment",
    title: "GST 12% Slab",
    description: "12% GST for standard machinery & parts.",
    apply: (cur) => ({
      ...cur,
      configured: true,
      taxMode: "gst_standard",
      taxLabel: "GST 12%",
      ratePct: "12",
      taxInclusive: false,
      defaultCurrency: "INR",
    }),
    matches: (f) =>
      f.configured &&
      f.taxMode === "gst_standard" &&
      Number(f.ratePct) === 12 &&
      !f.taxInclusive,
  },
  {
    id: "gst-5",
    badge: "5%",
    tag: "Reduced",
    title: "GST 5% Essentials",
    description: "5% reduced commercial & bulk supply rate.",
    apply: (cur) => ({
      ...cur,
      configured: true,
      taxMode: "gst_standard",
      taxLabel: "GST 5%",
      ratePct: "5",
      taxInclusive: false,
      defaultCurrency: "INR",
    }),
    matches: (f) =>
      f.configured &&
      f.taxMode === "gst_standard" &&
      Number(f.ratePct) === 5 &&
      !f.taxInclusive,
  },
  {
    id: "gst-28",
    badge: "28%",
    tag: "High Slab",
    title: "GST 28% Heavy",
    description: "28% slab for heavy appliances & HVAC.",
    apply: (cur) => ({
      ...cur,
      configured: true,
      taxMode: "gst_standard",
      taxLabel: "GST 28%",
      ratePct: "28",
      taxInclusive: false,
      defaultCurrency: "INR",
    }),
    matches: (f) =>
      f.configured &&
      f.taxMode === "gst_standard" &&
      Number(f.ratePct) === 28 &&
      !f.taxInclusive,
  },
  {
    id: "zero-export",
    badge: "0%",
    tag: "LUT / Export",
    title: "Export 0% Zero-Rated",
    description: "Zero-rated export supply under LUT.",
    apply: (cur) => ({
      ...cur,
      configured: true,
      taxMode: "zero_export",
      taxLabel: "Export 0% (LUT)",
      ratePct: "0",
      taxInclusive: false,
      defaultCurrency: cur.defaultCurrency || "USD",
    }),
    matches: (f) =>
      f.configured && f.taxMode === "zero_export" && Number(f.ratePct) === 0,
  },
  {
    id: "vat-20",
    badge: "20%",
    tag: "Global VAT",
    title: "Standard VAT 20%",
    description: "Standard 20% VAT for UK & EU quotes.",
    apply: (cur) => ({
      ...cur,
      configured: true,
      taxMode: "vat_standard",
      taxLabel: "VAT 20%",
      ratePct: "20",
      taxInclusive: false,
      defaultCurrency:
        cur.defaultCurrency && cur.defaultCurrency.toUpperCase() !== "INR"
          ? cur.defaultCurrency
          : "GBP",
    }),
    matches: (f) =>
      f.configured && f.taxMode === "vat_standard" && Number(f.ratePct) === 20,
  },
  {
    id: "unconfigured",
    badge: "TBD",
    tag: "Manual",
    title: "Leave Unconfirmed",
    description: "Quote subtotal only; finance adds tax later.",
    apply: (cur) => ({
      ...cur,
      configured: false,
      taxMode: "unconfigured",
      taxLabel: "Tax unconfirmed",
      ratePct: "",
      taxInclusive: false,
    }),
    matches: (f) => !f.configured,
  },
];

const QUICK_SLAB_PCTS = ["0", "5", "12", "18", "28"] as const;
const QUICK_CURRENCIES = [
  { code: "INR", symbol: "₹" },
  { code: "USD", symbol: "$" },
  { code: "EUR", symbol: "€" },
  { code: "GBP", symbol: "£" },
  { code: "AED", symbol: "AED" },
] as const;

const QUICK_THRESHOLDS = [
  { label: "No limit", value: "" },
  { label: "25,000", value: "25000" },
  { label: "50,000", value: "50000" },
  { label: "1,00,000", value: "100000" },
  { label: "5,00,000", value: "500000" },
] as const;

function settingsToDraft(settings?: WorkspaceTaxSettingsView): TaxFormDraft {
  if (!settings) {
    return {
      configured: false,
      taxMode: "unconfigured",
      taxLabel: "Tax unconfirmed",
      ratePct: "",
      taxInclusive: false,
      defaultCurrency: "",
      requireManagerApproval: false,
      approvalThreshold: "",
      enforceSeparation: true,
    };
  }
  const numericRate =
    settings.defaultRate !== null && Number.isFinite(Number(settings.defaultRate))
      ? Number((Number(settings.defaultRate) * 100).toFixed(4))
      : null;
  return {
    configured: settings.configured,
    taxMode: settings.taxMode,
    taxLabel: settings.taxLabel,
    ratePct: numericRate !== null ? String(numericRate) : "",
    taxInclusive: settings.taxInclusive,
    defaultCurrency: settings.defaultCurrency ?? "",
    requireManagerApproval: settings.requireManagerApproval,
    approvalThreshold: settings.approvalThresholdAmount ?? "",
    enforceSeparation: settings.enforceSeparationOfDuties,
  };
}

function draftsEqual(a: TaxFormDraft, b: TaxFormDraft): boolean {
  return (
    a.configured === b.configured &&
    a.taxMode === b.taxMode &&
    a.taxLabel === b.taxLabel &&
    a.ratePct === b.ratePct &&
    a.taxInclusive === b.taxInclusive &&
    a.defaultCurrency.trim().toUpperCase() === b.defaultCurrency.trim().toUpperCase() &&
    a.requireManagerApproval === b.requireManagerApproval &&
    a.approvalThreshold.trim() === b.approvalThreshold.trim() &&
    a.enforceSeparation === b.enforceSeparation
  );
}

export function TaxCenterView() {
  const {
    companyName,
    sidebarCollapsed,
    setSidebarCollapsed,
    setMobileSidebarOpen,
    setMobileInspectorOpen,
    showToast,
  } = useWorkspaceShell();
  const access = useWorkspaceAccess();
  const userId = access.user.id;
  const workspaceId = access.workspace.id;
  const canManageTax = useCan("tax.manage");
  const queryClient = useQueryClient();

  const taxQuery = useWorkspaceTaxSettings(userId, workspaceId, canManageTax);
  const settings = taxQuery.data;

  const savedDraft = React.useMemo(() => settingsToDraft(settings), [settings]);
  const [draft, setDraft] = React.useState<TaxFormDraft | null>(null);
  const form = draft ?? savedDraft;

  const isDirty = draft !== null && !draftsEqual(draft, savedDraft);
  const [saving, setSaving] = React.useState(false);

  const patchForm = React.useCallback(
    (updater: (prev: TaxFormDraft) => TaxFormDraft) => {
      setDraft((prev) => updater(prev ?? savedDraft));
    },
    [savedDraft]
  );

  const handleSave = async (event?: React.FormEvent) => {
    if (event) event.preventDefault();
    if (!canManageTax || saving) return;

    const cleanCurrency = form.defaultCurrency.trim().toUpperCase();
    if (cleanCurrency && !/^[A-Z]{3,8}$/.test(cleanCurrency)) {
      showToast("Currency code should be 3–8 letters (e.g. INR, USD, EUR)");
      return;
    }

    let rateDecimal: number | null = null;
    if (form.configured) {
      if (form.ratePct.trim() === "") {
        showToast("Enter a tax percentage (0–100%) or choose a preset above");
        return;
      }
      const parsedPct = Number(form.ratePct.trim());
      if (!Number.isFinite(parsedPct) || parsedPct < 0 || parsedPct > 100) {
        showToast("Tax rate must be between 0% and 100%");
        return;
      }
      rateDecimal = Number((parsedPct / 100).toFixed(6));
    }

    const cleanThreshold = form.approvalThreshold.trim();
    if (cleanThreshold !== "") {
      const parsedThreshold = Number(cleanThreshold);
      if (!Number.isFinite(parsedThreshold) || parsedThreshold < 0) {
        showToast("Approval threshold must be a valid non-negative amount");
        return;
      }
    }

    setSaving(true);
    try {
      await updateWorkspaceTaxSettings(workspaceId, {
        configured: form.configured,
        taxMode: form.configured
          ? form.taxMode === "unconfigured"
            ? "custom_tax"
            : form.taxMode
          : "unconfigured",
        defaultRate: rateDecimal,
        taxLabel:
          form.taxLabel.trim() ||
          (form.configured
            ? `Tax ${form.ratePct.trim()}%`
            : "Tax unconfirmed"),
        taxInclusive: form.configured ? form.taxInclusive : false,
        defaultCurrency: cleanCurrency || null,
        requireManagerApproval: form.requireManagerApproval,
        approvalThresholdAmount: cleanThreshold || null,
        enforceSeparationOfDuties: form.enforceSeparation,
        expectedRevision: settings?.revision,
      });

      await queryClient.invalidateQueries({
        queryKey: commercialQueryKeys(userId, workspaceId).taxSettings(),
      });
      setDraft(null);
      showToast("Saved Tax & GST rules for workspace quotes");
    } catch (err) {
      showToast(describeApiError(err, "Could not save Tax & GST policy"));
      void taxQuery.refetch();
    } finally {
      setSaving(false);
    }
  };

  // Live preview math on a sample ₹10,000 / $10,000 quote line
  const previewCurrency = form.defaultCurrency.trim().toUpperCase() || "INR";
  const sampleBase = 10000;
  const parsedPct = Number(form.ratePct);
  const validRate =
    form.configured && form.ratePct.trim() !== "" && Number.isFinite(parsedPct) && parsedPct >= 0 && parsedPct <= 100
      ? parsedPct
      : null;

  let previewNet = sampleBase;
  let previewTax = 0;
  let previewGrand: number | null = null;
  if (validRate !== null) {
    if (form.taxInclusive) {
      previewGrand = sampleBase;
      previewNet = sampleBase / (1 + validRate / 100);
      previewTax = sampleBase - previewNet;
    } else {
      previewNet = sampleBase;
      previewTax = (sampleBase * validRate) / 100;
      previewGrand = sampleBase + previewTax;
    }
  }

  if (!canManageTax) {
    return (
      <main className={styles.taxStage}>
        <div className={styles.taxFrame}>
          <WorkspaceRestrictedCard
            title="Tax & GST rules are locked"
            description="Workspace tax rates, tax-inclusive defaults, currency configuration, and quote approval thresholds are managed only by Owners and Admins."
          />
        </div>
      </main>
    );
  }

  return (
    <main className={styles.taxStage}>
      <div className={styles.taxFrame}>
        {/* Top Header Bar */}
        <header className={styles.topHeaderBar}>
          <div className={styles.headerLeftCluster}>
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              className={styles.mobileOnlyBtn}
              aria-label="Open navigation menu"
            >
              <PanelLeft size={16} aria-hidden="true" />
            </button>

            {sidebarCollapsed ? (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                className={styles.desktopReopenBtn}
                aria-label="Expand workspace sidebar"
                title="Show sidebar"
              >
                <PanelLeft size={16} aria-hidden="true" />
              </button>
            ) : null}

            <span className={styles.headerIconBadge} aria-hidden="true">
              <Percent size={17} />
            </span>

            <div className={styles.headerTitleGroup}>
              <h1 className={styles.pageTitle}>Tax &amp; GST Rules</h1>
              <p className={styles.pageSubtitle}>
                1-click tax setup, default currency, and quote approval rules for {companyName}.
              </p>
            </div>
          </div>

          <div className={styles.headerRightCluster}>
            <span
              className={`${styles.statusBadge} ${
                form.configured ? styles.statusBadgeActive : styles.statusBadgeUnconfirmed
              }`}
            >
              <span className={styles.statusDot} aria-hidden="true" />
              <span>
                {form.configured
                  ? `${form.taxLabel || "Tax"} · ${form.ratePct || "0"}%`
                  : "Tax unconfirmed"}
              </span>
            </span>

            {canManageTax ? (
              <button
                type="button"
                disabled={saving || (!isDirty && settings !== undefined)}
                onClick={() => void handleSave()}
                className={styles.savePrimaryBtn}
              >
                <Save size={14} aria-hidden="true" />
                <span>
                  {saving
                    ? "Saving…"
                    : isDirty
                      ? "Save Changes"
                      : "Saved"}
                </span>
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => setMobileInspectorOpen(true)}
              className={styles.inspectorTriggerMobile}
              aria-label="Open workspace panel"
            >
              <SlidersHorizontal size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Scrollable Workspace Body */}
        <div className={styles.taxScroller}>
          {taxQuery.isPending ? (
            <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading tax rules">
              <div className={styles.skeletonBox} style={{ height: "160px" }} />
              <div className={styles.mainWorkspaceGrid}>
                <div className={styles.configColumn}>
                  <div className={styles.skeletonBox} style={{ height: "270px" }} />
                  <div className={styles.skeletonBox} style={{ height: "210px" }} />
                </div>
                <div className={styles.skeletonBox} style={{ height: "320px" }} />
              </div>
            </div>
          ) : (
            <>
              {!canManageTax ? (
                <div className={styles.readOnlyBanner} role="status">
                  <Lock size={15} aria-hidden="true" />
                  <span>
                    Read-only view: workspace owners or admins are required to edit tax &amp; quote approval rules.
                  </span>
                </div>
              ) : null}

              {/* 1-Click Quick Setup Presets */}
              <section className={styles.presetsCard} aria-label="One-click smart tax presets">
                <div className={styles.sectionHeaderRow}>
                  <div className={styles.sectionHeadingBlock}>
                    <span className={styles.sectionEyebrow}>
                      <Sparkles size={12} aria-hidden="true" />
                      Zero-effort setup
                    </span>
                    <h2 className={styles.sectionTitle}>Choose a Tax Preset in One Click</h2>
                    <p className={styles.sectionSub}>
                      Pick the rule that matches how you quote — customize numbers below anytime.
                    </p>
                  </div>
                  {isDirty && canManageTax ? (
                    <button
                      type="button"
                      onClick={() => setDraft(null)}
                      className={styles.secondaryBtn}
                    >
                      <RotateCcw size={13} aria-hidden="true" />
                      <span>Reset edits</span>
                    </button>
                  ) : null}
                </div>

                <div className={styles.presetsGrid}>
                  {SMART_PRESETS.map((preset) => {
                    const selected = preset.matches(form);
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={!canManageTax}
                        onClick={() => patchForm(preset.apply)}
                        className={`${styles.presetTileBtn} ${
                          selected ? styles.presetTileActive : ""
                        }`}
                      >
                        <div className={styles.presetTileTop}>
                          <span className={styles.presetRatePill}>{preset.badge}</span>
                          <span className={styles.presetTagChip}>
                            {selected ? (
                              <span
                                style={{
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: "4px",
                                  color: "var(--selected-violet-fg)",
                                  fontWeight: 700,
                                }}
                              >
                                <Check size={11} /> Selected
                              </span>
                            ) : (
                              preset.tag
                            )}
                          </span>
                        </div>
                        <span className={styles.presetTitle}>{preset.title}</span>
                        <span className={styles.presetDesc}>{preset.description}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Main 2-Column Interactive Rules & Live Quote Math */}
              <form
                onSubmit={(e) => void handleSave(e)}
                className={styles.mainWorkspaceGrid}
              >
                <div className={styles.configColumn}>
                  {/* Card 1: Tax Calculation & Currency */}
                  <section className={styles.glassSectionCard} aria-label="Tax calculation settings">
                    <div className={styles.cardHeader}>
                      <span className={styles.cardIconBox} aria-hidden="true">
                        <Coins size={16} />
                      </span>
                      <div className={styles.sectionHeadingBlock}>
                        <h3 className={styles.sectionTitle}>Tax Rate &amp; Default Currency</h3>
                        <p className={styles.sectionSub}>
                          Used automatically on generated quotations and commercial totals.
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={form.configured}
                      disabled={!canManageTax}
                      onClick={() =>
                        patchForm((prev) => {
                          const nextConfigured = !prev.configured;
                          return {
                            ...prev,
                            configured: nextConfigured,
                            taxMode: nextConfigured
                              ? prev.taxMode === "unconfigured"
                                ? "gst_standard"
                                : prev.taxMode
                              : "unconfigured",
                            taxLabel: nextConfigured
                              ? prev.taxLabel === "Tax unconfirmed" || !prev.taxLabel.trim()
                                ? "GST 18%"
                                : prev.taxLabel
                              : "Tax unconfirmed",
                            ratePct: nextConfigured && prev.ratePct === "" ? "18" : prev.ratePct,
                          };
                        })
                      }
                      className={`${styles.switchCard} ${
                        form.configured ? styles.switchCardActive : ""
                      }`}
                    >
                      <span className={styles.switchMeta}>
                        <span className={styles.switchTitle}>
                          Apply workspace tax automatically on quotes
                        </span>
                        <span className={styles.switchDesc}>
                          When off, quotes stay explicitly unconfirmed so finance can enter tax manually.
                        </span>
                      </span>
                      <span
                        className={`${styles.switchTrack} ${
                          form.configured ? styles.switchTrackActive : ""
                        }`}
                      >
                        <span
                          className={`${styles.switchThumb} ${
                            form.configured ? styles.switchThumbActive : ""
                          }`}
                        />
                      </span>
                    </button>

                    <div className={styles.fieldsGridTwoCol}>
                      <div className={styles.fieldGroup}>
                        <div className={styles.fieldLabelRow}>
                          <label htmlFor="tax-rate-input" className={styles.fieldLabel}>
                            Tax Rate (%)
                          </label>
                          <span className={styles.fieldHint}>0 – 100%</span>
                        </div>
                        <div className={styles.quickChipRow}>
                          {QUICK_SLAB_PCTS.map((pct) => {
                            const active = form.configured && Number(form.ratePct) === Number(pct);
                            return (
                              <button
                                key={pct}
                                type="button"
                                disabled={!canManageTax}
                                onClick={() =>
                                  patchForm((prev) => ({
                                    ...prev,
                                    configured: true,
                                    taxMode:
                                      prev.taxMode === "unconfigured"
                                        ? Number(pct) === 0
                                          ? "zero_export"
                                          : "gst_standard"
                                        : prev.taxMode,
                                    taxLabel:
                                      prev.taxLabel === "Tax unconfirmed" ||
                                      /^GST\s+\d+(\.\d+)?%$/i.test(prev.taxLabel.trim())
                                        ? `GST ${pct}%`
                                        : prev.taxLabel,
                                    ratePct: pct,
                                  }))
                                }
                                className={`${styles.quickChip} ${
                                  active ? styles.quickChipActive : ""
                                }`}
                              >
                                {pct}%
                              </button>
                            );
                          })}
                        </div>
                        <div className={styles.inputShell}>
                          <input
                            id="tax-rate-input"
                            type="number"
                            min={0}
                            max={100}
                            step={0.01}
                            disabled={!canManageTax || !form.configured}
                            value={form.ratePct}
                            onChange={(e) =>
                              patchForm((prev) => ({ ...prev, ratePct: e.target.value }))
                            }
                            placeholder={form.configured ? "e.g. 18" : "Enable tax above"}
                            className={styles.textInputClean}
                          />
                          <span className={styles.inputAdornment}>%</span>
                        </div>
                      </div>

                      <div className={styles.fieldGroup}>
                        <div className={styles.fieldLabelRow}>
                          <label htmlFor="tax-label-input" className={styles.fieldLabel}>
                            Label Printed on Quotes
                          </label>
                          <span className={styles.fieldHint}>Shown to buyers</span>
                        </div>
                        <div className={styles.quickChipRow}>
                          {["GST 18%", "IGST 18%", "VAT 20%", "Sales Tax"].map((lbl) => (
                            <button
                              key={lbl}
                              type="button"
                              disabled={!canManageTax || !form.configured}
                              onClick={() =>
                                patchForm((prev) => ({ ...prev, taxLabel: lbl }))
                              }
                              className={`${styles.quickChip} ${
                                form.taxLabel.trim() === lbl ? styles.quickChipActive : ""
                              }`}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                        <div className={styles.inputShell}>
                          <input
                            id="tax-label-input"
                            type="text"
                            maxLength={120}
                            disabled={!canManageTax || !form.configured}
                            value={form.taxLabel}
                            onChange={(e) =>
                              patchForm((prev) => ({ ...prev, taxLabel: e.target.value }))
                            }
                            placeholder="e.g. GST 18%"
                            className={styles.textInputClean}
                          />
                        </div>
                      </div>

                      <div className={styles.fieldGroup}>
                        <div className={styles.fieldLabelRow}>
                          <label htmlFor="tax-currency-input" className={styles.fieldLabel}>
                            Default Currency
                          </label>
                          <span className={styles.fieldHint}>Optional fallback</span>
                        </div>
                        <div className={styles.quickChipRow}>
                          {QUICK_CURRENCIES.map((cur) => (
                            <button
                              key={cur.code}
                              type="button"
                              disabled={!canManageTax}
                              onClick={() =>
                                patchForm((prev) => ({ ...prev, defaultCurrency: cur.code }))
                              }
                              className={`${styles.quickChip} ${
                                form.defaultCurrency.trim().toUpperCase() === cur.code
                                  ? styles.quickChipActive
                                  : ""
                              }`}
                            >
                              {cur.code}
                            </button>
                          ))}
                          {form.defaultCurrency.trim() !== "" ? (
                            <button
                              type="button"
                              disabled={!canManageTax}
                              onClick={() =>
                                patchForm((prev) => ({ ...prev, defaultCurrency: "" }))
                              }
                              className={styles.quickChip}
                            >
                              Auto
                            </button>
                          ) : null}
                        </div>
                        <div className={styles.inputShell}>
                          <input
                            id="tax-currency-input"
                            type="text"
                            maxLength={8}
                            disabled={!canManageTax}
                            value={form.defaultCurrency}
                            onChange={(e) =>
                              patchForm((prev) => ({
                                ...prev,
                                defaultCurrency: e.target.value.toUpperCase(),
                              }))
                            }
                            placeholder="Auto from catalog (or e.g. INR)"
                            className={styles.textInputClean}
                            style={{ fontFamily: "var(--font-mono)" }}
                          />
                        </div>
                      </div>
                    </div>

                    <div className={styles.fieldGroup}>
                      <span className={styles.fieldLabel}>How Catalog Prices Include Tax</span>
                      <div className={styles.segmentedCardsRow}>
                        <button
                          type="button"
                          disabled={!canManageTax || !form.configured}
                          onClick={() =>
                            patchForm((prev) => ({ ...prev, taxInclusive: false }))
                          }
                          className={`${styles.segmentOptionCard} ${
                            !form.taxInclusive ? styles.segmentOptionActive : ""
                          }`}
                        >
                          <span className={styles.segmentTitle}>
                            <span>Tax-Exclusive (Added on top)</span>
                            {!form.taxInclusive ? <Check size={14} color="#7c45fa" /> : null}
                          </span>
                          <span className={styles.segmentSub}>
                            Most B2B catalogs: tax is added on top of unit prices.
                          </span>
                        </button>

                        <button
                          type="button"
                          disabled={!canManageTax || !form.configured}
                          onClick={() =>
                            patchForm((prev) => ({ ...prev, taxInclusive: true }))
                          }
                          className={`${styles.segmentOptionCard} ${
                            form.taxInclusive ? styles.segmentOptionActive : ""
                          }`}
                        >
                          <span className={styles.segmentTitle}>
                            <span>Tax-Inclusive (MRP style)</span>
                            {form.taxInclusive ? <Check size={14} color="#7c45fa" /> : null}
                          </span>
                          <span className={styles.segmentSub}>
                            Catalog prices already contain tax; quote breaks it out cleanly.
                          </span>
                        </button>
                      </div>
                    </div>
                  </section>

                  {/* Card 2: Quotation Approval Guardrails */}
                  <section className={styles.glassSectionCard} aria-label="Quotation sign-off guardrails">
                    <div className={styles.cardHeader}>
                      <span className={styles.cardIconBox} aria-hidden="true">
                        <ShieldCheck size={16} />
                      </span>
                      <div className={styles.sectionHeadingBlock}>
                        <h3 className={styles.sectionTitle}>Quote Approval &amp; Sign-Off Rules</h3>
                        <p className={styles.sectionSub}>
                          Decide when quotes can be issued immediately or need manager review first.
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={form.requireManagerApproval}
                      disabled={!canManageTax}
                      onClick={() =>
                        patchForm((prev) => ({
                          ...prev,
                          requireManagerApproval: !prev.requireManagerApproval,
                        }))
                      }
                      className={`${styles.switchCard} ${
                        form.requireManagerApproval ? styles.switchCardActive : ""
                      }`}
                    >
                      <span className={styles.switchMeta}>
                        <span className={styles.switchTitle}>
                          Always require manager sign-off before PDF export
                        </span>
                        <span className={styles.switchDesc}>
                          Every newly confirmed quote waits for an owner/admin approval regardless of amount.
                        </span>
                      </span>
                      <span
                        className={`${styles.switchTrack} ${
                          form.requireManagerApproval ? styles.switchTrackActive : ""
                        }`}
                      >
                        <span
                          className={`${styles.switchThumb} ${
                            form.requireManagerApproval ? styles.switchThumbActive : ""
                          }`}
                        />
                      </span>
                    </button>

                    <div className={styles.fieldGroup}>
                      <div className={styles.fieldLabelRow}>
                        <label htmlFor="approval-threshold-input" className={styles.fieldLabel}>
                          Or require manager sign-off above amount
                        </label>
                        <span className={styles.fieldHint}>
                          {form.requireManagerApproval ? "Always required above is ON" : "Optional"}
                        </span>
                      </div>
                      <div className={styles.quickChipRow}>
                        {QUICK_THRESHOLDS.map((item) => (
                          <button
                            key={item.label}
                            type="button"
                            disabled={!canManageTax || form.requireManagerApproval}
                            onClick={() =>
                              patchForm((prev) => ({ ...prev, approvalThreshold: item.value }))
                            }
                            className={`${styles.quickChip} ${
                              form.approvalThreshold.trim() === item.value
                                ? styles.quickChipActive
                                : ""
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                      <div className={styles.inputShell}>
                        <span className={styles.inputAdornment}>{previewCurrency}</span>
                        <input
                          id="approval-threshold-input"
                          type="text"
                          inputMode="decimal"
                          disabled={!canManageTax || form.requireManagerApproval}
                          value={form.approvalThreshold}
                          onChange={(e) =>
                            patchForm((prev) => ({ ...prev, approvalThreshold: e.target.value }))
                          }
                          placeholder={
                            form.requireManagerApproval
                              ? "Not needed when all quotes require sign-off"
                              : "Leave blank for no amount limit"
                          }
                          className={styles.textInputClean}
                          style={{ fontFamily: "var(--font-mono)" }}
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={form.enforceSeparation}
                      disabled={!canManageTax}
                      onClick={() =>
                        patchForm((prev) => ({
                          ...prev,
                          enforceSeparation: !prev.enforceSeparation,
                        }))
                      }
                      className={`${styles.switchCard} ${
                        form.enforceSeparation ? styles.switchCardActive : ""
                      }`}
                    >
                      <span className={styles.switchMeta}>
                        <span className={styles.switchTitle}>
                          Prevent creator from self-approving (Dual Control)
                        </span>
                        <span className={styles.switchDesc}>
                          A second teammate or owner must approve drafts when sign-off is triggered.
                        </span>
                      </span>
                      <span
                        className={`${styles.switchTrack} ${
                          form.enforceSeparation ? styles.switchTrackActive : ""
                        }`}
                      >
                        <span
                          className={`${styles.switchThumb} ${
                            form.enforceSeparation ? styles.switchThumbActive : ""
                          }`}
                        />
                      </span>
                    </button>
                  </section>
                </div>

                {/* Sticky Right Column: Instant Live Quotation Math Preview */}
                <aside className={styles.previewColumn} aria-label="Live quotation calculation preview">
                  <div className={styles.livePreviewCard}>
                    <div className={styles.cardHeader}>
                      <span className={styles.cardIconBox} aria-hidden="true">
                        <Receipt size={16} />
                      </span>
                      <div className={styles.sectionHeadingBlock}>
                        <span className={styles.sectionEyebrow}>Live Preview</span>
                        <h3 className={styles.sectionTitle}>How Quotes Will Calculate</h3>
                      </div>
                    </div>

                    <div className={styles.sampleQuoteSheet}>
                      <div className={styles.quoteSheetHeader}>
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "6px",
                            fontSize: "0.75rem",
                            fontWeight: 600,
                            color: "var(--text-primary)",
                          }}
                        >
                          <FileSpreadsheet size={13} aria-hidden="true" />
                          Sample Item ({previewCurrency})
                        </span>
                        <span className={styles.presetRatePill}>
                          {form.configured
                            ? form.taxInclusive
                              ? "Inclusive"
                              : "Exclusive"
                            : "Unconfirmed"}
                        </span>
                      </div>

                      <div className={styles.quoteSheetRow}>
                        <span>Catalog Price</span>
                        <span className={styles.quoteSheetMoney}>
                          {formatCurrencyAmount(sampleBase, previewCurrency)}
                        </span>
                      </div>

                      {validRate !== null && form.taxInclusive ? (
                        <div className={styles.quoteSheetRow}>
                          <span>Taxable Value</span>
                          <span className={styles.quoteSheetMoney}>
                            {formatCurrencyAmount(previewNet, previewCurrency)}
                          </span>
                        </div>
                      ) : null}

                      <div className={styles.quoteSheetRow}>
                        <span>
                          {validRate !== null
                            ? form.taxInclusive
                              ? `Included ${form.taxLabel.trim() || "Tax"} (${validRate}%)`
                              : `${form.taxLabel.trim() || "Tax"} (${validRate}%)`
                            : "Tax Status"}
                        </span>
                        <span className={styles.quoteSheetMoney}>
                          {validRate !== null
                            ? form.taxInclusive
                              ? formatCurrencyAmount(previewTax, previewCurrency)
                              : `+ ${formatCurrencyAmount(previewTax, previewCurrency)}`
                            : "Pending confirmation"}
                        </span>
                      </div>

                      <div className={styles.quoteSheetGrandRow}>
                        <span>{previewGrand !== null ? "Final Quote Total" : "Subtotal Only"}</span>
                        <span className={styles.quoteSheetGrandMoney}>
                          {formatCurrencyAmount(previewGrand ?? sampleBase, previewCurrency)}
                        </span>
                      </div>
                    </div>

                    <div className={styles.summaryChecklist}>
                      <div className={styles.summaryCheckRow}>
                        <CheckCircle2
                          size={14}
                          color={form.configured ? "#10b981" : "#f59e0b"}
                          style={{ marginTop: "2px", flexShrink: 0 }}
                          aria-hidden="true"
                        />
                        <span>
                          {form.configured
                            ? `Applies ${form.taxLabel || "tax"} (${form.ratePct || "0"}% ${form.taxInclusive ? "included in price" : "added on top"}) automatically.`
                            : "Tax stays explicitly marked as unconfirmed until verified."}
                        </span>
                      </div>
                      <div className={styles.summaryCheckRow}>
                        <CheckCircle2
                          size={14}
                          color="#8b5cf6"
                          style={{ marginTop: "2px", flexShrink: 0 }}
                          aria-hidden="true"
                        />
                        <span>
                          {form.requireManagerApproval
                            ? "All new quotations require manager approval."
                            : form.approvalThreshold.trim()
                              ? `Manager approval triggers above ${formatCurrencyAmount(form.approvalThreshold.trim(), previewCurrency)}.`
                              : "Quotes can generate final PDFs right after confirmation."}
                        </span>
                      </div>
                      <div className={styles.summaryCheckRow}>
                        <CheckCircle2
                          size={14}
                          color="#6366f1"
                          style={{ marginTop: "2px", flexShrink: 0 }}
                          aria-hidden="true"
                        />
                        <span>
                          {form.enforceSeparation
                            ? "Creator cannot self-approve their own quotation drafts."
                            : "Authorized reviewers may approve their own drafts."}
                        </span>
                      </div>
                    </div>

                    {settings ? (
                      <div
                        style={{
                          fontSize: "0.7rem",
                          color: "var(--text-tertiary)",
                          borderTop: "1px solid var(--border-subtle)",
                          paddingTop: "10px",
                          display: "flex",
                          justifyContent: "space-between",
                          gap: "8px",
                        }}
                      >
                        <span>Policy revision r{settings.revision}</span>
                        <span>
                          {settings.updatedAt
                            ? `Updated ${new Date(settings.updatedAt).toLocaleDateString("en-IN")}`
                            : "Default state"}
                        </span>
                      </div>
                    ) : null}

                    {canManageTax ? (
                      <motion.button
                        type="submit"
                        whileTap={{ scale: 0.98 }}
                        disabled={saving || (!isDirty && settings !== undefined)}
                        className={styles.savePrimaryBtn}
                        style={{ width: "100%", height: "40px" }}
                      >
                        <Save size={14} aria-hidden="true" />
                        <span>
                          {saving
                            ? "Saving Tax & GST Policy…"
                            : isDirty
                              ? "Save Tax & GST Policy"
                              : "Policy Up to Date"}
                        </span>
                      </motion.button>
                    ) : null}
                  </div>
                </aside>
              </form>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
