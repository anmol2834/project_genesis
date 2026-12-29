"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowRight,
  BellRing,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Layers,
  PencilLine,
  Search,
  Sparkles,
  Truck,
} from "lucide-react";
import styles from "./UseCasesSection.module.scss";

interface UseCasesSectionProps {
  onExploreDraft: () => void;
}

type VisualTaskId = "quote" | "search" | "rfq" | "schedule";

interface TaskTabDef {
  id: VisualTaskId;
  label: string;
  prompt: string;
  sourceLabel: string;
  icon: React.ComponentType<{ size?: number; "aria-hidden"?: boolean }>;
}

const VISUAL_TASKS: readonly TaskTabDef[] = [
  {
    id: "quote",
    label: "Quotations",
    prompt: "Quote 10× DAHD0061 & 8× DAST0015 for Sunrise Hospitality",
    sourceLabel: "Live Draft · r2",
    icon: FileText,
  },
  {
    id: "search",
    label: "Catalog & Prices",
    prompt: "High-speed SS304 hand dryers under ₹15,000 in stock",
    sourceLabel: "Catalog.xlsx",
    icon: Search,
  },
  {
    id: "rfq",
    label: "Bulk RFQs",
    prompt: "Decode 3 attached RFQ files & match catalog prices",
    sourceLabel: "3 Files · 50 Lines",
    icon: Layers,
  },
  {
    id: "schedule",
    label: "Schedules",
    prompt: "Remind me tomorrow at 11 AM for Sunrise dispatch follow-up",
    sourceLabel: "Schedule Sync",
    icon: Calendar,
  },
];

const CATALOG_ROWS = [
  {
    id: "r1",
    rowNum: "42",
    sku: "DAHD0061",
    name: "Slimmest High-Speed Hand Dryer SS304",
    price: "₹11,855",
    stock: "48 in stock",
    cell: "C42",
  },
  {
    id: "r2",
    rowNum: "58",
    sku: "DAHD0080",
    name: "304 Stainless Steel Jet Hand Dryer",
    price: "₹12,640",
    stock: "22 in stock",
    cell: "C58",
  },
  {
    id: "r3",
    rowNum: "71",
    sku: "DAHD0032",
    name: "Compact Automatic Hand Dryer",
    price: "₹10,900",
    stock: "65 in stock",
    cell: "C71",
  },
] as const;

const RFQ_MATCH_ROWS = [
  { code: "DAHD0061", qty: "25", rate: "₹11,855", status: "verified" as const },
  { code: "DSDR0140", qty: "40", rate: "₹1,050", status: "verified" as const },
  { code: "DAST0016-RG", qty: "12", rate: "₹17,800", status: "verified" as const },
  { code: "Custom 1100ml", qty: "8", rate: "Ask price", status: "review" as const },
];

const WEEK_STRIP = [
  { day: "Mon", num: "28", active: false },
  { day: "Tue", num: "29", active: false },
  { day: "Wed", num: "30", active: true },
  { day: "Thu", num: "31", active: false },
  { day: "Fri", num: "01", active: false },
] as const;

function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

