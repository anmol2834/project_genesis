/**
 * Channel-independent ingestion & buyer-safe draft adapters for WhatsApp and Email.
 *
 * Prepared for future live channel integrations (no outbound delivery in this phase):
 *  - Account / mailbox binding derives workspaceId and forces buyer-safe audience
 *    for external/unknown senders.
 *  - Deduplicates inbound events on (workspace_id, channel, account_id, external_event_id).
 *  - Detects and safely ignores out-of-order older events on the same external thread.
 *  - Strips quoted email reply chains so historical quoted text cannot override current intent.
 *  - Produces buyer-safe response drafts (never sends live messages).
 */
import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { one } from '../../knowledge/knowledge.db.js';
import type { TrustedScope } from '../dto/conversation.contracts.js';
import { ConversationService, type PersistedTurnView } from '../services/conversation.service.js';

export interface InboundChannelEvent {
  workspaceId: string;
  channel: 'whatsapp' | 'email';
  accountId: string;
  externalEventId: string;
  externalThreadRef: string;
  senderBindingId: string | null;
  eventTimestamp: string;
  subject?: string | null;
  rawBody: string;
  attachmentIds?: string[];
}

export interface ChannelDraftResult {
  status: 'processed' | 'duplicate' | 'out_of_order_ignored';
  channel: 'whatsapp' | 'email';
  threadId: string | null;
  turnId: string | null;
  draft: {
    subject?: string;
    body: string;
    effectiveAudience: 'buyer';
    requiresHumanApproval: true;
  } | null;
  turn?: PersistedTurnView;
}

/**
 * Strips quoted email threads ("On ... wrote:", "> ...", "-----Original Message-----",
 * Outlook "From: ... Sent: ... To: ...") so old quoted prices/clauses are not
 * treated as the buyer's current request.
 */
export function stripQuotedEmailReply(rawBody: string): string {
  const lines = rawBody.replace(/\r\n/g, '\n').split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (/^On .+ wrote:$/i.test(t)) break;
    if (/^-{3,}\s*Original Message\s*-{3,}$/i.test(t)) break;
    if (/^From:\s+.+@.+$/i.test(t) && kept.length > 0) break;
    if (/^_{5,}$/.test(t) && kept.length > 0) break;
    if (t.startsWith('>')) continue;
    kept.push(line);
  }
  const cleaned = kept.join('\n').trim();
  return cleaned || rawBody.trim();
}

/** Formats a concise WhatsApp-ready buyer-safe draft (no raw internal JSON, bounded length). */
export function formatWhatsAppBuyerDraft(answerText: string): string {
  return answerText
    .replace(/\*\*/g, '*')
    .replace(/\[ev:[0-9a-f-]{36}\]/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 3500);
}

/** Formats an Email-ready buyer-safe reply draft. */
export function formatEmailBuyerDraft(subject: string | null | undefined, answerText: string): { subject: string; body: string } {
  const cleanSubject = subject?.trim()
    ? /^re:/i.test(subject.trim())
      ? subject.trim()
      : `Re: ${subject.trim()}`
    : 'Re: Your enquiry';
  const body = answerText.replace(/\[ev:[0-9a-f-]{36}\]/gi, '').trim();
  return { subject: cleanSubject, body };
}

