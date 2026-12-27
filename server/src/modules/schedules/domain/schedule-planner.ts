/**
 * Deterministic scheduling intent, clause-splitter, ambiguity, and proactive-gate planner.
 *
 * Keeps cheap, clear paths 100% free of LLM, embedding, and catalogue discovery calls.
 * Protects greetings, email composition, negations, hypotheticals, quotes, and SKUs.
 */
import { createHash } from 'node:crypto';
import type {
  ScheduleDecision,
  ScheduleEventKind,
  ScheduleIntent,
  ScheduleOrigin,
  SchedulePlatformKey,
  ScheduleProposalCandidate,
} from '../dto/schedule.contracts.js';
import {
  DEFAULT_SCHEDULE_TIMEZONE,
  formatShortHumanDate,
  parseTemporalExpression,
  type ParsedTemporalExpression,
} from './time-resolver.js';

export type PlannerLanguage = 'en' | 'hi' | 'hinglish';

export interface ActiveScheduleContext {
  activeEntryId?: string | null;
  activeOccurrenceKey?: string | null;
  activeProposalId?: string | null;
  activeProposalTurnId?: string | null;
  activeProposalFingerprint?: string | null;
  lastTurnId?: string | null;
  hasCompetingQuoteAction?: boolean;
  pendingClarification?: {
    proposalId?: string | null;
    intent: ScheduleIntent;
    candidate: ScheduleProposalCandidate;
    missingFields: string[];
    turnId: string;
  } | null;
  lastListedEntries?: Array<{
    entryId: string;
    occurrenceKey: string;
    title: string;
    localStartDate: string;
    localStartTime: string | null;
    clientLabel?: string | null;
  }>;
}

export interface SchedulePlan {
  intent: ScheduleIntent;
  origin: ScheduleOrigin;
  decision: ScheduleDecision;
  reasonCode: string;
  language: PlannerLanguage;
  isScheduleOnly: boolean;
  isMixedWithOtherTask: boolean;
  scheduleClauseText: string | null;
  remainingNonScheduleText: string | null;
  extractFromAttachment: boolean;
  directDocumentCommand: boolean;
  requestedDocRole: string | null;
  targetQuery: string | null;
  targetEntryId: string | null;
  targetOccurrenceKey: string | null;
  targetProposalId: string | null;
  snoozeMinutes: number | null;
  conditionalTriggerNote: string | null;
  candidate: ScheduleProposalCandidate | null;
  temporal: ParsedTemporalExpression | null;
  missingFields: string[];
  clarificationQuestion: string | null;
  proactiveReason: string | null;
  fingerprint: string | null;
}

