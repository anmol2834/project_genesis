"use client";

import * as React from "react";
import {
  AlertTriangle,
  Bell,
  Calendar,
  Check,
  Clock,
  ExternalLink,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import type { PresentationBlock } from "@/lib/conversations/api";

export type SchedulePresentationBlock = Extract<
  PresentationBlock,
  | { type: "schedule_receipt" }
  | { type: "schedule_proposal" }
  | { type: "schedule_agenda" }
  | { type: "schedule_clarification" }
  | { type: "schedule_conflict" }
>;

export interface ScheduleChatCardCallbacks {
  onOpenSchedule: (params?: { date?: string; eventId?: string; occurrenceKey?: string }) => void;
  onUndoEntry: (entryId: string, version: number) => Promise<void>;
  onAcceptProposal: (
    proposalId: string,
    revision: number,
    overrides?: { title?: string; localStartDate?: string; localStartTime?: string | null; allowConflictOverlap?: boolean }
  ) => Promise<void>;
  onDismissProposal: (proposalId: string, revision: number) => Promise<void>;
  onQuickReply: (text: string) => void;
  onSaveWithTime: (
    candidate: Extract<PresentationBlock, { type: "schedule_conflict" }>["candidate"],
    overrideTime: string | null,
    allowConflictOverlap: boolean
  ) => Promise<void>;
}

export function ScheduleChatBlocks({
  blocks,
  callbacks,
}: {
  blocks: readonly SchedulePresentationBlock[];
  callbacks: ScheduleChatCardCallbacks;
}) {
  return (
    <div className="mt-2.5 flex w-full max-w-full flex-col gap-2" data-testid="schedule-chat-blocks">
      {blocks.map((block, idx) => {
        if (block.type === "schedule_receipt") {
          return <ScheduleReceiptCard key={`rec-${block.entryId}-${idx}`} block={block} callbacks={callbacks} />;
        }
        if (block.type === "schedule_proposal") {
          return <ScheduleProposalCard key={`prop-${block.proposalId}-${idx}`} block={block} callbacks={callbacks} />;
        }
        if (block.type === "schedule_agenda") {
          return <ScheduleAgendaCard key={`ag-${idx}`} block={block} callbacks={callbacks} />;
        }
        if (block.type === "schedule_clarification") {
          return <ScheduleClarificationCard key={`clar-${idx}`} block={block} callbacks={callbacks} />;
        }
        if (block.type === "schedule_conflict") {
          return <ScheduleConflictCard key={`conf-${idx}`} block={block} callbacks={callbacks} />;
        }
        return null;
      })}
    </div>
  );
}

function ScheduleReceiptCard({
  block,
  callbacks,
}: {
  block: Extract<PresentationBlock, { type: "schedule_receipt" }>;
  callbacks: ScheduleChatCardCallbacks;
}) {
  const [busy, setBusy] = React.useState(false);
  const [undone, setUndone] = React.useState(block.action === "cancelled");

  const handleUndo = async () => {
    setBusy(true);
    try {
      await callbacks.onUndoEntry(block.entryId, block.version);
      setUndone(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="schedule-receipt-card"
      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3.5 shadow-[var(--shadow-xs)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-500/12 text-indigo-600 dark:text-indigo-400">
            {block.eventKind === "reminder" ? <Bell size={15} /> : <Calendar size={15} />}
          </span>
          <div>
            <div className="text-xs font-semibold text-[var(--text-primary)]">{block.title}</div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
              <Clock size={11} aria-hidden="true" />
              <span>{block.readableTime}</span>
              {block.reminderText ? (
                <>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400">
                    <Bell size={10} aria-hidden="true" />
                    {block.reminderText}
                  </span>
                </>
              ) : null}
            </div>
            {block.sourceLocator ? (
              <div className="mt-1 font-mono text-[10px] text-[var(--text-tertiary)]">
                Source: {block.sourceLocator}
              </div>
            ) : null}
          </div>
        </div>

        <span
          className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
            undone
              ? "bg-muted text-muted-foreground"
              : "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
          }`}
        >
          {undone ? "Cancelled" : block.action === "rescheduled" ? "Rescheduled" : "Saved"}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-2.5">
        <button
          type="button"
          onClick={() =>
            callbacks.onOpenSchedule({
              date: block.localStartDate,
              eventId: block.entryId,
              occurrenceKey: block.occurrenceKey,
            })
          }
          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-sheet-muted)]"
        >
          <Calendar size={11} aria-hidden="true" />
          <span>View schedule</span>
        </button>

        {block.meetingLink ? (
          <a
            href={block.meetingLink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-default)] px-2.5 text-[11px] font-semibold text-indigo-600 hover:bg-[var(--surface-sheet-muted)] dark:text-indigo-400"
          >
            <ExternalLink size={11} aria-hidden="true" />
            <span>Open link</span>
          </a>
        ) : null}

        {block.canUndo && !undone ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleUndo()}
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:border-red-400 hover:text-red-500 disabled:opacity-50"
          >
            <RotateCcw size={11} aria-hidden="true" />
            <span>{busy ? "Undoing…" : "Undo"}</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

function ScheduleProposalCard({
  block,
  callbacks,
}: {
  block: Extract<PresentationBlock, { type: "schedule_proposal" }>;
  callbacks: ScheduleChatCardCallbacks;
}) {
  const [status, setStatus] = React.useState<"pending" | "accepted" | "dismissed">(
    block.state === "accepted" ? "accepted" : block.state === "dismissed" ? "dismissed" : "pending"
  );
  const [editing, setEditing] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [title, setTitle] = React.useState(block.candidate.title);
  const [dateVal, setDateVal] = React.useState(block.candidate.localStartDate ?? "");
  const [timeVal, setTimeVal] = React.useState(block.candidate.localStartTime ?? "");

  const handleAccept = async () => {
    setBusy(true);
    try {
      await callbacks.onAcceptProposal(
        block.proposalId,
        block.revision,
        editing
          ? {
              title: title.trim() || block.candidate.title,
              localStartDate: dateVal || undefined,
              localStartTime: timeVal || null,
            }
          : undefined
      );
      setStatus("accepted");
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  const handleDismiss = async () => {
    setBusy(true);
    try {
      await callbacks.onDismissProposal(block.proposalId, block.revision);
      setStatus("dismissed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="schedule-proposal-card"
      className="rounded-2xl border border-indigo-400/40 bg-[var(--surface-card)] p-3.5 shadow-[var(--shadow-xs)]"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2">
          <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/12 text-indigo-600 dark:text-indigo-400">
            <Sparkles size={13} aria-hidden="true" />
          </span>
          <div>
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              {block.candidate.title}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
              {block.readableTime ?? block.candidate.localStartDate ?? "Choose date/time"}
              {block.sourceRef?.sourceLocator ? ` · ${block.sourceRef.sourceLocator}` : ""}
            </div>
          </div>
        </div>
        <span className="rounded-full bg-indigo-500/12 px-2 py-0.5 text-[10px] font-semibold text-indigo-600 dark:text-indigo-400">
          {status === "accepted" ? "Added" : status === "dismissed" ? "Dismissed" : "Suggestion"}
        </span>
      </div>

      {editing && status === "pending" ? (
        <div className="mt-2.5 grid grid-cols-1 gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-sheet-muted)] p-2.5 sm:grid-cols-3">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Title"
            className="h-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2 text-xs text-[var(--text-primary)]"
          />
          <input
            type="date"
            value={dateVal}
            onChange={(e) => setDateVal(e.target.value)}
            className="h-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2 text-xs text-[var(--text-primary)]"
          />
          <input
            type="time"
            value={timeVal}
            onChange={(e) => setTimeVal(e.target.value)}
            className="h-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2 text-xs text-[var(--text-primary)]"
          />
        </div>
      ) : null}

      {status === "pending" ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleAccept()}
            data-testid="schedule-proposal-accept-btn"
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-indigo-600 px-3 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            <Check size={12} aria-hidden="true" />
            <span>{editing ? "Save & Add" : block.candidate.eventKind === "deadline" || block.candidate.eventKind === "dispatch" ? "Add deadline" : "Add"}</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => setEditing((v) => !v)}
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-sheet-muted)]"
          >
            <span>{editing ? "Cancel edit" : "Edit"}</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleDismiss()}
            data-testid="schedule-proposal-dismiss-btn"
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 text-[11px] font-semibold text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
          >
            <X size={11} aria-hidden="true" />
            <span>Dismiss</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ScheduleAgendaCard({
  block,
  callbacks,
}: {
  block: Extract<PresentationBlock, { type: "schedule_agenda" }>;
  callbacks: ScheduleChatCardCallbacks;
}) {
  return (
    <div
      data-testid="schedule-agenda-card"
      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3.5 shadow-[var(--shadow-xs)]"
    >
      <div className="flex items-center justify-between gap-2 pb-2">
        <span className="text-xs font-semibold text-[var(--text-primary)]">{block.title}</span>
        <span className="font-mono text-[10px] text-[var(--text-tertiary)]">{block.timezone}</span>
      </div>
      {block.items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-3 text-center text-xs text-[var(--text-tertiary)]">
          No events scheduled for {block.dateLabel}.
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {block.items.map((it) => (
            <button
              key={`${it.entryId}-${it.occurrenceKey}`}
              type="button"
              onClick={() =>
                callbacks.onOpenSchedule({
                  date: it.localStartDate,
                  eventId: it.entryId,
                  occurrenceKey: it.occurrenceKey,
                })
              }
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-sheet-muted)] px-3 py-2 text-left transition-colors hover:border-indigo-400"
            >
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-[var(--text-primary)]">{it.title}</div>
                <div className="text-[11px] text-[var(--text-secondary)]">{it.readableTime}</div>
              </div>
              {it.reminderEnabled ? (
                <Bell size={12} className="shrink-0 text-indigo-500" aria-hidden="true" />
              ) : null}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ScheduleClarificationCard({
  block,
  callbacks,
}: {
  block: Extract<PresentationBlock, { type: "schedule_clarification" }>;
  callbacks: ScheduleChatCardCallbacks;
}) {
  const [timeInput, setTimeInput] = React.useState("15:30");

  return (
    <div
      data-testid="schedule-clarification-card"
      className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3.5 shadow-[var(--shadow-xs)]"
    >
      {block.preservedTitle || block.preservedDate ? (
        <div className="mb-2 text-[11px] text-[var(--text-tertiary)]">
          Saved details: {[block.preservedTitle, block.preservedDate].filter(Boolean).join(" · ")}
        </div>
      ) : null}

      {block.options && block.options.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {block.options.map((opt) => (
            <button
              key={opt}
              type="button"
              onClick={() => callbacks.onQuickReply(opt)}
              className="inline-flex h-7 cursor-pointer items-center rounded-lg border border-[var(--border-default)] bg-[var(--surface-sheet-muted)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-indigo-500"
            >
              {opt}
            </button>
          ))}
        </div>
      ) : block.missingFields.includes("time") ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (timeInput) callbacks.onQuickReply(timeInput);
          }}
          className="flex flex-wrap items-center gap-2"
        >
          <input
            type="time"
            value={timeInput}
            onChange={(e) => setTimeInput(e.target.value)}
            className="h-8 rounded-lg border border-[var(--border-default)] bg-[var(--surface-sheet-muted)] px-2.5 text-xs text-[var(--text-primary)]"
          />
          <button
            type="submit"
            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg bg-indigo-600 px-3 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            <Check size={12} aria-hidden="true" />
            <span>Confirm time</span>
          </button>
        </form>
      ) : null}
    </div>
  );
}

function ScheduleConflictCard({
  block,
  callbacks,
}: {
  block: Extract<PresentationBlock, { type: "schedule_conflict" }>;
  callbacks: ScheduleChatCardCallbacks;
}) {
  const [busy, setBusy] = React.useState(false);

  const pickSlot = async (startTime: string | null, allowOverlap: boolean) => {
    setBusy(true);
    try {
      await callbacks.onSaveWithTime(block.candidate, startTime, allowOverlap);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="schedule-conflict-card"
      className="rounded-2xl border border-amber-400/50 bg-[var(--surface-card)] p-3.5 shadow-[var(--shadow-xs)]"
    >
      <div className="flex items-start gap-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
        <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span>Time conflict detected for &ldquo;{block.candidate.title}&rdquo;</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {block.freeSlots.slice(0, 4).map((slot) => (
          <button
            key={slot.startAt}
            type="button"
            disabled={busy}
            onClick={() => void pickSlot(slot.startTime, false)}
            className="inline-flex h-7 cursor-pointer items-center rounded-lg border border-[var(--border-default)] bg-[var(--surface-sheet-muted)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:border-indigo-500 disabled:opacity-50"
          >
            {slot.startTime}–{slot.endTime}
          </button>
        ))}
        <button
          type="button"
          disabled={busy}
          onClick={() => void pickSlot(block.candidate.localStartTime, true)}
          className="inline-flex h-7 cursor-pointer items-center rounded-lg border border-amber-400/60 px-2.5 text-[11px] font-semibold text-amber-700 hover:bg-amber-500/10 dark:text-amber-300 disabled:opacity-50"
        >
          Keep overlapping slot
        </button>
      </div>
    </div>
  );
}
