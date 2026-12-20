/**
 * Clean bridge between ConversationService and SchedulesService.
 *
 * Responsibilities:
 *  - Executes read-only schedule queries (`list`, `find_free_time`) outside write locks.
 *  - Executes schedule mutations (`create`, `reschedule`, `cancel`, `complete`, `snooze`,
 *    `accept_proposal`, `dismiss_proposal`, `document_extract`) inside ConversationService's
 *    guarded final transaction so a cancelled turn rolls back any tentative write atomically!
 *  - Evaluates proactive document milestone proposals using `extractDocumentMilestones`.
 *  - Formats concise, truthful replies in English, Hindi, or Hinglish that only describe
 *    persisted effects (never claiming external invite acceptance or room booking).
 */
import { Inject, Injectable } from '@nestjs/common';
import type { Tx } from '../../knowledge/knowledge.db.js';
import type {
  AnswerLanguage,
  PresentationBlock,
} from '../../conversations/dto/conversation.contracts.js';
import {
  DEFAULT_SCHEDULE_TIMEZONE,
  formatIsoDate,
  formatReadableRange,
  formatShortHumanDate,
  formatTime12h,
  localDateTimeToUtc,
  utcToZonedParts,
} from '../domain/time-resolver.js';
import { extractDocumentMilestones } from '../domain/document-milestones.js';
import type { ActiveScheduleContext, SchedulePlan } from '../domain/schedule-planner.js';
import {
  isScheduleChatWritesEnabled,
  isScheduleProactiveShadowMode,
  isScheduleProactiveSuggestionsEnabled,
  type ScheduleConflictView,
  type ScheduleOccurrenceView,
  type ScheduleProposalCandidate,
} from '../dto/schedule.contracts.js';
import { SchedulesService, type ScheduleActorContext } from './schedules.service.js';

export interface ScheduleChatExecutionResult {
  answerText: string;
  blocks: PresentationBlock[];
  nextScheduleFocus: ActiveScheduleContext | null;
  committedEntryId: string | null;
}

function formatReminderTimeOnly(iso: string | null, timeZone: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = utcToZonedParts(d, timeZone);
  return formatTime12h(p.hour, p.minute);
}

function formatCommittedReply(
  entry: ScheduleOccurrenceView,
  nextReminderAt: string | null,
  omittedPastDefaultReminder: boolean,
  language: AnswerLanguage,
): { text: string; readableTime: string; reminderText: string | null } {
  const startDate = entry.startAt ? new Date(entry.startAt) : null;
  const endDate = entry.endAt ? new Date(entry.endAt) : null;
  const readableTime = startDate
    ? formatReadableRange(startDate, endDate, entry.timezone)
    : `${formatShortHumanDate(entry.localStartDate)} (all-day / deadline)`;

  const remTime = formatReminderTimeOnly(nextReminderAt, entry.timezone);
  const reminderText = remTime
    ? `Reminder at ${remTime}`
    : omittedPastDefaultReminder
      ? 'Starts soon — default advance reminder skipped'
      : entry.reminderEnabled
        ? 'In-app reminder active'
        : null;

  if (language === 'hinglish') {
    if (entry.eventKind === 'reminder') {
      return {
        text: `Reminder save ho gaya: ${entry.title} — ${readableTime}.`,
        readableTime,
        reminderText,
      };
    }
    const subject = entry.clientLabel
      ? `${entry.clientLabel} ke saath ${entry.eventKind === 'meeting' ? 'meeting' : entry.title}`
      : entry.title;
    const remClause = remTime
      ? ` Reminder ${remTime} par milega.`
      : omittedPastDefaultReminder
        ? ' Event jaldi start ho raha hai isliye advance reminder skip kiya gaya hai.'
        : '';
    return {
      text: `${subject} ${readableTime} ke liye save ho gayi.${remClause}`,
      readableTime,
      reminderText,
    };
  }

  if (language === 'hi') {
    const remClause = remTime ? ` रिमाइंडर ${remTime} पर मिलेगा।` : '';
    return {
      text: `${entry.title} ${readableTime} के लिए सेव हो गया है।${remClause}`,
      readableTime,
      reminderText,
    };
  }

  if (entry.eventKind === 'reminder') {
    return {
      text: `Reminder saved: **${entry.title}** for ${readableTime}.`,
      readableTime,
      reminderText,
    };
  }
  const remClause = remTime
    ? ` In-app reminder set for ${remTime}.`
    : omittedPastDefaultReminder
      ? ' Because it starts soon, the default advance reminder was omitted.'
      : '';
  return {
    text: `Saved **${entry.title}** on your schedule for ${readableTime}.${remClause}`,
    readableTime,
    reminderText,
  };
}

@Injectable()
export class ScheduleChatOrchestrator {
  constructor(@Inject(SchedulesService) private readonly schedules: SchedulesService) {}