const NEGATION_SCHEDULE_RE =
  /\b(?:don'?t|do\s+not|never|mat|nahi|nahin|stop)\s+(?:schedule|book|add|create|set|remind|put)\b|(?:mat\s+(?:schedule|remind|rakhna|banao|banana)|schedule\s+mat\s+karo|remind\s+mat\s+karna)/i;

const EMAIL_COMPOSE_RE =
  /\b(?:write|draft|compose|generate|prepare|send)\s+(?:a\s+|an\s+|me\s+a\s+|the\s+)?(?:polite\s+|short\s+|formal\s+|warm\s+|follow[\s-]?up\s+|quick\s+|client\s+)?(?:email|mail|message|reply|whatsapp)\b/i;

const HYPOTHETICAL_RE =
  /\b(?:might\s+meet|maybe\s+(?:we|sometime)|could\s+meet|sometime\s+next|possibly\s+meet|if\s+we\s+ever|usually\s+ships|typically\s+delivers)\b/i;

const POLICY_OR_QA_RE =
  /\b(?:what\s+is\s+your|tell\s+me\s+about|explain\s+your|how\s+does\s+your)\s+(?:delivery|shipping|return|refund|warranty|cancellation|sla|pricing|payment)\s+(?:policy|terms|process|rules)\b/i;

const SUMMARY_ONLY_RE =
  /\b(?:just\s+summarize|only\s+summarize|summary\s+only|just\s+answer|only\s+answer)\b/i;

const CONDITIONAL_EVENT_TRIGGER_RE =
  /\b(\d{1,3})\s+(?:working\s+|business\s+)?days?\s+(?:after|from)\s+(?:the\s+)?(?:quote|quotation|po|order|invoice)\s+(?:is\s+)?(?:issued|approved|accepted|signed|confirmed)\b/i;

const BARE_YES_RE =
  /^(?:yes|yeah|yep|yup|sure|ok|okay|haan|ha|han|haanji|(?:haan?|han)\s+kar\s+do|add\s+it|add\s+kar\s+do|kar\s+do|save\s+it|confirm|please\s+add|हाँ|हां|ठीक\s+है)[.!?\s]*$/iu;

const BARE_NO_RE =
  /^(?:no|nope|nah|dismiss|skip|cancel\s+that|nahi|nahin|mat\s+karo|rehne\s+do|नहीं|मत\s+करो)[.!?\s]*$/iu;

const EXPLICIT_SCHEDULE_CREATE_RE =
  /\b(?:schedule|remind\s+me|set\s+(?:a\s+)?reminder|add\s+(?:a\s+|an\s+|this\s+|the\s+)?(?:meeting|call|event|reminder|deadline|dispatch|demo|appointment|task|follow[\s-]?up|to\s+my\s+(?:calendar|schedule))|book\s+(?:a\s+)?(?:meeting|call|slot|demo)|create\s+(?:a\s+|an\s+)?(?:meeting|event|reminder|schedule|calendar\s+entry)|put\s+.{1,40}\s+on\s+my\s+(?:calendar|schedule)|yaad\s+dilana|yaad\s+dila\s+dena|remind\s+karna|remind\s+kar\s+dena|schedule\s+karo|schedule\s+kar\s+do|meeting\s+rakh\s+do|meeting\s+fix\s+kar\s+do|call\s+rakh\s+do)\b|मीटिंग\s+(?:शेड्यूल|रख|फिक्स)|रिमाइंड\s+करना|याद\s+दिलाना/iu;

const EXPLICIT_SCHEDULE_READ_RE =
  /\b(?:what(?:'s|\s+is|\s+are)\s+(?:planned|scheduled|on\s+my\s+(?:calendar|schedule)|coming\s+up)|show\s+(?:my\s+)?(?:upcoming\s+)?(?:schedule|calendar|meetings?|reminders?|events?|agenda|appointments?)|list\s+(?:my\s+)?(?:upcoming\s+)?(?:schedule|meetings?|reminders?|events?|appointments?)|my\s+(?:upcoming\s+)?(?:schedule|meetings?|reminders?|agenda|appointments?)\s+(?:for|today|tomorrow|this\s+week)|kal\s+kya\s+(?:plan|scheduled|meetings?)\s+hai|aaj\s+kya\s+(?:plan|scheduled|meetings?)\s+hai|mera\s+schedule)\b/i;

const EXPLICIT_FREE_TIME_RE =
  /\b(?:when\s+am\s+i\s+free|free\s+slots?|available\s+slots?|check\s+(?:my\s+)?availability|khali\s+slot|kab\s+free\s+hoon)\b/i;

const EXPLICIT_RESCHEDULE_RE =
  /\b(?:move|reschedule|shift|postpone|push|change\s+the\s+time\s+of|update)\s+(?:the\s+|my\s+)?(?:.{1,50}?)\s+(?:to|at|for|pe|par)\s+/i;

const EXPLICIT_CANCEL_RE =
  /\b(?:cancel|delete|remove|drop)\s+(?:(?:my|the|this|that)\s+)?(?:(?:tomorrow'?s?|today'?s?|next\s+\w+'?s?|upcoming|kal\s+ki|aaj\s+ki)\s+)?(?:meeting|call|event|reminder|demo|appointment|schedule|deadline|dispatch|follow[\s-]?up|one)\b/i;

const EXPLICIT_COMPLETE_RE =
  /\b(?:mark|set)\s+(?:the\s+|my\s+)?(?:.{1,40}?)\s+(?:as\s+)?(?:done|completed|finished)\b/i;

const EXPLICIT_SNOOZE_RE =
  /\b(?:snooze|remind\s+me\s+again|push\s+reminder)\b/i;

const EXPLICIT_DOC_SCHEDULE_RE =
  /\b(?:schedule|add|extract|save|track)\s+(?:the\s+|all\s+)?(?:exact\s+|important\s+)?(?:dispatch|delivery|payment|installation|rfq|closing|submission|renewal|important|key)?\s*(?:deadline|deadlines|date|dates|milestone|milestones|schedule|schedules)\b/i;

const INFERRED_COMMITMENT_RE =
  /\b(?:confirmed\s+(?:our\s+|the\s+|a\s+)?(?:demo|meeting|call|visit|slot|dispatch|delivery|installation)|agreed\s+to\s+(?:meet|dispatch|deliver|call)|promised\s+to\s+(?:send|call|dispatch|deliver|follow\s+up)|demo\s+(?:is\s+)?confirmed\s+(?:for|on)|meeting\s+(?:is\s+)?confirmed\s+(?:for|on)|dispatch\s+is\s+(?:confirmed|scheduled)\s+(?:for|by|on)|client\s+confirmed)\b/i;

function detectLanguage(text: string): PlannerLanguage {
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  if (
    /\b(?:kal|parso|aaj|karo|karna|rakh\s+do|baje|pehle|ke\s+saath|ki\s+meeting|yaad|kya|mera|subah|shaam|saadhe|haan|nahi)\b/i.test(
      text,
    )
  ) {
    return 'hinglish';
  }
  return 'en';
}

function makeFingerprint(parts: Array<string | null | undefined>): string {
  return createHash('sha256')
    .update(parts.map((p) => (p ?? '').trim().toLowerCase()).join('|'))
    .digest('hex')
    .slice(0, 32);
}

function inferCategoryAndPlatform(
  text: string,
  eventKind: ScheduleEventKind,
): { categoryKey: string; categoryLabel: string; platformKey: SchedulePlatformKey } {
  const low = text.toLowerCase();
  let platformKey: SchedulePlatformKey = 'meet';
  if (/\bzoom\b/.test(low)) platformKey = 'zoom';
  else if (/\bteams\b/.test(low)) platformKey = 'teams';
  else if (/\b(?:phone|call)\b/.test(low) && eventKind !== 'reminder') platformKey = 'phone';
  else if (/\b(?:in[\s-]?person|site\s+visit|office|bay)\b/.test(low)) platformKey = 'in-person';
  else if (/\b(?:dispatch|ship|shipping|freight|delivery)\b/.test(low)) platformKey = 'dispatch';
  else if (/\b(?:warehouse|loading|inventory|edi)\b/.test(low)) platformKey = 'warehouse';
  else if (/\b(?:rfq|quote|quotation|bid)\b/.test(low)) platformKey = 'rfq-review';
  else if (/\b(?:audit|approval|compliance|sign[\s-]?off)\b/.test(low)) platformKey = 'audit';
  else if (eventKind === 'reminder') platformKey = 'reminder';

  if (/\b(?:dispatch|ship|shipping|delivery|freight|carrier)\b/.test(low)) {
    return { categoryKey: 'shipping-dispatch', categoryLabel: 'Shipping', platformKey };
  }
  if (/\b(?:rfq|quote|quotation|sales|follow[\s-]?up|accounts|invoice|payment)\b/.test(low)) {
    return { categoryKey: 'sales-rfq', categoryLabel: 'Sales & RFQs', platformKey };
  }
  if (/\b(?:approval|audit|compliance|governance)\b/.test(low)) {
    return { categoryKey: 'approval-gate', categoryLabel: 'Approvals', platformKey };
  }
  if (/\b(?:catalog|sku|inventory|warehouse)\b/.test(low)) {
    return { categoryKey: 'product-ops', categoryLabel: 'Catalog', platformKey };
  }
  return { categoryKey: 'client-meeting', categoryLabel: 'Client Calls', platformKey };
}

function extractClientLabel(text: string): string | null {
  // Hinglish: "Rishi ke saath"
  const hiWith = /\b([A-Z][a-zA-Z]{1,24}(?:\s+[A-Z][a-zA-Z]{1,24})?)\s+ke\s+saath\b/.exec(text);
  if (hiWith) {
    const cleaned = hiWith[1].replace(/^(?:AM|PM|IST|UTC|Kal|Aaj|Parso)\s+/i, '').trim();
    if (cleaned) return cleaned;
  }

  // English: "with Rishi", "for Rishi demo", "Rishi confirmed our demo"
  const enWith = /\bwith\s+([A-Z][a-zA-Z]{1,24}(?:\s+[A-Z][a-zA-Z]{1,24})?)\b/.exec(text);
  if (enWith && !/^(?:Google|Zoom|Teams|Reminder|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/i.test(enWith[1])) {
    return enWith[1].trim();
  }

  const confirmedBy = /\b([A-Z][a-zA-Z]{1,24})\s+(?:confirmed|agreed|promised)\b/.exec(text);
  if (confirmedBy && !/^(?:We|They|I|He|She|Client|Buyer|Customer|Team)$/i.test(confirmedBy[1])) {
    return confirmedBy[1].trim();
  }

  return null;
}

function extractCleanTitle(
  text: string,
  eventKind: ScheduleEventKind,
  clientLabel: string | null,
  temporal: ParsedTemporalExpression,
): string {
  // 1) "Remind me to <task>"
  const remTo = /\bremind\s+me\s+(?:(?:at|on|in|tomorrow|today)\s+[^,.!?]{1,35}?\s+)?to\s+([^,.!?]+)/i.exec(text);
  if (remTo) {
    let task = remTo[1]
      .replace(/\b(?:in\s+\d+\s*(?:min(?:ute)?s?|hours?|hrs?)|in\s+half\s+an\s+hour|tomorrow|today|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (task.length >= 2) {
      return task.charAt(0).toUpperCase() + task.slice(1);
    }
  }

  // 2) "Rishi confirmed our demo for Tuesday at 4 PM" -> "Rishi demo"
  const confirmedThing = /\bconfirmed\s+(?:our\s+|the\s+|a\s+)?([a-zA-Z0-9\s-]{2,40}?)(?:\s+(?:for|on|at)\b|[.!?]|$)/i.exec(text);
  if (confirmedThing) {
    const noun = confirmedThing[1].trim();
    if (clientLabel && !noun.toLowerCase().includes(clientLabel.toLowerCase())) {
      return `${clientLabel} ${noun}`;
    }
    return noun.charAt(0).toUpperCase() + noun.slice(1);
  }

  // 3) Hinglish/English meeting with clientLabel
  if (clientLabel) {
    if (/\bdemo\b/i.test(text)) return `${clientLabel} demo`;
    if (/\bcall\b/i.test(text)) return `Call with ${clientLabel}`;
    if (/\bfollow[\s-]?up\b/i.test(text)) return `Follow up with ${clientLabel}`;
    return `Meeting with ${clientLabel}`;
  }

  // 4) Strip temporal spans & command verbs to salvage a clean concise title
  let stripped = text;
  for (const sp of temporal.rawMatchedSpans) {
    if (sp.length > 2) stripped = stripped.replace(sp, ' ');
  }
  stripped = stripped
    .replace(
      /\b(?:please|kindly|can\s+you|schedule|remind\s+me|set\s+a\s+reminder|add\s+to\s+(?:my\s+)?(?:calendar|schedule)|karo|kar\s+do|rakh\s+do|karna|pehle|kal|aaj|parso|tomorrow|today|at|on|for|ki|ka|ke|me|mein)\b/gi,
      ' ',
    )
    .replace(/\b\d+\s*(?:min(?:ute)?s?|hrs?|hours?)\b/gi, ' ')
    .replace(/[,.;:!?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (stripped.length >= 3 && stripped.length <= 80 && !/^(?:meeting|call|reminder|event)$/i.test(stripped)) {
    return stripped.charAt(0).toUpperCase() + stripped.slice(1);
  }

  if (eventKind === 'reminder') return 'Reminder';
  if (eventKind === 'dispatch') return 'Shipping dispatch';
  if (eventKind === 'deadline') return 'Deadline';
  return 'Meeting';
}

function splitMixedScheduleAndCommercial(
  text: string,
): { scheduleClause: string; nonScheduleClause: string } | null {
  // Detect independent mixed clauses like:
  // "Create a quote for SKU-123, 2 units, and remind me at 4 PM tomorrow to follow up."
  // "What is the price of HD-100 and schedule a call with Rishi tomorrow at 3 PM?"
  const splitters = [
    /\s*,?\s+\band\s+(?=(?:also\s+)?(?:remind\s+me|schedule|set\s+(?:a\s+)?reminder|add\s+(?:a\s+)?(?:meeting|reminder|call|event)|book\s+(?:a\s+)?(?:meeting|call)|yaad\s+dilana))/i,
    /\s*[;.]\s+(?=(?:also\s+)?(?:remind\s+me|schedule|set\s+(?:a\s+)?reminder|add\s+(?:a\s+)?(?:meeting|reminder|call|event)))/i,
    /\s*,?\s+\baur\s+(?=(?:remind\s+kar|schedule\s+kar|meeting\s+rakh|yaad\s+dila))/i,
  ];

  for (const re of splitters) {
    const m = re.exec(text);
    if (!m) continue;
    const left = text.slice(0, m.index).trim();
    const right = text.slice(m.index + m[0].length).trim();
    if (!left || !right) continue;

    // Ensure the left side is genuinely a non-schedule commercial/info task (not just "Kal 3:30 PM meeting schedule karo")
    const leftLooksCommercial =
      /\b(?:quote|quotation|price|stock|sku|unit|qty|units|catalog|compare|search|find|show|policy|email|draft|rfq|product|service)\b/i.test(
        left,
      );
    const leftIsSchedule = EXPLICIT_SCHEDULE_CREATE_RE.test(left);
    if (leftLooksCommercial && !leftIsSchedule && EXPLICIT_SCHEDULE_CREATE_RE.test(right)) {
      return { scheduleClause: right, nonScheduleClause: left };
    }
  }
  return null;
}

function emptyPlan(
  language: PlannerLanguage,
  decision: ScheduleDecision,
  reasonCode: string,
): SchedulePlan {
  return {
    intent: 'none',
    origin: 'chat_explicit',
    decision,
    reasonCode,
    language,
    isScheduleOnly: false,
    isMixedWithOtherTask: false,
    scheduleClauseText: null,
    remainingNonScheduleText: null,
    extractFromAttachment: false,
    directDocumentCommand: false,
    requestedDocRole: null,
    targetQuery: null,
    targetEntryId: null,
    targetOccurrenceKey: null,
    targetProposalId: null,
    snoozeMinutes: null,
    conditionalTriggerNote: null,
    candidate: null,
    temporal: null,
    missingFields: [],
    clarificationQuestion: null,
    proactiveReason: null,
    fingerprint: null,
  };
}

/**
 * Deterministic scheduling planner. Runs BEFORE generic retrieval & quote shortcuts.
 */
export function planScheduleFromTurn(input: {
  message: string;
  attachmentIds: readonly string[];
  anchorNowUtc: Date;
  timezone?: string | null;
  defaultDurationMinutes?: number;
  defaultReminderOffsetMinutes?: number;
  proactiveSuggestionsEnabled?: boolean;
  context?: ActiveScheduleContext;
}): SchedulePlan {
  const text = input.message.trim();
  const language = detectLanguage(text);
  const tz = input.timezone || DEFAULT_SCHEDULE_TIMEZONE;
  const defaultDur = input.defaultDurationMinutes ?? 30;
  const defaultRem = input.defaultReminderOffsetMinutes ?? 15;
  const ctx = input.context ?? {};

  if (!text) return emptyPlan(language, 'suppress', 'empty_message');

  // 0) Explicit negation ("don't schedule anything")
  if (NEGATION_SCHEDULE_RE.test(text)) {
    return emptyPlan(language, 'suppress', 'explicit_negation');
  }

  // 1) Email composition ("Write a polite email proposing a meeting on Friday.")
  //    Proposed email text is NEVER permission nor evidence of a confirmed meeting!
  if (EMAIL_COMPOSE_RE.test(text)) {
    return emptyPlan(language, 'suppress', 'compose_email_not_command');
  }

  // 2) Policy Q&A ("what is your delivery policy?")
  if (POLICY_OR_QA_RE.test(text) && !EXPLICIT_SCHEDULE_CREATE_RE.test(text)) {
    return emptyPlan(language, 'suppress', 'policy_qa');
  }

  // 3) Check reply to an active pending clarification ("Kal meeting rakh do." -> "4 PM" / "3:30 PM")
  if (input.attachmentIds.length === 0 && ctx.pendingClarification) {
    const pending = ctx.pendingClarification;
    const isFreshReply = !ctx.hasCompetingQuoteAction;
    if (isFreshReply && BARE_NO_RE.test(text)) {
      return {
        ...emptyPlan(language, 'commit', 'dismiss_pending_clarification'),
        intent: 'dismiss_proposal',
        isScheduleOnly: true,
        targetProposalId: pending.proposalId ?? null,
      };
    }
    const parsedReply = parseTemporalExpression(text, input.anchorNowUtc, tz);
    const resolvesMissing =
      (pending.missingFields.includes('time') && Boolean(parsedReply.localStartTime)) ||
      (pending.missingFields.includes('period') && Boolean(parsedReply.localStartTime)) ||
      (pending.missingFields.includes('date') && Boolean(parsedReply.localStartDate));

    if (isFreshReply && resolvesMissing && text.length <= 60) {
      const merged: ScheduleProposalCandidate = {
        ...pending.candidate,
        localStartDate: parsedReply.localStartDate ?? pending.candidate.localStartDate,
        localStartTime: parsedReply.localStartTime ?? pending.candidate.localStartTime,
        durationMinutes: parsedReply.durationMinutes ?? pending.candidate.durationMinutes ?? defaultDur,
        reminderOffsetMinutes:
          parsedReply.reminderOffsetMinutes ?? pending.candidate.reminderOffsetMinutes ?? defaultRem,
        timezone: parsedReply.explicitTimezone ?? pending.candidate.timezone ?? tz,
      };
      const stillMissing: string[] = [];
      if (!merged.localStartDate) stillMissing.push('date');
      if (!merged.dateOnly && !merged.localStartTime) stillMissing.push('time');

      return {
        ...emptyPlan(language, stillMissing.length === 0 ? 'commit' : 'clarify', 'resolved_pending_clarification'),
        intent: pending.intent,
        origin: 'chat_explicit',
        isScheduleOnly: true,
        scheduleClauseText: text,
        targetProposalId: pending.proposalId ?? null,
        candidate: merged,
        temporal: parsedReply,
        missingFields: stillMissing,
        clarificationQuestion:
          stillMissing.includes('time')
            ? language === 'hinglish'
              ? 'Kis time par schedule karun?'
              : 'What time should I schedule it for?'
            : null,
        fingerprint: makeFingerprint([merged.title, merged.localStartDate, merged.localStartTime]),
      };
    }
  }

  // 4) Bare "haan" / "yes" / "no" reply to ONE active unambiguous pending proposal
  if (input.attachmentIds.length === 0 && ctx.activeProposalId) {
    const isImmediateTurn =
      Boolean(ctx.activeProposalTurnId) &&
      ctx.activeProposalTurnId === ctx.lastTurnId &&
      !ctx.hasCompetingQuoteAction;

    if (BARE_YES_RE.test(text)) {
      if (isImmediateTurn) {
        return {
          ...emptyPlan(language, 'commit', 'explicit_consent_active_proposal'),
          intent: 'accept_proposal',
          isScheduleOnly: true,
          targetProposalId: ctx.activeProposalId,
        };
      }
      // Stale "yes" after intervening unrelated turn or competing quote question -> NEVER auto-accept!
      return emptyPlan(language, 'suppress', 'stale_or_competing_bare_yes');
    }

    if (BARE_NO_RE.test(text) && isImmediateTurn) {
      return {
        ...emptyPlan(language, 'commit', 'explicit_dismiss_active_proposal'),
        intent: 'dismiss_proposal',
        isScheduleOnly: true,
        targetProposalId: ctx.activeProposalId,
      };
    }
  }

  // 5) Attached document scheduling instruction ("Schedule the exact dispatch deadline in this PO")
  if (input.attachmentIds.length > 0 && EXPLICIT_DOC_SCHEDULE_RE.test(text)) {
    let requestedDocRole: string | null = null;
    if (/\bdispatch\b/i.test(text)) requestedDocRole = 'dispatch';
    else if (/\bdelivery\b/i.test(text)) requestedDocRole = 'delivery';
    else if (/\bpayment\b/i.test(text)) requestedDocRole = 'payment';
    else if (/\binstall(?:ation)?\b/i.test(text)) requestedDocRole = 'installation';
    else if (/\b(?:rfq|closing|submission)\b/i.test(text)) requestedDocRole = 'rfq_closing';
    else if (/\brenewal\b/i.test(text)) requestedDocRole = 'service_renewal';

    return {
      ...emptyPlan(language, 'commit', 'document_direct_schedule_instruction'),
      intent: 'create',
      origin: /\bpo\b|purchase\s+order/i.test(text) ? 'document_po' : 'document_other',
      isScheduleOnly: true,
      scheduleClauseText: text,
      extractFromAttachment: true,
      directDocumentCommand: true,
      requestedDocRole,
    };
  }

  // 6) Mixed independent clauses ("Create a quote for SKU-123, 2 units, and remind me at 4 PM tomorrow to follow up.")
  const mixed = input.attachmentIds.length === 0 ? splitMixedScheduleAndCommercial(text) : null;
  const activeScheduleText = mixed ? mixed.scheduleClause : text;

  // 7) Conditional unsupported trigger ("two days after the quote is issued")
  const condMatch = CONDITIONAL_EVENT_TRIGGER_RE.exec(activeScheduleText);
  if (condMatch && EXPLICIT_SCHEDULE_CREATE_RE.test(activeScheduleText)) {
    const note =
      language === 'hinglish'
        ? `Automatic trigger ("${condMatch[0]}") abhi supported nahi hai jab tak quote issue event verify na ho. Kya main kisi fixed date par reminder set kar doon?`
        : `I can't automatically trigger a schedule "${condMatch[0]}" until that issue event is recorded. Would you like to pick a fixed date instead?`;
    return {
      ...emptyPlan(language, 'clarify', 'unsupported_conditional_trigger'),
      intent: 'create',
      origin: 'chat_explicit',
      isScheduleOnly: !mixed,
      isMixedWithOtherTask: Boolean(mixed),
      scheduleClauseText: activeScheduleText,
      remainingNonScheduleText: mixed?.nonScheduleClause ?? null,
      conditionalTriggerNote: note,
      clarificationQuestion: note,
      missingFields: ['date'],
    };
  }

  // 8) Read / list schedule ("What's planned tomorrow?", "Show my schedule today")
  if (!mixed && input.attachmentIds.length === 0 && EXPLICIT_SCHEDULE_READ_RE.test(text)) {
    const temporal = parseTemporalExpression(text, input.anchorNowUtc, tz);
    return {
      ...emptyPlan(language, 'read', 'explicit_schedule_list'),
      intent: 'list',
      origin: 'chat_explicit',
      isScheduleOnly: true,
      scheduleClauseText: text,
      temporal,
    };
  }

  // 9) Free time / availability ("When am I free tomorrow?")
  if (!mixed && input.attachmentIds.length === 0 && EXPLICIT_FREE_TIME_RE.test(text)) {
    const temporal = parseTemporalExpression(text, input.anchorNowUtc, tz);
    return {
      ...emptyPlan(language, 'read', 'explicit_find_free_time'),
      intent: 'find_free_time',
      origin: 'chat_explicit',
      isScheduleOnly: true,
      scheduleClauseText: text,
      temporal,
    };
  }

  // 10) Snooze reminder ("Snooze for 20 minutes")
  if (!mixed && input.attachmentIds.length === 0 && EXPLICIT_SNOOZE_RE.test(text)) {
    const minMatch = /\b(\d{1,3})\s*(?:min(?:ute)?s?|m)\b/i.exec(text);
    const hrMatch = /\b(\d{1,2})\s*(?:hour|hr)s?\b/i.exec(text);
    const snoozeMinutes = minMatch ? Number(minMatch[1]) : hrMatch ? Number(hrMatch[1]) * 60 : 15;
    return {
      ...emptyPlan(language, 'commit', 'explicit_snooze'),
      intent: 'snooze',
      origin: 'chat_explicit',
      isScheduleOnly: true,
      scheduleClauseText: text,
      targetEntryId: ctx.activeEntryId ?? null,
      targetOccurrenceKey: ctx.activeOccurrenceKey ?? null,
      snoozeMinutes: Math.max(1, Math.min(1440, snoozeMinutes)),
    };
  }

  // 11) Reschedule / Move ("Move the Rishi one to 5 PM.")
  if (!mixed && input.attachmentIds.length === 0 && EXPLICIT_RESCHEDULE_RE.test(text)) {
    const temporal = parseTemporalExpression(text, input.anchorNowUtc, tz);
    const targetM =
      /\b(?:move|reschedule|shift|postpone|push|change\s+the\s+time\s+of|update)\s+(?:the\s+|my\s+)?(.+?)\s+(?:to|at|for|pe|par)\b/i.exec(
        text,
      );
    const rawTarget = (targetM?.[1] ?? '')
      .replace(/\b(?:one|meeting|call|event|reminder|appointment)\b/gi, '')
      .trim();

    // Try matching against lastListedEntries in thread memory
    const listed = ctx.lastListedEntries ?? [];
    const matched = rawTarget
      ? listed.filter(
          (e) =>
            e.title.toLowerCase().includes(rawTarget.toLowerCase()) ||
            (e.clientLabel && e.clientLabel.toLowerCase().includes(rawTarget.toLowerCase())),
        )
      : listed.length === 1
        ? listed
        : [];

    if (matched.length > 1) {
      return {
        ...emptyPlan(language, 'clarify', 'ambiguous_reschedule_target'),
        intent: 'reschedule',
        origin: 'chat_explicit',
        isScheduleOnly: true,
        scheduleClauseText: text,
        targetQuery: rawTarget || null,
        temporal,
        missingFields: ['target'],
        clarificationQuestion: `I found ${matched.length} matching entries (${matched.map((m) => m.title).join(', ')}). Which one should I move?`,
      };
    }

    const chosen = matched[0] ?? null;
    if (!temporal.localStartTime && !temporal.localStartDate) {
      return {
        ...emptyPlan(language, 'clarify', 'missing_reschedule_time'),
        intent: 'reschedule',
        origin: 'chat_explicit',
        isScheduleOnly: true,
        scheduleClauseText: text,
        targetQuery: rawTarget || null,
        targetEntryId: chosen?.entryId ?? ctx.activeEntryId ?? null,
        targetOccurrenceKey: chosen?.occurrenceKey ?? ctx.activeOccurrenceKey ?? null,
        temporal,
        missingFields: ['time'],
        clarificationQuestion: 'What new date or time should I move it to?',
      };
    }

    return {
      ...emptyPlan(language, 'commit', 'explicit_reschedule'),
      intent: 'reschedule',
      origin: 'chat_explicit',
      isScheduleOnly: true,
      scheduleClauseText: text,
      targetQuery: rawTarget || null,
      targetEntryId: chosen?.entryId ?? (rawTarget ? null : (ctx.activeEntryId ?? null)),
      targetOccurrenceKey: chosen?.occurrenceKey ?? (rawTarget ? null : (ctx.activeOccurrenceKey ?? null)),
      temporal,
    };
  }

  // 12) Cancel ("Cancel tomorrow's meeting with Rishi")
  if (!mixed && input.attachmentIds.length === 0 && EXPLICIT_CANCEL_RE.test(text)) {
    const temporal = parseTemporalExpression(text, input.anchorNowUtc, tz);
    const client = extractClientLabel(text);
    return {
      ...emptyPlan(language, 'commit', 'explicit_cancel'),
      intent: 'cancel',
      origin: 'chat_explicit',
      isScheduleOnly: true,
      scheduleClauseText: text,
      targetQuery: client,
      targetEntryId: !client && !temporal.localStartDate ? (ctx.activeEntryId ?? null) : null,
      targetOccurrenceKey: !client && !temporal.localStartDate ? (ctx.activeOccurrenceKey ?? null) : null,
      temporal,
    };
  }

  // 13) Complete ("Mark the Rishi call as done")
  if (!mixed && input.attachmentIds.length === 0 && EXPLICIT_COMPLETE_RE.test(text)) {
    const client = extractClientLabel(text);
    return {
      ...emptyPlan(language, 'commit', 'explicit_complete'),
      intent: 'complete',
      origin: 'chat_explicit',
      isScheduleOnly: true,
      scheduleClauseText: text,
      targetQuery: client,
      targetEntryId: !client ? (ctx.activeEntryId ?? null) : null,
      targetOccurrenceKey: !client ? (ctx.activeOccurrenceKey ?? null) : null,
    };
  }

  // 14) Explicit direct instruction to create a schedule entry or reminder
  if (EXPLICIT_SCHEDULE_CREATE_RE.test(activeScheduleText)) {
    const temporal = parseTemporalExpression(activeScheduleText, input.anchorNowUtc, tz);
    const isPointReminder =
      /\b(?:remind\s+me|set\s+(?:a\s+)?reminder|yaad\s+dilana|yaad\s+dila)\b/i.test(activeScheduleText) &&
      !/\b(?:meeting|call\s+with\s+\w+\s+for\s+\d+|demo|schedule\s+(?:a\s+)?meeting|meeting\s+rakh)\b/i.test(
        activeScheduleText,
      );
    const isDispatch = /\b(?:dispatch|ship|shipping|delivery\s+deadline)\b/i.test(activeScheduleText);
    const isDeadline = /\b(?:deadline|due\s+date)\b/i.test(activeScheduleText);
    const eventKind: ScheduleEventKind = isPointReminder
      ? 'reminder'
      : isDispatch
        ? 'dispatch'
        : isDeadline
          ? 'deadline'
          : 'meeting';

    const clientLabel = extractClientLabel(activeScheduleText);
    const title = extractCleanTitle(activeScheduleText, eventKind, clientLabel, temporal);
    const { categoryKey, categoryLabel, platformKey } = inferCategoryAndPlatform(activeScheduleText, eventKind);

    const effectiveTz = temporal.explicitTimezone ?? tz;
    const durationMinutes =
      eventKind === 'reminder'
        ? 0
        : temporal.dateOnly
          ? null
          : (temporal.durationMinutes ?? defaultDur);

    const reminderOffsetMinutes =
      eventKind === 'reminder'
        ? 0
        : temporal.reminderOffsetMinutes !== null
          ? temporal.reminderOffsetMinutes
          : defaultRem;

    const candidate: ScheduleProposalCandidate = {
      title,
      eventKind,
      categoryKey,
      categoryLabel,
      platformKey,
      localStartDate: temporal.localStartDate,
      localStartTime: temporal.localStartTime,
      durationMinutes,
      dateOnly: temporal.dateOnly || (eventKind === 'deadline' && !temporal.localStartTime),
      allDay: temporal.allDay,
      timezone: effectiveTz,
      reminderEnabled: true,
      reminderOffsetMinutes,
      notes: null,
      clientLabel,
      location: null,
      rrule: temporal.rrule,
    };

    // Validate invalid calendar date -> clarify (never silently roll forward or drop!)
    if (temporal.invalidDateRaw) {
      return {
        ...emptyPlan(language, 'clarify', 'invalid_calendar_date'),
        intent: 'create',
        origin: 'chat_explicit',
        isScheduleOnly: !mixed,
        isMixedWithOtherTask: Boolean(mixed),
        scheduleClauseText: activeScheduleText,
        remainingNonScheduleText: mixed?.nonScheduleClause ?? null,
        candidate,
        temporal,
        missingFields: ['date'],
        clarificationQuestion: `"${temporal.invalidDateRaw}" is not a valid calendar date. Which date should I use?`,
      };
    }

    // Ambiguous AM/PM ("kal 5 baje")
    if (temporal.ambiguousPeriod && temporal.ambiguousHourRaw !== null) {
      const dateStr = temporal.localStartDate ? formatShortHumanDate(temporal.localStartDate) : 'that day';
      return {
        ...emptyPlan(language, 'clarify', 'ambiguous_am_pm'),
        intent: 'create',
        origin: 'chat_explicit',
        isScheduleOnly: !mixed,
        isMixedWithOtherTask: Boolean(mixed),
        scheduleClauseText: activeScheduleText,
        remainingNonScheduleText: mixed?.nonScheduleClause ?? null,
        candidate,
        temporal,
        missingFields: ['period'],
        clarificationQuestion:
          language === 'hinglish'
            ? `${dateStr} ko ${temporal.ambiguousHourRaw}:00 AM (subah) ya ${temporal.ambiguousHourRaw}:00 PM (shaam)?`
            : `Did you mean ${temporal.ambiguousHourRaw}:00 AM or ${temporal.ambiguousHourRaw}:00 PM on ${dateStr}?`,
      };
    }

    // Missing date or time -> retain supplied facts & ask ONLY the smallest missing detail!
    const missingFields: string[] = [];
    if (!candidate.localStartDate) missingFields.push('date');
    if (!candidate.dateOnly && !candidate.localStartTime) missingFields.push('time');

    if (missingFields.length > 0) {
      let question: string;
      if (missingFields.length === 1 && missingFields[0] === 'time') {
        const isTomorrow = temporal.rawMatchedSpans.includes('tomorrow');
        question =
          language === 'hinglish'
            ? isTomorrow
              ? 'Kal kis time par?'
              : 'Kis time par?'
            : language === 'hi'
              ? isTomorrow
                ? 'कल किस समय पर?'
                : 'किस समय पर?'
              : isTomorrow
                ? 'What time tomorrow?'
                : 'What time should I schedule it?';
      } else if (missingFields.length === 1 && missingFields[0] === 'date') {
        question =
          language === 'hinglish'
            ? 'Kis date par schedule karun?'
            : 'Which date should I schedule it for?';
      } else {
        question =
          language === 'hinglish'
            ? 'Kis date aur time par schedule karun?'
            : 'What date and time should I schedule this for?';
      }

      return {
        ...emptyPlan(language, 'clarify', 'missing_required_time_or_date'),
        intent: 'create',
        origin: 'chat_explicit',
        isScheduleOnly: !mixed,
        isMixedWithOtherTask: Boolean(mixed),
        scheduleClauseText: activeScheduleText,
        remainingNonScheduleText: mixed?.nonScheduleClause ?? null,
        candidate,
        temporal,
        missingFields,
        clarificationQuestion: question,
      };
    }

    // Past date guard: never silently roll a past date forward!
    if (temporal.isExplicitPastDate) {
      return {
        ...emptyPlan(language, 'clarify', 'explicit_past_date'),
        intent: 'create',
        origin: 'chat_explicit',
        isScheduleOnly: !mixed,
        isMixedWithOtherTask: Boolean(mixed),
        scheduleClauseText: activeScheduleText,
        remainingNonScheduleText: mixed?.nonScheduleClause ?? null,
        candidate,
        temporal,
        missingFields: ['date'],
        clarificationQuestion: `${candidate.localStartDate} is in the past. Did you mean an upcoming date instead?`,
      };
    }

    // All required fields verified -> COMMIT!
    return {
      ...emptyPlan(language, 'commit', 'direct_authorized_instruction'),
      intent: 'create',
      origin: 'chat_explicit',
      isScheduleOnly: !mixed,
      isMixedWithOtherTask: Boolean(mixed),
      scheduleClauseText: activeScheduleText,
      remainingNonScheduleText: mixed?.nonScheduleClause ?? null,
      candidate,
      temporal,
      fingerprint: makeFingerprint([
        candidate.eventKind,
        candidate.clientLabel ?? candidate.title,
        candidate.localStartDate,
        candidate.localStartTime ?? 'date_only',
      ]),
    };
  }

  // 15) Proactive suggestion evaluation (6 gates: commitment, reliable timing, relevance, trust, novelty, interruption)
  if (
    input.proactiveSuggestionsEnabled !== false &&
    !SUMMARY_ONLY_RE.test(text) &&
    !HYPOTHETICAL_RE.test(text) &&
    INFERRED_COMMITMENT_RE.test(text)
  ) {
    const temporal = parseTemporalExpression(text, input.anchorNowUtc, tz);
    // Gate 2 (Reliable timing): unambiguous future date + time (or clearly labeled future date), no invalid date, not past
    if (
      temporal.localStartDate &&
      !temporal.invalidDateRaw &&
      !temporal.isExplicitPastDate &&
      !temporal.ambiguousPeriod
    ) {
      const clientLabel = extractClientLabel(text);
      const isDispatch = /\b(?:dispatch|delivery)\b/i.test(text);
      const eventKind: ScheduleEventKind = isDispatch ? 'dispatch' : 'meeting';
      const title = extractCleanTitle(text, eventKind, clientLabel, temporal);
      const { categoryKey, categoryLabel, platformKey } = inferCategoryAndPlatform(text, eventKind);
      const effectiveTz = temporal.explicitTimezone ?? tz;

      const candidate: ScheduleProposalCandidate = {
        title,
        eventKind,
        categoryKey,
        categoryLabel,
        platformKey,
        localStartDate: temporal.localStartDate,
        localStartTime: temporal.localStartTime,
        durationMinutes: temporal.localStartTime ? (temporal.durationMinutes ?? defaultDur) : null,
        dateOnly: !temporal.localStartTime,
        allDay: false,
        timezone: effectiveTz,
        reminderEnabled: true,
        reminderOffsetMinutes: temporal.reminderOffsetMinutes ?? defaultRem,
        notes: null,
        clientLabel,
        location: null,
        rrule: temporal.rrule,
      };

      const humanDate = formatShortHumanDate(temporal.localStartDate, true);
      const timeSuffix = temporal.localStartTime
        ? ` at ${(() => {
            const [h, m] = temporal.localStartTime.split(':').map(Number);
            const p = h >= 12 ? 'PM' : 'AM';
            const h12 = h % 12 || 12;
            return m === 0 ? `${h12} ${p}` : `${h12}:${String(m).padStart(2, '0')} ${p}`;
          })()} ${effectiveTz === 'Asia/Kolkata' ? 'IST' : effectiveTz}`
        : '';

      return {
        ...emptyPlan(language, 'propose', 'proactive_confirmed_commitment'),
        intent: 'create',
        origin: 'chat_inferred',
        isScheduleOnly: true,
        scheduleClauseText: text,
        candidate,
        temporal,
        proactiveReason: `Should I add the ${candidate.title} for ${humanDate}${timeSuffix}?`,
        fingerprint: makeFingerprint([
          'proactive',
          candidate.eventKind,
          candidate.clientLabel ?? candidate.title,
          candidate.localStartDate,
          candidate.localStartTime ?? 'date_only',
        ]),
      };
    }
  }

  return emptyPlan(language, 'suppress', 'no_scheduling_intent');
}
