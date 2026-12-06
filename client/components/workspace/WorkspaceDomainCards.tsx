"use client";

import * as React from "react";
import { motion } from "motion/react";
import {
  AlarmClock,
  Calendar,
  Check,
  Copy,
  FileSpreadsheet,
  Mail,
  Send,
  Truck,
} from "lucide-react";
import {
  formatInr,
  type FormattedEmailDraft,
  type ProductLookupMatch,
  type ScheduleReminderItem,
} from "./workspace-data";

export function ProductLookupCards({
  matches,
  onCreateDraftFromProduct,
  onDraftProductEmail,
}: {
  matches: readonly ProductLookupMatch[];
  onCreateDraftFromProduct: (product: ProductLookupMatch) => void;
  onDraftProductEmail: (product: ProductLookupMatch) => void;
}) {
  return (
    <div className="flex w-full max-w-[600px] flex-col gap-2.5">
      {matches.map((item) => (
        <motion.div
          key={item.sku}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 shadow-[var(--shadow-sm)]"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className="rounded-md bg-[var(--selected-violet-bg)] px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--selected-violet-fg)]">
                  {item.sku}
                </span>
                <span className="rounded-full border border-[var(--quote-approved-border)] bg-[var(--quote-approved-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--quote-approved-fg)]">
                  {item.stockStatus}
                </span>
              </div>
              <h4 className="mt-1.5 text-sm font-semibold text-[var(--text-primary)]">
                {item.productName}
              </h4>
            </div>

            <div className="text-right">
              <div className="font-mono text-base font-bold text-[var(--text-primary)]">
                {formatInr(item.unitPriceInr)}
              </div>
              <div className="font-mono text-[10px] text-[var(--text-tertiary)]">
                HSN {item.hsnCode} · per unit
              </div>
            </div>
          </div>

          <p className="mt-2 rounded-lg bg-[var(--surface-sheet-muted)] px-3 py-2 text-xs text-[var(--text-secondary)]">
            {item.specs}
          </p>

          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-[var(--evidence-fg)]">
              <FileSpreadsheet size={12} aria-hidden="true" />
              <span>
                {item.excelSource} ({item.matchedFromRows})
              </span>
            </span>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onDraftProductEmail(item)}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-sheet-muted)]"
              >
                <Mail size={11} aria-hidden="true" />
                <span>Email specs</span>
              </button>
              <button
                type="button"
                onClick={() => onCreateDraftFromProduct(item)}
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--surface-pill-neutral)] px-2.5 text-[11px] font-semibold text-[var(--surface-pill-neutral-fg)] hover:opacity-90"
              >
                <span>Build Draft Quote</span>
              </button>
            </div>
          </div>
        </motion.div>
      ))}
    </div>
  );
}

export function FormattedEmailCard({
  draft,
  onCopyEmail,
  onSendViaIntegration,
}: {
  draft: FormattedEmailDraft;
  onCopyEmail: (text: string) => void;
  onSendViaIntegration: (draft: FormattedEmailDraft) => void;
}) {
  const [copied, setCopied] = React.useState(false);

  const plainText = `To: ${draft.to}\nSubject: ${draft.subject}\n\n${draft.bodyLines.join("\n\n")}`;

  const handleCopy = () => {
    onCopyEmail(plainText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="w-full max-w-[600px] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-sm)]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-sheet-muted)] px-4 py-2.5">
        <span className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
          <Mail
            size={13}
            className="text-[var(--selected-violet-accent)]"
            aria-hidden="true"
          />
          <span>Formatted Email Draft</span>
        </span>
        <span className="rounded-full bg-[var(--selected-violet-bg)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--selected-violet-fg)]">
          {draft.toneLabel}
        </span>
      </div>

      <div className="flex flex-col gap-1 border-b border-[var(--border-subtle)] px-4 py-2 text-xs">
        <div>
          <span className="font-semibold text-[var(--text-tertiary)]">To:</span>{" "}
          <span className="font-mono text-[var(--text-primary)]">{draft.to}</span>
        </div>
        <div>
          <span className="font-semibold text-[var(--text-tertiary)]">
            Subject:
          </span>{" "}
          <span className="font-semibold text-[var(--text-primary)]">
            {draft.subject}
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-2 px-4 py-3 text-xs leading-relaxed whitespace-pre-line text-[var(--text-secondary)]">
        {draft.bodyLines.map((line, i) => (
          <p key={i} className="m-0">
            {line}
          </p>
        ))}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-sheet-muted)] px-4 py-2.5">
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-sheet-header)]"
        >
          {copied ? (
            <>
              <Check size={12} className="text-emerald-600" aria-hidden="true" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy size={12} aria-hidden="true" />
              <span>Copy Email</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => onSendViaIntegration(draft)}
          className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-[var(--surface-pill-neutral)] px-3 text-[11px] font-semibold text-[var(--surface-pill-neutral-fg)] hover:opacity-90"
        >
          <Send size={11} aria-hidden="true" />
          <span>Queue via Gmail</span>
        </button>
      </div>
    </motion.div>
  );
}

export function ScheduleReminderCard({
  schedule,
  onToggleAlarmChannel,
}: {
  schedule: ScheduleReminderItem;
  onToggleAlarmChannel: (
    scheduleId: string,
    channel: keyof ScheduleReminderItem["alarms"]
  ) => void;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="w-full max-w-[600px] rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 shadow-[var(--shadow-sm)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--selected-violet-bg)] text-[var(--selected-violet-fg)]">
            {schedule.kind === "Shipping" ? (
              <Truck size={15} aria-hidden="true" />
            ) : schedule.kind === "Follow-up" ? (
              <AlarmClock size={15} aria-hidden="true" />
            ) : (
              <Calendar size={15} aria-hidden="true" />
            )}
          </span>
          <div>
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              {schedule.title}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">
              {schedule.dateTimeLabel} · {schedule.participantOrClient}
            </div>
          </div>
        </div>

        <span className="rounded-full border border-[var(--quote-approved-border)] bg-[var(--quote-approved-bg)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--quote-approved-fg)]">
          {schedule.status}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-3">
        <span className="mr-1 text-[11px] font-medium text-[var(--text-tertiary)]">
          Reminders:
        </span>

        {(
          [
            { key: "googleCalendar", label: "Google Calendar", icon: Calendar },
            { key: "clockAlarm", label: "Clock Alarm", icon: AlarmClock },
            { key: "emailReminder", label: "Email Alert", icon: Mail },
          ] as const
        ).map((ch) => {
          const enabled = schedule.alarms[ch.key];
          const IconComp = ch.icon;
          return (
            <button
              key={ch.key}
              type="button"
              onClick={() => onToggleAlarmChannel(schedule.id, ch.key)}
              aria-pressed={enabled}
              className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-semibold transition-colors ${
                enabled
                  ? "border-[var(--selected-violet-border)] bg-[var(--selected-violet-bg)] text-[var(--selected-violet-fg)]"
                  : "border-[var(--border-subtle)] bg-[var(--surface-sheet-muted)] text-[var(--text-tertiary)]"
              }`}
            >
              <IconComp size={11} aria-hidden="true" />
              <span>{ch.label}</span>
            </button>
          );
        })}
      </div>
    </motion.div>
  );
}