  /** Executes read-only schedule queries (`list`, `find_free_time`) outside write locks. */
  async executeReadPlan(
    ws: string,
    actor: ScheduleActorContext,
    plan: SchedulePlan,
    nowUtc: Date,
    prevFocus: ActiveScheduleContext | null,
  ): Promise<ScheduleChatExecutionResult> {
    if (!actor.capabilities.includes('schedules.read')) {
      return {
        answerText: 'You do not have permission to view schedules in this workspace.',
        blocks: [{ type: 'paragraph', markdown: 'You do not have permission to view schedules in this workspace.' }],
        nextScheduleFocus: prevFocus,
        committedEntryId: null,
      };
    }

    const prefs = await this.schedules.getPreferences(ws, actor.userId);
    const tz = plan.temporal?.explicitTimezone ?? prefs.defaultTimezone ?? DEFAULT_SCHEDULE_TIMEZONE;
    const localNow = utcToZonedParts(nowUtc, tz);
    const todayIso = formatIsoDate(localNow.year, localNow.month, localNow.day);
    const targetDate = plan.temporal?.localStartDate ?? todayIso;
    const dateLabel = formatShortHumanDate(targetDate, true);

    if (plan.intent === 'find_free_time') {
      const dur = plan.temporal?.durationMinutes ?? prefs.defaultMeetingDurationMinutes;
      const free = await this.schedules.findFreeSlots(ws, actor, {
        date: targetDate,
        durationMinutes: dur,
        timezone: tz,
        limit: 5,
      });
      if (free.slots.length === 0) {
        const msg = `No open ${dur}-minute slots found on ${dateLabel} (${tz}).`;
        return {
          answerText: msg,
          blocks: [{ type: 'paragraph', markdown: msg }],
          nextScheduleFocus: prevFocus,
          committedEntryId: null,
        };
      }
      const bullets = free.slots.map((s) => `${s.startTime}–${s.endTime} (${tz})`);
      const msg = `Open ${dur}-minute slots on ${dateLabel}:\n${bullets.map((b) => `- ${b}`).join('\n')}`;
      return {
        answerText: msg,
        blocks: [
          { type: 'paragraph', markdown: `Open ${dur}-minute slots on **${dateLabel}** (${tz}):` },
          { type: 'bullet_list', items: bullets },
        ],
        nextScheduleFocus: prevFocus,
        committedEntryId: null,
      };
    }

    // List planned items for target date (or 7-day window if no explicit date)
    const toDate = plan.temporal?.localStartDate ? targetDate : formatIsoDate(localNow.year, localNow.month, Math.min(28, localNow.day + 6));
    const range = await this.schedules.listRange(ws, actor, {
      from: targetDate,
      to: toDate >= targetDate ? toDate : targetDate,
      includeCancelled: false,
      includeShared: true,
    });

    if (range.items.length === 0) {
      const msg =
        plan.language === 'hinglish'
          ? `${dateLabel} ke liye koi schedule ya reminder nahi hai.`
          : `You have nothing scheduled for ${dateLabel}.`;
      return {
        answerText: msg,
        blocks: [
          { type: 'paragraph', markdown: msg },
          {
            type: 'schedule_agenda',
            title: `Schedule for ${dateLabel}`,
            dateLabel,
            timezone: tz,
            items: [],
          },
        ],
        nextScheduleFocus: { ...(prevFocus ?? {}), lastListedEntries: [] },
        committedEntryId: null,
      };
    }

    const agendaItems = range.items.slice(0, 12).map((it) => {
      const readable = it.startAt
        ? formatReadableRange(new Date(it.startAt), it.endAt ? new Date(it.endAt) : null, it.timezone)
        : formatShortHumanDate(it.localStartDate);
      return {
        entryId: it.entryId,
        occurrenceKey: it.occurrenceKey,
        title: it.title,
        eventKind: it.eventKind,
        categoryKey: it.categoryKey,
        platformKey: it.platformKey,
        localStartDate: it.localStartDate,
        localStartTime: it.localStartTime,
        readableTime: readable,
        reminderEnabled: it.reminderEnabled,
        status: it.status,
      };
    });

    const summaryLines = agendaItems.map((it) => `- **${it.title}** — ${it.readableTime}`);
    const lead =
      plan.language === 'hinglish'
        ? `${dateLabel} ke liye ${agendaItems.length} item scheduled hain:`
        : `Here is what is planned for ${dateLabel}:`;
    const answerText = `${lead}\n${summaryLines.join('\n')}`;

    return {
      answerText,
      blocks: [
        { type: 'paragraph', markdown: lead },
        {
          type: 'schedule_agenda',
          title: `Planned for ${dateLabel}`,
          dateLabel,
          timezone: tz,
          items: agendaItems,
        },
      ],
      nextScheduleFocus: {
        ...(prevFocus ?? {}),
        activeEntryId: agendaItems.length === 1 ? agendaItems[0].entryId : (prevFocus?.activeEntryId ?? null),
        activeOccurrenceKey: agendaItems.length === 1 ? agendaItems[0].occurrenceKey : (prevFocus?.activeOccurrenceKey ?? null),
        lastListedEntries: range.items.slice(0, 12).map((it) => ({
          entryId: it.entryId,
          occurrenceKey: it.occurrenceKey,
          title: it.title,
          localStartDate: it.localStartDate,
          localStartTime: it.localStartTime,
          clientLabel: it.clientLabel,
        })),
      },
      committedEntryId: null,
    };
  }