@Injectable()
export class ChannelAdapterService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(ConversationService) private readonly conversations: ConversationService,
  ) {}

  async handleInboundEvent(event: InboundChannelEvent): Promise<ChannelDraftResult> {
    const ws = event.workspaceId;
    const payloadHash = createHash('sha256')
      .update(JSON.stringify([event.channel, event.accountId, event.externalEventId, event.externalThreadRef, event.rawBody]))
      .digest('hex');

    // 1) Dedupe & out-of-order check in one tenant-scoped transaction
    const gate = await this.database.withTenant(ws, async (tx) => {
      const existing = await one<{ id: string; thread_id: string | null; turn_id: string | null; status: string }>(
        tx,
        sql`SELECT id, thread_id, turn_id, status
            FROM channel_events
            WHERE workspace_id = ${ws} AND channel = ${event.channel}
              AND account_id = ${event.accountId} AND external_event_id = ${event.externalEventId}`,
      );
      if (existing) {
        return { action: 'duplicate' as const, threadId: existing.thread_id, turnId: existing.turn_id };
      }

      const latestOnThread = await one<{ max_ts: string | null }>(
        tx,
        sql`SELECT max(event_timestamp)::text AS max_ts
            FROM channel_events
            WHERE workspace_id = ${ws} AND channel = ${event.channel}
              AND account_id = ${event.accountId} AND external_thread_ref = ${event.externalThreadRef}
              AND status = 'processed'`,
      );
      if (latestOnThread?.max_ts && new Date(event.eventTimestamp).getTime() < new Date(latestOnThread.max_ts).getTime()) {
        await tx.execute(sql`
          INSERT INTO channel_events (
            workspace_id, channel, account_id, external_event_id, external_thread_ref,
            sender_binding_id, event_timestamp, payload_hash, status
          ) VALUES (
            ${ws}, ${event.channel}, ${event.accountId}, ${event.externalEventId}, ${event.externalThreadRef},
            ${event.senderBindingId}, ${event.eventTimestamp}::timestamptz, ${payloadHash}, 'out_of_order_ignored'
          ) ON CONFLICT (workspace_id, channel, account_id, external_event_id) DO NOTHING`);
        return { action: 'out_of_order_ignored' as const, threadId: null, turnId: null };
      }

      await tx.execute(sql`
        INSERT INTO channel_events (
          workspace_id, channel, account_id, external_event_id, external_thread_ref,
          sender_binding_id, event_timestamp, payload_hash, status
        ) VALUES (
          ${ws}, ${event.channel}, ${event.accountId}, ${event.externalEventId}, ${event.externalThreadRef},
          ${event.senderBindingId}, ${event.eventTimestamp}::timestamptz, ${payloadHash}, 'accepted'
        ) ON CONFLICT (workspace_id, channel, account_id, external_event_id) DO NOTHING`);
      return { action: 'process' as const };
    });

    if (gate.action === 'duplicate') {
      return {
        status: 'duplicate',
        channel: event.channel,
        threadId: gate.threadId,
        turnId: gate.turnId,
        draft: null,
      };
    }
    if (gate.action === 'out_of_order_ignored') {
      return {
        status: 'out_of_order_ignored',
        channel: event.channel,
        threadId: null,
        turnId: null,
        draft: null,
      };
    }

    // 2) Resolve/create external thread binding and clean message text
    const thread = await this.conversations.createThread(ws, null, {
      title: event.subject?.trim() || `${event.channel.toUpperCase()} ${event.externalThreadRef}`,
      defaultAudience: 'buyer',
      channel: event.channel,
      externalAccountId: event.accountId,
      externalThreadRef: event.externalThreadRef,
    });

    const cleanMessage = event.channel === 'email' ? stripQuotedEmailReply(event.rawBody) : event.rawBody.trim();

    // 3) Unknown / external sender is ALWAYS strictly restricted to buyer scope
    const scope: TrustedScope = {
      workspaceId: ws,
      actorId: null,
      effectiveAudience: 'buyer',
      capabilities: ['knowledge.read'],
      currentTime: new Date().toISOString(),
      channel: event.channel,
    };

    const turn = await this.conversations.submitTurn(
      scope,
      {
        requestId: `${event.channel}:${event.externalEventId}`,
        threadId: thread.id,
        message: cleanMessage,
        attachmentIds: event.attachmentIds ?? [],
        requestedAudience: 'buyer',
      },
      { externalEventId: event.externalEventId },
    );

    await this.database.withTenant(ws, (tx) =>
      tx.execute(sql`
        UPDATE channel_events
        SET thread_id = ${thread.id}, turn_id = ${turn.id}, status = 'processed', processed_at = now()
        WHERE workspace_id = ${ws} AND channel = ${event.channel}
          AND account_id = ${event.accountId} AND external_event_id = ${event.externalEventId}`),
    );

    const rawAnswer = turn.answerText ?? '';
    const formatted =
      event.channel === 'whatsapp'
        ? { body: formatWhatsAppBuyerDraft(rawAnswer) }
        : formatEmailBuyerDraft(event.subject, rawAnswer);

    return {
      status: 'processed',
      channel: event.channel,
      threadId: thread.id,
      turnId: turn.id,
      draft: {
        ...formatted,
        effectiveAudience: 'buyer',
        requiresHumanApproval: true,
      },
      turn,
    };
  }
}