export function UseCasesSection({ onExploreDraft }: UseCasesSectionProps) {
  const [activeTask, setActiveTask] = React.useState<VisualTaskId>("quote");
  const [applyDiscount, setApplyDiscount] = React.useState(true);
  const [applyGst, setApplyGst] = React.useState(true);
  const [selectedCatalogId, setSelectedCatalogId] = React.useState<string>("r1");
  const [proposalAccepted, setProposalAccepted] = React.useState(false);

  const currentTask =
    VISUAL_TASKS.find((t) => t.id === activeTask) ?? VISUAL_TASKS[0];
  const selectedRow =
    CATALOG_ROWS.find((r) => r.id === selectedCatalogId) ?? CATALOG_ROWS[0];

  // Live deterministic quote visual math
  const subtotal = 10 * 11855 + 8 * 12790; // ₹2,20,870
  const discountAmt = applyDiscount ? subtotal * 0.1 : 0;
  const netBeforeTax = subtotal - discountAmt;
  const gstAmt = applyGst ? netBeforeTax * 0.18 : 0;
  const grandTotal = netBeforeTax + gstAmt;

  const handleExploreClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    onExploreDraft();
    const target = document.getElementById("features");
    if (target) {
      const reduced = window.matchMedia(
        "(prefers-reduced-motion: reduce)"
      ).matches;
      target.scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
      window.history.replaceState(null, "", "#features");
    }
  };

  return (
    <section
      id="use-cases"
      className={styles.sectionRoot}
      aria-labelledby="use-cases-heading"
    >
      <div className={styles.container}>
        {/* Minimal, Punchy Header */}
        <header className={styles.sectionHeader}>
          <span className={styles.eyebrowPill}>
            <Sparkles size={12} aria-hidden="true" />
            <span>Live Workspace Capabilities</span>
          </span>
          <h2 id="use-cases-heading" className={styles.sectionTitle}>
            What you can ask proxipilot
          </h2>
        </header>

        {/* Horizontal 4-Mode Visual Dock */}
        <div
          className={styles.modeDock}
          role="tablist"
          aria-label="ProxiPilot workspace capabilities"
        >
          {VISUAL_TASKS.map((task) => {
            const Icon = task.icon;
            const isActive = activeTask === task.id;
            return (
              <button
                key={task.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveTask(task.id)}
                className={`${styles.modeTab} ${
                  isActive ? styles.modeTabActive : ""
                }`}
              >
                <span className={styles.modeTabIcon}>
                  <Icon size={16} aria-hidden={true} />
                </span>
                <span className={styles.modeTabLabel}>{task.label}</span>
              </button>
            );
          })}
        </div>

        {/* Visual Showcase Stage */}
        <div
          className={styles.visualCanvas}
          role="tabpanel"
          aria-label={`${currentTask.label} visual preview`}
        >
          <div className={styles.canvasGlowTop} aria-hidden="true" />
          <div className={styles.canvasGlowBottom} aria-hidden="true" />

          {/* Floating Prompt Strip */}
          <div className={styles.promptBar}>
            <span className={styles.promptBadge}>Prompt</span>
            <p className={styles.promptText}>
              &ldquo;{currentTask.prompt}&rdquo;
            </p>
            <span className={styles.sourcePill}>
              <CheckCircle2 size={12} aria-hidden="true" />
              <span>{currentTask.sourceLabel}</span>
            </span>
          </div>

          <AnimatePresence mode="wait">
            {/* 1. QUOTATIONS VISUAL: Interactive Live A4 Preview + Instant Modifiers */}
            {activeTask === "quote" ? (
              <motion.div
                key="quote"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.22 }}
                className={styles.quoteVisualGrid}
              >
                {/* Left: Mini Live Quotation Document */}
                <div className={styles.quotePaper}>
                  <div className={styles.quotePaperHead}>
                    <div className={styles.brandChipRow}>
                      <span className={styles.brandMiniSquare}>PP</span>
                      <div>
                        <div className={styles.quoteDocTitle}>QUOTATION</div>
                        <div className={styles.quoteDocMeta}>
                          QT-4092 · Sunrise Hospitality
                        </div>
                      </div>
                    </div>
                    <span className={styles.revPill}>r2 · Live</span>
                  </div>

                  <div className={styles.quoteTable}>
                    <div className={styles.quoteTableHead}>
                      <span>Item</span>
                      <span>Qty</span>
                      <span>Total</span>
                    </div>
                    <div className={styles.quoteTableRow}>
                      <span className={styles.skuCell}>
                        <strong>DAHD0061</strong>
                        <small>SS304 Hand Dryer</small>
                      </span>
                      <span className={styles.monoNum}>10</span>
                      <span className={styles.monoNum}>₹1,18,550</span>
                    </div>
                    <div className={styles.quoteTableRow}>
                      <span className={styles.skuCell}>
                        <strong>DAST0015</strong>
                        <small>Sensor Tap Long Body</small>
                      </span>
                      <span className={styles.monoNum}>8</span>
                      <span className={styles.monoNum}>₹1,02,320</span>
                    </div>
                  </div>

                  <div className={styles.quoteTotalsBox}>
                    {applyDiscount ? (
                      <div className={styles.totalLineMuted}>
                        <span>Discount (10%)</span>
                        <span className={styles.monoNum}>
                          −{formatInr(discountAmt)}
                        </span>
                      </div>
                    ) : null}
                    {applyGst ? (
                      <div className={styles.totalLineMuted}>
                        <span>GST (18%)</span>
                        <span className={styles.monoNum}>
                          +{formatInr(gstAmt)}
                        </span>
                      </div>
                    ) : null}
                    <div className={styles.totalLineGrand}>
                      <span>Grand Total</span>
                      <span className={styles.grandValue}>
                        {formatInr(grandTotal)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Right: Live Interactive Controls & PDF Action */}
                <div className={styles.sideControlsCol}>
                  <div className={styles.controlTile}>
                    <span className={styles.controlTileLabel}>
                      Live Chat Modifiers
                    </span>
                    <div className={styles.toggleRow}>
                      <button
                        type="button"
                        aria-pressed={applyDiscount}
                        onClick={() => setApplyDiscount((v) => !v)}
                        className={`${styles.modChip} ${
                          applyDiscount ? styles.modChipOn : ""
                        }`}
                      >
                        <Check size={12} aria-hidden="true" />
                        <span>10% Discount</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={applyGst}
                        onClick={() => setApplyGst((v) => !v)}
                        className={`${styles.modChip} ${
                          applyGst ? styles.modChipOn : ""
                        }`}
                      >
                        <Check size={12} aria-hidden="true" />
                        <span>18% GST</span>
                      </button>
                    </div>
                  </div>

                  <div className={styles.controlTile}>
                    <span className={styles.controlTileLabel}>
                      Direct Actions
                    </span>
                    <div className={styles.actionPillRow}>
                      <span className={styles.actionChipGhost}>
                        <PencilLine size={13} aria-hidden="true" />
                        <span>Click-to-Edit Preview</span>
                      </span>
                      <button
                        type="button"
                        onClick={handleExploreClick}
                        className={styles.actionChipPrimary}
                      >
                        <Download size={13} aria-hidden="true" />
                        <span>Confirm PDF</span>
                        <ArrowRight size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>
              </motion.div>
            ) : null}

            {/* 2. CATALOG & PRICES VISUAL: Interactive Spreadsheet-to-Verified-Card */}
            {activeTask === "search" ? (
              <motion.div
                key="search"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.22 }}
                className={styles.searchVisualGrid}
              >
                {/* Mini Interactive Spreadsheet */}
                <div className={styles.sheetCard}>
                  <div className={styles.sheetTopBar}>
                    <FileSpreadsheet size={14} aria-hidden="true" />
                    <span>Product_Catalog.xlsx</span>
                    <span className={styles.sheetLiveDot}>Indexed</span>
                  </div>
                  <div className={styles.sheetRows}>
                    {CATALOG_ROWS.map((row) => {
                      const active = row.id === selectedCatalogId;
                      return (
                        <button
                          key={row.id}
                          type="button"
                          onClick={() => setSelectedCatalogId(row.id)}
                          className={`${styles.sheetRowBtn} ${
                            active ? styles.sheetRowBtnActive : ""
                          }`}
                        >
                          <span className={styles.rowNumTag}>
                            {row.rowNum}
                          </span>
                          <span className={styles.rowSku}>{row.sku}</span>
                          <span className={styles.rowName}>{row.name}</span>
                          <span className={styles.rowPrice}>{row.price}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Verified Result Spotlight */}
                <div className={styles.verifiedCard}>
                  <div className={styles.verifiedTop}>
                    <span className={styles.verifiedSkuPill}>
                      {selectedRow.sku}
                    </span>
                    <span className={styles.cellProofPill}>
                      Cell {selectedRow.cell}
                    </span>
                  </div>
                  <div className={styles.verifiedTitle}>{selectedRow.name}</div>
                  <div className={styles.verifiedPriceRow}>
                    <span className={styles.verifiedBigPrice}>
                      {selectedRow.price}
                    </span>
                    <span className={styles.stockOkPill}>
                      <span className={styles.greenDot} aria-hidden="true" />
                      <span>{selectedRow.stock}</span>
                    </span>
                  </div>
                </div>
              </motion.div>
            ) : null}

            {/* 3. BULK RFQs VISUAL: Multi-File Intake -> Auto-Match Ledger */}
            {activeTask === "rfq" ? (
              <motion.div
                key="rfq"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.22 }}
                className={styles.rfqVisualGrid}
              >
                {/* Left: Stacked Files + Progress Bar */}
                <div className={styles.rfqIntakeCol}>
                  <div className={styles.fileChipStack}>
                    <span className={styles.fileChip}>
                      <FileSpreadsheet size={13} aria-hidden="true" />
                      <span>Tender_BOQ.xlsx</span>
                    </span>
                    <span className={styles.fileChip}>
                      <FileText size={13} aria-hidden="true" />
                      <span>Client_RFQ.pdf</span>
                    </span>
                    <span className={styles.fileChip}>
                      <Sparkles size={13} aria-hidden="true" />
                      <span>Scanned_PO.jpg (OCR)</span>
                    </span>
                  </div>

                  <div className={styles.matchMeterCard}>
                    <div className={styles.matchMeterTop}>
                      <span>Auto-Matched</span>
                      <strong>48 / 50</strong>
                    </div>
                    <div className={styles.matchTrack}>
                      <div className={styles.matchFill} style={{ width: "96%" }} />
                    </div>
                    <div className={styles.rfqActionChips}>
                      <span className={styles.actionChipGhost}>
                        <Download size={12} aria-hidden="true" />
                        <span>Export CSV</span>
                      </span>
                      <span className={styles.actionChipPrimaryStatic}>
                        <span>Create Quote</span>
                      </span>
                    </div>
                  </div>
                </div>

                {/* Right: Matched Lines Visual Strip */}
                <div className={styles.rfqLedgerBox}>
                  {RFQ_MATCH_ROWS.map((item) => (
                    <div key={item.code} className={styles.rfqLineRow}>
                      <span className={styles.rfqCode}>{item.code}</span>
                      <span className={styles.rfqQty}>×{item.qty}</span>
                      <span className={styles.rfqRate}>{item.rate}</span>
                      <span
                        className={
                          item.status === "verified"
                            ? styles.rfqStatusOk
                            : styles.rfqStatusWarn
                        }
                      >
                        {item.status === "verified" ? "Matched" : "Add Price"}
                      </span>
                    </div>
                  ))}
                </div>
              </motion.div>
            ) : null}

            {/* 4. SCHEDULES VISUAL: Mini Calendar Strip + Saved Reminder + PO Proposal */}
            {activeTask === "schedule" ? (
              <motion.div
                key="schedule"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.22 }}
                className={styles.scheduleVisualGrid}
              >
                {/* Left: 5-Day Mini Calendar + Saved Event */}
                <div className={styles.calVisualCard}>
                  <div className={styles.weekStrip}>
                    {WEEK_STRIP.map((d) => (
                      <div
                        key={d.day}
                        className={`${styles.dayTile} ${
                          d.active ? styles.dayTileActive : ""
                        }`}
                      >
                        <span>{d.day}</span>
                        <strong>{d.num}</strong>
                      </div>
                    ))}
                  </div>

                  <div className={styles.savedEventCard}>
                    <span className={styles.eventIconBox}>
                      <Truck size={15} aria-hidden="true" />
                    </span>
                    <div className={styles.eventTextCol}>
                      <strong>Sunrise Dispatch Follow-Up</strong>
                      <span className={styles.eventTimeRow}>
                        <Clock size={11} aria-hidden="true" />
                        <span>Wed · 11:00 AM · Reminder On</span>
                      </span>
                    </div>
                    <span className={styles.savedTag}>Saved</span>
                  </div>
                </div>

                {/* Right: Auto-Detected PO Commitment Proposal */}
                <div className={styles.proposalVisualCard}>
                  <div className={styles.proposalTop}>
                    <BellRing size={14} aria-hidden="true" />
                    <span>Detected from PO</span>
                  </div>
                  <div className={styles.proposalTitle}>
                    Delivery Deadline · Fri 4:00 PM
                  </div>
                  <button
                    type="button"
                    onClick={() => setProposalAccepted((v) => !v)}
                    className={
                      proposalAccepted
                        ? styles.proposalAcceptedBtn
                        : styles.proposalAcceptBtn
                    }
                  >
                    <Check size={13} aria-hidden="true" />
                    <span>
                      {proposalAccepted ? "Added to Calendar" : "Accept Reminder"}
                    </span>
                  </button>
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </div>
    </section>
  );
}