  /**
   * Executes schedule mutations / proposals inside ConversationService's final guarded
   * transaction so any cancelled/superseded turn automatically rolls back writes!
   */
  async executeActionPlanInTx(
    tx: Tx,
    ws: string,
    actor: ScheduleActorContext,
    ctx: {
      threadId: string;
      turnId: string;
      requestId: string;
      language: AnswerLanguage;
      nowUtc: Date;
      prevFocus: ActiveScheduleContext | null;
      attachmentPassages?: Array<{ fileName: string; documentId: string; passages: Array<{ text: string; locator: string }> }>;
    },
    plan: SchedulePlan,
  ): Promise<ScheduleChatExecutionResult> {
    if (!actor.capabilities.includes('schedules.manage_own')) {
      const msg = 'You do not have permission to create or modify schedules in this workspace.';
      return {
        answerText: msg,
        blocks: [{ type: 'paragraph', markdown: msg }],
        nextScheduleFocus: ctx.prevFocus,
        committedEntryId: null,
      };
    }

    if (!isScheduleChatWritesEnabled() && plan.decision === 'commit') {
      const msg = 'Direct chat scheduling is currently paused by workspace rollout configuration. You can still manage entries on the Schedule page.';
      return {
        answerText: msg,
        blocks: [{ type: 'paragraph', markdown: msg }],
        nextScheduleFocus: ctx.prevFocus,
        committedEntryId: null,
      };
    }

    const prefs = await this.schedules.getPreferences(ws, actor.userId, tx);
    const tz = plan.temporal?.explicitTimezone ?? prefs.defaultTimezone ?? DEFAULT_SCHEDULE_TIMEZONE;

    // 1) Accept active proposal (e.g., bare "haan" / "yes" in immediate turn)
    if (plan.intent === 'accept_proposal' && plan.targetProposalId) {
      const accepted = await this.schedules.acceptProposal(
        ws,
        actor,
        plan.targetProposalId,
        { requestId: `chat-accept:${ctx.requestId}` },
        { existingTx: tx, nowUtc: ctx.nowUtc },
      );
      const formatted = formatCommittedReply(accepted.entry, accepted.nextReminderAt, false, ctx.language);
      return {
        answerText: formatted.text,
        blocks: [
          { type: 'paragraph', markdown: formatted.text },
          this.toReceiptBlock('created', accepted.entry, formatted.readableTime, formatted.reminderText, false),
        ],
        nextScheduleFocus: {
          ...(ctx.prevFocus ?? {}),
          activeEntryId: accepted.entry.entryId,
          activeOccurrenceKey: accepted.entry.occurrenceKey,
          activeProposalId: null,
          activeProposalTurnId: null,
          pendingClarification: null,
        },
        committedEntryId: accepted.entry.entryId,
      };
    }

    // 2) Dismiss active proposal
    if (plan.intent === 'dismiss_proposal' && plan.targetProposalId) {
      await this.schedules.dismissProposal(ws, actor, plan.targetProposalId, tx);
      const msg =
        ctx.language === 'hinglish'
          ? 'Theek hai, yeh schedule suggestion dismiss kar diya gaya hai.'
          : 'Got it — I dismissed that schedule suggestion.';
      return {
        answerText: msg,
        blocks: [{ type: 'paragraph', markdown: msg }],
        nextScheduleFocus: {
          ...(ctx.prevFocus ?? {}),
          activeProposalId: null,
          activeProposalTurnId: null,
          pendingClarification: null,
        },
        committedEntryId: null,
      };
    }

    // 3) Clarification needed (missing time / ambiguous AM-PM / unsupported trigger / past date)
    if (plan.decision === 'clarify') {
      let proposalId: string | null = null;
      if (plan.candidate) {
        const createdProp = await this.schedules.createProposal(
          ws,
          actor,
          {
            threadId: ctx.threadId,
            originatingTurnId: ctx.turnId,
            intent: plan.intent,
            origin: plan.origin,
            state: 'awaiting_details',
            reasonSummary: plan.clarificationQuestion ?? 'Additional scheduling detail needed.',
            candidate: { ...plan.candidate, timezone: tz },
            missingFields: plan.missingFields,
            fingerprint: `clarify:${ctx.threadId}:${plan.candidate.title}:${plan.candidate.localStartDate ?? 'none'}:${ctx.turnId.slice(0, 8)}`,
          },
          tx,
        );
        proposalId = createdProp.proposal?.id ?? null;
      }

      const question = plan.clarificationQuestion ?? 'What date and time should I schedule this for?';
      const options =
        plan.reasonCode === 'ambiguous_am_pm' && plan.temporal && plan.temporal.ambiguousHourRaw !== null
          ? [`${plan.temporal.ambiguousHourRaw}:00 AM`, `${plan.temporal.ambiguousHourRaw}:00 PM`]
          : undefined;

      return {
        answerText: question,
        blocks: [
          { type: 'paragraph', markdown: question },
          {
            type: 'schedule_clarification',
            proposalId,
            question,
            preservedDate: plan.candidate?.localStartDate ?? null,
            preservedTitle: plan.candidate?.title ?? null,
            missingFields: plan.missingFields,
            options,
          },
        ],
        nextScheduleFocus: {
          ...(ctx.prevFocus ?? {}),
          pendingClarification: plan.candidate
            ? {
                proposalId,
                intent: plan.intent,
                candidate: { ...plan.candidate, timezone: tz },
                missingFields: plan.missingFields,
                turnId: ctx.turnId,
              }
            : null,
        },
        committedEntryId: null,
      };
    }

    // 4) Proactive proposal from conversation ("Rishi confirmed our demo for Tuesday at 4 PM.")
    if (plan.decision === 'propose' && plan.candidate) {
      if (!isScheduleProactiveSuggestionsEnabled() || !prefs.proactiveSuggestionsEnabled) {
        return {
          answerText: 'Noted.',
          blocks: [{ type: 'paragraph', markdown: 'Noted.' }],
          nextScheduleFocus: ctx.prevFocus,
          committedEntryId: null,
        };
      }
      if (isScheduleProactiveShadowMode()) {
        return {
          answerText: 'Noted.',
          blocks: [{ type: 'paragraph', markdown: 'Noted.' }],
          nextScheduleFocus: ctx.prevFocus,
          committedEntryId: null,
        };
      }

      const cand: ScheduleProposalCandidate = { ...plan.candidate, timezone: tz };
      const propRes = await this.schedules.createProposal(
        ws,
        actor,
        {
          threadId: ctx.threadId,
          originatingTurnId: ctx.turnId,
          intent: 'create',
          origin: 'chat_inferred',
          state: 'pending_consent',
          reasonSummary: plan.proactiveReason ?? `Add ${cand.title} to your schedule?`,
          candidate: cand,
          missingFields: [],
          fingerprint: plan.fingerprint ?? `propose:${cand.title}:${cand.localStartDate}:${cand.localStartTime}`,
        },
        tx,
      );

      if (!propRes.proposal) {
        const alreadyMsg =
          propRes.suppressedReason === 'already_scheduled'
            ? 'Noted — this is already on your schedule.'
            : 'Noted.';
        return {
          answerText: alreadyMsg,
          blocks: [{ type: 'paragraph', markdown: alreadyMsg }],
          nextScheduleFocus: ctx.prevFocus,
          committedEntryId: null,
        };
      }

      const readableTime =
        cand.localStartDate && cand.localStartTime
          ? formatReadableRange(localDateTimeToUtc(cand.localStartDate, cand.localStartTime, tz).utc, null, tz, true)
          : cand.localStartDate
            ? formatShortHumanDate(cand.localStartDate, true)
            : null;
      const ask = propRes.proposal.reasonSummary;
      return {
        answerText: ask,
        blocks: [
          { type: 'paragraph', markdown: ask },
          {
            type: 'schedule_proposal',
            proposalId: propRes.proposal.id,
            revision: propRes.proposal.revision,
            state: propRes.proposal.state as 'pending_consent',
            reasonSummary: ask,
            candidate: cand,
            missingFields: [],
            sourceRef: propRes.proposal.sourceRef,
            readableTime,
          },
        ],
        nextScheduleFocus: {
          ...(ctx.prevFocus ?? {}),
          activeProposalId: propRes.proposal.id,
          activeProposalTurnId: ctx.turnId,
          activeProposalFingerprint: propRes.proposal.id,
        },
        committedEntryId: null,
      };
    }

    // 5) Direct document deadline scheduling ("Schedule the exact dispatch deadline in this PO")
    if (plan.extractFromAttachment) {
      return this.executeDocumentExtractionInTx(tx, ws, actor, ctx, plan, tz, prefs.defaultDeadlineReminderTime);
    }

    // 6) Direct Create ("Kal 3:30 PM Rishi ke saath 30 min ki meeting schedule karo, 15 min pehle remind karna.")
    if (plan.intent === 'create' && plan.candidate) {
      const cand = plan.candidate;
      const localDate = cand.localStartDate!;
      const effectiveTz = cand.timezone || tz;

      try {
        const created = await this.schedules.createEntry(
          ws,
          actor,
          {
            requestId: `chat-create:${ctx.requestId}`,
            title: cand.title,
            notes: cand.notes,
            categoryKey: cand.categoryKey,
            categoryLabel: cand.categoryLabel,
            eventKind: cand.eventKind,
            platformKey: cand.platformKey,
            privacy: 'private',
            allDay: cand.allDay,
            dateOnly: cand.dateOnly,
            localStartDate: localDate,
            localStartTime: cand.localStartTime,
            durationMinutes: cand.durationMinutes,
            timezone: effectiveTz,
            rrule: cand.rrule,
            location: cand.location,
            clientLabel: cand.clientLabel,
            reminderEnabled: cand.reminderEnabled,
            reminderRules:
              cand.reminderEnabled && cand.reminderOffsetMinutes !== null
                ? [
                    {
                      ruleKey: 'default_in_app',
                      channel: 'in_app',
                      offsetMinutes: cand.dateOnly ? null : cand.reminderOffsetMinutes,
                      absoluteTimeLocal: cand.dateOnly ? prefs.defaultDeadlineReminderTime : null,
                    },
                  ]
                : undefined,
            origin: plan.origin,
            obligationFingerprint: plan.fingerprint,
            allowConflictOverlap: false,
          },
          { existingTx: tx, nowUtc: ctx.nowUtc },
        );

        // If resolving an awaiting_details proposal, mark it accepted cleanly
        if (plan.targetProposalId) {
          await tx.execute(
            (await import('drizzle-orm')).sql`
              UPDATE schedule_proposals
              SET state = 'accepted', accepted_entry_id = ${created.entry.entryId}, updated_at = now()
              WHERE workspace_id = ${ws} AND id = ${plan.targetProposalId} AND actor_user_id = ${actor.userId}`,
          );
        }

        const formatted = formatCommittedReply(
          created.entry,
          created.nextReminderAt,
          created.omittedPastDefaultReminder,
          ctx.language,
        );

        return {
          answerText: formatted.text,
          blocks: [
            { type: 'paragraph', markdown: formatted.text },
            this.toReceiptBlock(
              'created',
              created.entry,
              formatted.readableTime,
              formatted.reminderText,
              created.omittedPastDefaultReminder,
            ),
          ],
          nextScheduleFocus: {
            ...(ctx.prevFocus ?? {}),
            activeEntryId: created.entry.entryId,
            activeOccurrenceKey: created.entry.occurrenceKey,
            pendingClarification: null,
          },
          committedEntryId: created.entry.entryId,
        };
      } catch (err: unknown) {
        const resp = (err as { getResponse?: () => { code?: string; details?: Record<string, unknown> } })?.getResponse?.();
        if (resp?.code === 'schedule_conflict') {
          const conflicts = (resp.details?.conflicts as ScheduleConflictView[] | undefined) ?? [];
          const freeSlots =
            (resp.details?.freeSlots as Array<{ startTime: string; endTime: string; startAt: string; endAt: string }> | undefined) ?? [];
          const msg = `That time overlaps an existing event on your calendar. Choose an open slot below or save with overlap.`;
          return {
            answerText: msg,
            blocks: [
              { type: 'paragraph', markdown: msg },
              {
                type: 'schedule_conflict',
                message: msg,
                candidate: { ...cand, timezone: effectiveTz },
                conflicts: conflicts.map((c) => ({
                  startAt: c.startAt,
                  endAt: c.endAt,
                  title: c.title,
                  isPrivate: c.isPrivate,
                })),
                freeSlots,
              },
            ],
            nextScheduleFocus: ctx.prevFocus,
            committedEntryId: null,
          };
        }
        throw err;
      }
    }

    // 7) Reschedule / Move ("Move the Rishi one to 5 PM.")
    if (plan.intent === 'reschedule' || plan.intent === 'update') {
      const target = await this.resolveTargetEntry(ws, actor, plan, ctx.nowUtc, tz);
      if (target.ambiguous && target.matches.length > 1) {
        const qText = `Multiple matching events found (${target.matches.map((m) => m.title).join(', ')}). Which one should I move?`;
        return {
          answerText: qText,
          blocks: [
            { type: 'paragraph', markdown: qText },
            {
              type: 'schedule_clarification',
              question: qText,
              missingFields: ['target'],
              options: target.matches.map((m) => m.title),
            },
          ],
          nextScheduleFocus: ctx.prevFocus,
          committedEntryId: null,
        };
      }
      if (!target.entry) {
        const msg = 'I could not find a matching upcoming schedule entry to update.';
        return {
          answerText: msg,
          blocks: [{ type: 'paragraph', markdown: msg }],
          nextScheduleFocus: ctx.prevFocus,
          committedEntryId: null,
        };
      }

      const updated = await this.schedules.patchEntry(
        ws,
        actor,
        target.entry.entryId,
        {
          expectedVersion: target.entry.version,
          scope: target.entry.isRecurring ? 'single' : 'series',
          occurrenceKey: target.entry.occurrenceKey,
          localStartDate: plan.temporal?.localStartDate ?? target.entry.localStartDate,
          localStartTime: plan.temporal?.localStartTime ?? target.entry.localStartTime,
          durationMinutes: plan.temporal?.durationMinutes ?? target.entry.durationMinutes,
          timezone: plan.temporal?.explicitTimezone ?? target.entry.timezone,
          allowConflictOverlap: false,
        },
        { existingTx: tx, nowUtc: ctx.nowUtc },
      );

      const startDate = updated.entry.startAt ? new Date(updated.entry.startAt) : null;
      const endDate = updated.entry.endAt ? new Date(updated.entry.endAt) : null;
      const readableTime = startDate
        ? formatReadableRange(startDate, endDate, updated.entry.timezone)
        : formatShortHumanDate(updated.entry.localStartDate);
      const remTime = formatReminderTimeOnly(updated.nextReminderAt, updated.entry.timezone);
      const msg = `Moved **${updated.entry.title}** to ${readableTime}.${remTime ? ` Reminder updated to ${remTime}.` : ''}`;

      return {
        answerText: msg,
        blocks: [
          { type: 'paragraph', markdown: msg },
          this.toReceiptBlock('rescheduled', updated.entry, readableTime, remTime ? `Reminder at ${remTime}` : null, false),
        ],
        nextScheduleFocus: {
          ...(ctx.prevFocus ?? {}),
          activeEntryId: updated.entry.entryId,
          activeOccurrenceKey: updated.entry.occurrenceKey,
        },
        committedEntryId: updated.entry.entryId,
      };
    }

    // 8) Cancel ("Cancel tomorrow's meeting with Rishi")
    if (plan.intent === 'cancel') {
      const target = await this.resolveTargetEntry(ws, actor, plan, ctx.nowUtc, tz);
      if (target.ambiguous && target.matches.length > 1) {
        const qText = `Multiple matching events found (${target.matches.map((m) => m.title).join(', ')}). Which one should I cancel?`;
        return {
          answerText: qText,
          blocks: [{ type: 'paragraph', markdown: qText }],
          nextScheduleFocus: ctx.prevFocus,
          committedEntryId: null,
        };
      }
      if (!target.entry) {
        const msg = 'I could not find a matching upcoming schedule entry to cancel.';
        return {
          answerText: msg,
          blocks: [{ type: 'paragraph', markdown: msg }],
          nextScheduleFocus: ctx.prevFocus,
          committedEntryId: null,
        };
      }

      const cancelled = await this.schedules.cancelEntry(
        ws,
        actor,
        target.entry.entryId,
        {
          expectedVersion: target.entry.version,
          scope: target.entry.isRecurring ? 'single' : 'series',
          occurrenceKey: target.entry.occurrenceKey,
        },
        tx,
      );
      const msg = `Cancelled **${target.entry.title}** and suppressed its pending reminders.`;
      return {
        answerText: msg,
        blocks: [
          { type: 'paragraph', markdown: msg },
          this.toReceiptBlock(
            'cancelled',
            { ...target.entry, version: cancelled.version, status: 'cancelled' },
            formatShortHumanDate(target.entry.localStartDate),
            'Pending reminders cancelled',
            false,
          ),
        ],
        nextScheduleFocus: { ...(ctx.prevFocus ?? {}), activeEntryId: null, activeOccurrenceKey: null },
        committedEntryId: target.entry.entryId,
      };
    }

    // 9) Snooze
    if (plan.intent === 'snooze' && plan.targetEntryId) {
      const sn = await this.schedules.snoozePersonalReminder(
        ws,
        actor,
        plan.targetEntryId,
        { occurrenceKey: plan.targetOccurrenceKey ?? undefined, snoozeMinutes: plan.snoozeMinutes ?? 15 },
        ctx.nowUtc,
      );
      const remTime = formatReminderTimeOnly(sn.snoozedUntil, tz);
      const msg = `Snoozed your personal reminder until ${remTime ?? sn.snoozedUntil}.`;
      return {
        answerText: msg,
        blocks: [{ type: 'paragraph', markdown: msg }],
        nextScheduleFocus: ctx.prevFocus,
        committedEntryId: plan.targetEntryId,
      };
    }

    return {
      answerText: 'How would you like me to help with your schedule?',
      blocks: [{ type: 'paragraph', markdown: 'How would you like me to help with your schedule?' }],
      nextScheduleFocus: ctx.prevFocus,
      committedEntryId: null,
    };
  }

  /** Evaluates uploaded attachments for proactive milestone suggestions (e.g., "review this PO"). */
  async evaluateProactiveDocumentSuggestionInTx(
    tx: Tx,
    ws: string,
    actor: ScheduleActorContext,
    ctx: {
      threadId: string;
      turnId: string;
      nowUtc: Date;
      files: Array<{ fileName: string; documentId: string; passages: Array<{ text: string; locator: string }> }>;
    },
  ): Promise<{ block: PresentationBlock; proposalId: string; summaryLine: string } | null> {
    if (!actor.capabilities.includes('schedules.manage_own') || !isScheduleProactiveSuggestionsEnabled() || isScheduleProactiveShadowMode()) {
      return null;
    }
    const prefs = await this.schedules.getPreferences(ws, actor.userId, tx);
    if (!prefs.proactiveSuggestionsEnabled) return null;

    const localNow = utcToZonedParts(ctx.nowUtc, prefs.defaultTimezone);
    const todayIso = formatIsoDate(localNow.year, localNow.month, localNow.day);

    for (const f of ctx.files) {
      const res = extractDocumentMilestones({
        fileName: f.fileName,
        documentId: f.documentId,
        passages: f.passages,
        anchorTodayIso: todayIso,
      });
      if (res.isSampleOrHistorical || res.actionableMilestones.length === 0) continue;
      const top = res.actionableMilestones[0];
      if (!top.isoDate) continue;

      const cand: ScheduleProposalCandidate = {
        title: top.title,
        eventKind: top.role === 'dispatch' || top.role === 'delivery' ? 'dispatch' : 'deadline',
        categoryKey: top.role === 'dispatch' || top.role === 'delivery' ? 'shipping-dispatch' : 'sales-rfq',
        categoryLabel: top.role === 'dispatch' || top.role === 'delivery' ? 'Shipping' : 'Sales & RFQs',
        platformKey: top.role === 'dispatch' || top.role === 'delivery' ? 'dispatch' : 'rfq-review',
        localStartDate: top.isoDate,
        localStartTime: top.localTime,
        durationMinutes: top.localTime ? 30 : null,
        dateOnly: !top.localTime,
        allDay: !top.localTime,
        timezone: prefs.defaultTimezone,
        reminderEnabled: true,
        reminderOffsetMinutes: top.localTime ? prefs.defaultReminderOffsetMinutes : null,
        notes: top.rawText,
        clientLabel: null,
        location: null,
        rrule: null,
        sourceRole: top.role,
      };
      const reason = `${top.documentRef ?? f.fileName} lists ${top.role.replace(/_/g, ' ')} by ${formatShortHumanDate(top.isoDate)}. Add this deadline to your schedule?`;
      const prop = await this.schedules.createProposal(
        ws,
        actor,
        {
          threadId: ctx.threadId,
          originatingTurnId: ctx.turnId,
          intent: 'create',
          origin: 'document_po',
          state: 'pending_consent',
          reasonSummary: reason,
          candidate: cand,
          sourceRef: {
            sourceKind: 'attachment',
            sourceId: f.documentId,
            sourceLocator: top.sourceLocator,
            excerpt: top.rawText,
          },
          fingerprint: top.fingerprint,
        },
        tx,
      );
      if (prop.proposal) {
        return {
          proposalId: prop.proposal.id,
          summaryLine: reason,
          block: {
            type: 'schedule_proposal',
            proposalId: prop.proposal.id,
            revision: prop.proposal.revision,
            state: 'pending_consent',
            reasonSummary: reason,
            candidate: cand,
            missingFields: [],
            sourceRef: prop.proposal.sourceRef,
            readableTime: formatShortHumanDate(top.isoDate, true),
          },
        };
      }
    }
    return null;
  }

  private async executeDocumentExtractionInTx(
    tx: Tx,
    ws: string,
    actor: ScheduleActorContext,
    ctx: {
      threadId: string;
      turnId: string;
      requestId: string;
      language: AnswerLanguage;
      nowUtc: Date;
      prevFocus: ActiveScheduleContext | null;
      attachmentPassages?: Array<{ fileName: string; documentId: string; passages: Array<{ text: string; locator: string }> }>;
    },
    plan: SchedulePlan,
    tz: string,
    defaultDeadlineTime: string,
  ): Promise<ScheduleChatExecutionResult> {
    const files = ctx.attachmentPassages ?? [];
    if (files.length === 0) {
      const msg = 'No readable attachment text was found to extract schedule deadlines from.';
      return {
        answerText: msg,
        blocks: [{ type: 'paragraph', markdown: msg }],
        nextScheduleFocus: ctx.prevFocus,
        committedEntryId: null,
      };
    }

    const localNow = utcToZonedParts(ctx.nowUtc, tz);
    const todayIso = formatIsoDate(localNow.year, localNow.month, localNow.day);

    const file = files[0];
    const extracted = extractDocumentMilestones({
      fileName: file.fileName,
      documentId: file.documentId,
      passages: file.passages,
      anchorTodayIso: todayIso,
    });

    const filtered = plan.requestedDocRole
      ? extracted.actionableMilestones.filter((m) => m.role === plan.requestedDocRole)
      : extracted.actionableMilestones;

    // Direct instruction + 1 unambiguous verified milestone -> commit 1 internal deadline!
    if (plan.directDocumentCommand && filtered.length === 1 && extracted.conflictingRoles.length === 0) {
      const m = filtered[0];
      const created = await this.schedules.createEntry(
        ws,
        actor,
        {
          requestId: `chat-doc-schedule:${ctx.requestId}`,
          title: m.title,
          notes: `Extracted from ${file.fileName} (${m.sourceLocator}): ${m.rawText}`,
          categoryKey: m.role === 'dispatch' || m.role === 'delivery' ? 'shipping-dispatch' : 'sales-rfq',
          eventKind: m.role === 'dispatch' || m.role === 'delivery' ? 'dispatch' : 'deadline',
          platformKey: m.role === 'dispatch' || m.role === 'delivery' ? 'dispatch' : 'rfq-review',
          privacy: 'private',
          allDay: !m.localTime,
          dateOnly: !m.localTime,
          localStartDate: m.isoDate!,
          localStartTime: m.localTime,
          durationMinutes: m.localTime ? 30 : null,
          timezone: tz,
          reminderEnabled: true,
          reminderRules: [
            {
              ruleKey: 'default_in_app',
              channel: 'in_app',
              offsetMinutes: m.localTime ? 15 : null,
              absoluteTimeLocal: m.localTime ? null : defaultDeadlineTime,
            },
          ],
          origin: 'document_po',
          sourceRef: {
            sourceKind: 'attachment',
            sourceId: file.documentId,
            sourceLocator: m.sourceLocator,
            excerpt: m.rawText,
          },
          obligationFingerprint: m.fingerprint,
          allowConflictOverlap: true,
        },
        { existingTx: tx, nowUtc: ctx.nowUtc },
      );

      const formatted = formatCommittedReply(created.entry, created.nextReminderAt, false, ctx.language);
      return {
        answerText: formatted.text,
        blocks: [
          { type: 'paragraph', markdown: formatted.text },
          this.toReceiptBlock('created', created.entry, formatted.readableTime, formatted.reminderText, false),
        ],
        nextScheduleFocus: {
          ...(ctx.prevFocus ?? {}),
          activeEntryId: created.entry.entryId,
          activeOccurrenceKey: created.entry.occurrenceKey,
        },
        committedEntryId: created.entry.entryId,
      };
    }

    // Unanchored / conflicting / invalid / multiple milestones -> clarify without fabricating!
    const parts: string[] = [];
    if (extracted.conflictingRoles.length > 0) {
      parts.push(
        `Conflicting dates found: ${extracted.conflictingRoles.map((c) => `${c.role} (${c.dates.join(' vs ')})`).join('; ')}. Please confirm which date to save.`,
      );
    }
    if (extracted.invalidDateWarnings.length > 0) {
      parts.push(
        `Ignored invalid calendar date(s): ${extracted.invalidDateWarnings.map((w) => `"${w.raw}" (${w.sourceLocator})`).join(', ')}.`,
      );
    }
    if (extracted.unanchoredMilestones.length > 0) {
      parts.push(
        `Relative terms require an anchor date first: ${extracted.unanchoredMilestones.map((u) => `"${u.offsetText}" (${u.sourceLocator})`).join('; ')}.`,
      );
    }
    if (filtered.length > 1) {
      parts.push(
        `Found ${filtered.length} verified future milestones in ${file.fileName}:\n${filtered.map((m) => `- **${m.title}**: ${m.isoDate} (${m.sourceLocator})`).join('\n')}\nTell me which one(s) to add.`,
      );
    }
    if (parts.length === 0) {
      parts.push(`No verified future ${plan.requestedDocRole ?? ''} deadline was found in ${file.fileName}.`);
    }

    const answer = parts.join('\n\n');
    return {
      answerText: answer,
      blocks: [{ type: 'paragraph', markdown: answer }],
      nextScheduleFocus: ctx.prevFocus,
      committedEntryId: null,
    };
  }

  private async resolveTargetEntry(
    ws: string,
    actor: ScheduleActorContext,
    plan: SchedulePlan,
    nowUtc: Date,
    tz: string,
  ): Promise<{ entry: ScheduleOccurrenceView | null; ambiguous: boolean; matches: ScheduleOccurrenceView[] }> {
    if (plan.targetEntryId) {
      try {
        const detail = await this.schedules.getEntryDetail(
          ws,
          actor,
          plan.targetEntryId,
          plan.targetOccurrenceKey ?? undefined,
        );
        return { entry: detail, ambiguous: false, matches: [detail] };
      } catch {
        // fall through to search
      }
    }

    const localNow = utcToZonedParts(nowUtc, tz);
    const todayIso = formatIsoDate(localNow.year, localNow.month, localNow.day);
    const fromDate = plan.temporal?.localStartDate ?? todayIso;
    const toDate = plan.temporal?.localStartDate ?? formatIsoDate(localNow.year, localNow.month, Math.min(28, localNow.day + 14));
    const range = await this.schedules.listRange(ws, actor, {
      from: fromDate,
      to: toDate >= fromDate ? toDate : fromDate,
      includeCancelled: false,
      includeShared: true,
    });

    const queryLow = (plan.targetQuery ?? '').trim().toLowerCase();
    const matches = queryLow
      ? range.items.filter(
          (it) =>
            it.title.toLowerCase().includes(queryLow) ||
            (it.clientLabel && it.clientLabel.toLowerCase().includes(queryLow)),
        )
      : range.items;

    if (matches.length === 1) return { entry: matches[0], ambiguous: false, matches };
    if (matches.length > 1) return { entry: null, ambiguous: true, matches };
    return { entry: null, ambiguous: false, matches: [] };
  }

  private toReceiptBlock(
    action: 'created' | 'updated' | 'rescheduled' | 'cancelled' | 'completed' | 'snoozed',
    entry: ScheduleOccurrenceView,
    readableTime: string,
    reminderText: string | null,
    omittedPastDefaultReminder: boolean,
  ): PresentationBlock {
    return {
      type: 'schedule_receipt',
      action,
      entryId: entry.entryId,
      occurrenceKey: entry.occurrenceKey,
      version: entry.version,
      title: entry.title,
      eventKind: entry.eventKind,
      categoryKey: entry.categoryKey,
      platformKey: entry.platformKey,
      localStartDate: entry.localStartDate,
      localStartTime: entry.localStartTime,
      durationMinutes: entry.durationMinutes,
      timezone: entry.timezone,
      readableTime,
      reminderText,
      omittedPastDefaultReminder,
      meetingLink: entry.meetingLink,
      sourceLocator: entry.sourceLocator,
      canUndo: action !== 'cancelled',
    };
  }
}
