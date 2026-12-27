import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Optional, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RequireWorkspace } from '../../../common/decorators/auth-policy.decorator.js';
import { CurrentUser, CurrentWorkspace } from '../../../common/decorators/current.decorator.js';
import { apiError } from '../../../common/utils/api-error.js';
import { parseUploadChunkHeaders } from '../../../infrastructure/storage/chunked-upload.js';
import type { AuthContext } from '../../identity/auth.types.js';
import type { WorkspaceAccess } from '../../workspaces/workspace.types.js';
import { type Audience, turnInputSchema, type TurnInput } from '../dto/conversation.contracts.js';
import { ConversationAttachmentService } from '../services/conversation-attachment.service.js';
import {
  commitWorkflowActionSchema,
  ConversationWorkflowService,
  startQuoteFromSelectionSchema,
} from '../services/conversation-workflow.service.js';
import { WorkspaceTemplateService } from '../../quotations/services/workspace-template.service.js';
import { ConversationService } from '../services/conversation.service.js';
import { ResultSessionService } from '../services/result-session.service.js';
import { actorScopeFromAccess } from '../thread-access.js';

const uuid = z.string().uuid();
const audienceSchema = z.enum(['buyer', 'internal']).default('buyer');
const idemKey = z.string().trim().regex(/^[A-Za-z0-9_:-]{6,120}$/);

const requestIdOf = (req: FastifyRequest) => (typeof req.id === 'string' ? req.id : undefined);

function authorizeAudience(access: WorkspaceAccess, requested: Audience): Audience {
  if (requested === 'internal' && !access.capabilities.includes('knowledge.read_internal')) {
    throw apiError(
      HttpStatus.FORBIDDEN,
      'internal_projection_denied',
      'Your role does not permit viewing internal-only knowledge.',
    );
  }
  return requested;
}

@ApiTags('conversations')
@Controller({ path: 'workspaces/:workspaceId/conversations', version: '1' })
export class ConversationsController {
  constructor(
    @Inject(ConversationService) private readonly conversations: ConversationService,
    @Inject(ConversationAttachmentService) private readonly attachments: ConversationAttachmentService,
    @Inject(ResultSessionService) private readonly resultSessions: ResultSessionService,
    @Inject(ConversationWorkflowService) private readonly workflows: ConversationWorkflowService,
    @Optional() @Inject(WorkspaceTemplateService) private readonly workspaceTemplates?: WorkspaceTemplateService,
  ) {}

  /* ------------------------------------------------------ Threads ------- */

  @RequireWorkspace('knowledge.read')
  @Get('threads')
  listThreads(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ limit: z.coerce.number().int().min(1).max(100).optional() }) }) query: { limit?: number },
  ) {
    return this.conversations.listThreads(access.workspaceId, query.limit, actorScopeFromAccess(user.userId, access));
  }

  @RequireWorkspace('knowledge.read')
  @Post('threads')
  createThread(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({
      schema: z.object({
        title: z.string().trim().min(1).max(140).optional(),
        defaultAudience: audienceSchema,
      }),
    })
    body: { title?: string; defaultAudience: Audience },
  ) {
    const audience = authorizeAudience(access, body.defaultAudience);
    return this.conversations.createThread(access.workspaceId, user.userId, {
      title: body.title,
      defaultAudience: audience,
      channel: 'workspace_chat',
    });
  }

  @RequireWorkspace('knowledge.read')
  @Get('threads/:threadId')
  getThread(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('threadId', { schema: uuid }) threadId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Audience },
  ) {
    return this.conversations.getThread(
      access.workspaceId,
      threadId,
      authorizeAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
  }

  /* --------------------------------------------------- Attachments ------ */

  @RequireWorkspace('knowledge.read')
  @Post('attachments/grant')
  grantAttachment(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({
      schema: z.object({
        fileName: z.string().trim().min(1).max(255),
        sizeBytes: z.number().int().positive(),
        contentType: z.string().trim().max(120).optional(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
        threadId: uuid.nullable().optional(),
        idempotencyKey: idemKey,
      }),
    })
    body: {
      fileName: string;
      sizeBytes: number;
      contentType?: string;
      sha256?: string;
      threadId?: string | null;
      idempotencyKey: string;
    },
    @Req() req: FastifyRequest,
  ) {
    return this.attachments.grant(
      access.workspaceId,
      user.userId,
      body,
      requestIdOf(req),
      access.capabilities.includes('conversations.view_all'),
    );
  }

  @RequireWorkspace('knowledge.read')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Put('attachments/:attachmentId/content')
  uploadAttachmentBytes(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('attachmentId', { schema: uuid }) attachmentId: string,
    @Req() req: FastifyRequest,
  ) {
    const raw = req.body;
    const buffer = Buffer.isBuffer(raw) ? raw : typeof raw === 'string' ? Buffer.from(raw, 'utf8') : Buffer.alloc(0);
    const chunkMeta = parseUploadChunkHeaders(req.headers);
    return this.attachments.uploadBytes(access.workspaceId, user.userId, attachmentId, buffer, chunkMeta);
  }

  @RequireWorkspace('knowledge.read')
  @Post('attachments/:attachmentId/finalize')
  @HttpCode(200)
  finalizeAttachment(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('attachmentId', { schema: uuid }) attachmentId: string,
    @Req() req: FastifyRequest,
  ) {
    return this.attachments.finalize(access.workspaceId, user.userId, attachmentId, requestIdOf(req));
  }

  /* -------------------------------------------------------- Turns ------- */

  @RequireWorkspace('knowledge.read')
  @Throttle({ default: { limit: 40, ttl: 60_000 } })
  @Post('turns')
  async submitTurn(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: turnInputSchema }) body: TurnInput,
  ) {
    // Strict compulsory gate: workspace must select or design a quotation template before using chat
    if (this.workspaceTemplates) {
      const hasTemplate = await this.workspaceTemplates.hasSelectedTemplate(access.workspaceId);
      if (!hasTemplate) {
        throw apiError(
          HttpStatus.PRECONDITION_REQUIRED,
          'template_selection_required',
          'Please select or design a quotation template on the Templates page before using ProxiPilot Chat.',
        );
      }
    }
    const effectiveAudience = authorizeAudience(access, body.requestedAudience);
    return this.conversations.submitTurn(
      {
        workspaceId: access.workspaceId,
        actorId: user.userId,
        effectiveAudience,
        capabilities: access.capabilities,
        currentTime: new Date().toISOString(),
        channel: 'workspace_chat',
      },
      body,
    );
  }

  @RequireWorkspace('knowledge.read')
  @Get('turns/:turnId')
  getTurn(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('turnId', { schema: uuid }) turnId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Audience },
  ) {
    return this.conversations.getTurn(
      access.workspaceId,
      turnId,
      authorizeAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
  }

  /**
   * Resumable turn progress events: supports both live SSE streaming with
   * `afterSeq` replay + zero-held-DB-connection event bus subscription, and
   * JSON polling fallback (`?format=json&afterSeq=0`).
   */
  @RequireWorkspace('knowledge.read')
  @Get('turns/:turnId/events')
  async turnEvents(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('turnId', { schema: uuid }) turnId: string,
    @Query({
      schema: z.object({
        audience: audienceSchema,
        afterSeq: z.coerce.number().int().min(0).default(0),
        format: z.enum(['sse', 'json']).default('json'),
      }),
    })
    query: { audience: Audience; afterSeq: number; format: 'sse' | 'json' },
    @Res() reply: FastifyReply,
  ) {
    const audience = authorizeAudience(access, query.audience);
    const { turn, events } = await this.conversations.getTurnEventsSnapshot(
      access.workspaceId,
      turnId,
      audience,
      query.afterSeq,
      actorScopeFromAccess(user.userId, access),
    );
    if (query.format === 'json') {
      const isTerminal =
        turn.status === 'completed' ||
        turn.status === 'partial' ||
        turn.status === 'failed' ||
        turn.status === 'cancelled';
      return reply.send({
        turnId,
        afterSeq: query.afterSeq,
        turnStatus: turn.status,
        ...(isTerminal ? { turn } : {}),
        events,
      });
    }

    const isTerminalStatus =
      turn.status === 'completed' ||
      turn.status === 'partial' ||
      turn.status === 'failed' ||
      turn.status === 'cancelled';

    const formatFrame = (e: {
      seq: number;
      event_type: string;
      label: string;
      payload: Record<string, unknown>;
      created_at: string;
    }) => `id: ${e.seq}\nevent: ${e.event_type}\ndata: ${JSON.stringify(e)}\n\n`;

    if (isTerminalStatus) {
      const ssePayload = events.map(formatFrame).join('');
      const doneFrame = `event: done\ndata: ${JSON.stringify({ turnId, status: turn.status, turn })}\n\n`;
      return reply
        .header('Content-Type', 'text/event-stream; charset=utf-8')
        .header('Cache-Control', 'no-cache, no-transform')
        .header('X-Accel-Buffering', 'no')
        .send(ssePayload + doneFrame);
    }

    // Live SSE stream for an in-flight turn: zero held DB connection!
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    // Emit an explicit connected event immediately so clients confirm live streaming
    // and never trigger redundant JSON polling while SSE is healthy.
    raw.write(`event: connected\ndata: ${JSON.stringify({ turnId, status: turn.status })}\n\n`);

    let lastSeq = query.afterSeq;
    for (const ev of events) {
      if (ev.seq > lastSeq) {
        lastSeq = ev.seq;
        raw.write(formatFrame(ev));
      }
    }

    let closed = false;
    let unsubscribe = () => {};
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let maxDurationTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      unsubscribe();
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (maxDurationTimer) clearTimeout(maxDurationTimer);
      if (!raw.writableEnded) {
        try {
          raw.end();
        } catch {
          // ignore already-closed socket
        }
      }
    };

    unsubscribe = this.conversations.subscribeTurnEvents(access.workspaceId, turnId, (ev) => {
      if (closed) return;
      if (ev.seq <= lastSeq) return;
      lastSeq = ev.seq;
      try {
        const isTerminal =
          ev.event_type === 'completed' || ev.event_type === 'failed' || ev.event_type === 'cancelled';
        const committedTurn = isTerminal && ev.payload && 'turn' in ev.payload ? ev.payload.turn : undefined;
        const safePayload =
          committedTurn !== undefined
            ? Object.fromEntries(Object.entries(ev.payload).filter(([k]) => k !== 'turn'))
            : ev.payload;
        raw.write(formatFrame({ ...ev, payload: safePayload }));
        if (isTerminal) {
          const finalStatus =
            typeof safePayload?.status === 'string' ? safePayload.status : ev.event_type;
          raw.write(
            `event: done\ndata: ${JSON.stringify({
              turnId,
              status: finalStatus,
              ...(committedTurn ? { turn: committedTurn } : {}),
            })}\n\n`,
          );
          cleanup();
        }
      } catch {
        cleanup();
      }
    });

    heartbeatTimer = setInterval(() => {
      if (closed || raw.writableEnded) {
        cleanup();
        return;
      }
      try {
        raw.write(': heartbeat\n\n');
      } catch {
        cleanup();
      }
    }, 15_000);
    heartbeatTimer.unref?.();

    maxDurationTimer = setTimeout(() => {
      if (!closed && !raw.writableEnded) {
        try {
          raw.write(`event: reconnect\ndata: ${JSON.stringify({ turnId, afterSeq: lastSeq })}\n\n`);
        } catch {
          // ignore
        }
      }
      cleanup();
    }, 120_000);
    maxDurationTimer.unref?.();

    raw.on('close', cleanup);
    raw.on('error', cleanup);
    return reply;
  }

  @RequireWorkspace('knowledge.read')
  @Post('turns/:turnId/cancel')
  @HttpCode(200)
  cancelTurn(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('turnId', { schema: uuid }) turnId: string,
  ) {
    return this.conversations.cancelTurn(
      access.workspaceId,
      user.userId,
      turnId,
      access.capabilities.includes('conversations.view_all'),
    );
  }

  @RequireWorkspace('knowledge.read')
  @Post('turns/:turnId/retry')
  @HttpCode(200)
  retryTurn(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('turnId', { schema: uuid }) turnId: string,
    @Body({
      schema: z.object({
        requestedAudience: audienceSchema,
        requirementIds: z.array(z.string().min(1).max(60)).max(20).optional(),
      }),
    })
    body: { requestedAudience: Audience; requirementIds?: string[] },
  ) {
    const effectiveAudience = authorizeAudience(access, body.requestedAudience);
    return this.conversations.retryTurn(
      {
        workspaceId: access.workspaceId,
        actorId: user.userId,
        effectiveAudience,
        capabilities: access.capabilities,
        currentTime: new Date().toISOString(),
        channel: 'workspace_chat',
      },
      turnId,
      body.requirementIds,
    );
  }

  @RequireWorkspace('knowledge.read')
  @Post('turns/:turnId/buyer-draft')
  @HttpCode(200)
  buyerSafeDraft(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('turnId', { schema: uuid }) turnId: string,
    @Body({ schema: z.object({ sourceAudience: audienceSchema }) }) body: { sourceAudience: Audience },
  ) {
    const sourceAudience = authorizeAudience(access, body.sourceAudience);
    return this.conversations.buildBuyerSafeDraftFromTurn(
      {
        workspaceId: access.workspaceId,
        actorId: user.userId,
        effectiveAudience: sourceAudience,
        capabilities: access.capabilities,
        currentTime: new Date().toISOString(),
        channel: 'workspace_chat',
      },
      turnId,
    );
  }

  @RequireWorkspace('knowledge.read')
  @Get('evidence/:evidenceId')
  evidence(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('evidenceId', { schema: uuid }) evidenceId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Audience },
  ) {
    return this.conversations.getAuthorizedEvidence(access.workspaceId, evidenceId, authorizeAudience(access, query.audience));
  }

  /* ------------------------------------ Paginated Result Sessions (A07) -- */

  @RequireWorkspace('knowledge.read')
  @Post('results/:sessionId/next')
  @HttpCode(200)
  nextResultPage(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('sessionId', { schema: uuid }) sessionId: string,
    @Body({
      schema: z.object({
        cursorToken: z.string().min(4).max(500).nullable().optional(),
        requestId: idemKey,
        audience: audienceSchema,
      }),
    })
    body: { cursorToken?: string | null; requestId: string; audience: Audience },
  ) {
    return this.resultSessions.nextPage(
      access.workspaceId,
      {
        sessionId,
        cursorToken: body.cursorToken ?? null,
        requestId: body.requestId,
        effectiveAudience: authorizeAudience(access, body.audience),
      },
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('knowledge.read')
  @Get('results/:sessionId/pages/:pageNumber')
  getResultPage(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('sessionId', { schema: uuid }) sessionId: string,
    @Param('pageNumber', { schema: z.coerce.number().int().min(1).max(200) }) pageNumber: number,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Audience },
  ) {
    return this.resultSessions.getPageByNumber(
      access.workspaceId,
      sessionId,
      pageNumber,
      authorizeAudience(access, query.audience),
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('knowledge.read')
  @Post('results/:sessionId/reject')
  @HttpCode(200)
  rejectResults(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('sessionId', { schema: uuid }) sessionId: string,
    @Body({ schema: z.object({ entityIds: z.array(uuid).min(1).max(50) }) }) body: { entityIds: string[] },
  ) {
    return this.resultSessions.rejectEntities(
      access.workspaceId,
      sessionId,
      body.entityIds,
      actorScopeFromAccess(user.userId, access),
    );
  }

  /* -------------------------------------- Thread Decisions Ledger (A12) -- */

  @RequireWorkspace('knowledge.read')
  @Get('threads/:threadId/decisions')
  listDecisions(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('threadId', { schema: uuid }) threadId: string,
  ) {
    return this.conversations.listThreadDecisions(
      access.workspaceId,
      threadId,
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('knowledge.read')
  @Post('threads/:threadId/decisions')
  @HttpCode(200)
  recordDecision(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('threadId', { schema: uuid }) threadId: string,
    @Body({
      schema: z.object({
        decisionKey: z.string().trim().min(2).max(160),
        requirementId: z.string().trim().min(1).max(80),
        fieldKey: z.string().trim().min(1).max(80),
        scopeKey: z.string().trim().max(80).optional(),
        status: z.enum(['answered', 'skipped']),
        value: z.unknown().optional(),
        dependencyVersion: z.string().trim().max(40).optional(),
      }),
    })
    body: {
      decisionKey: string;
      requirementId: string;
      fieldKey: string;
      scopeKey?: string;
      status: 'answered' | 'skipped';
      value?: unknown;
      dependencyVersion?: string;
    },
  ) {
    return this.conversations.recordThreadDecision(
      access.workspaceId,
      user.userId,
      threadId,
      body,
      access.capabilities.includes('conversations.view_all'),
    );
  }

  /* --------------------------- Durable Thread Workflow & Commands ------- */

  @RequireWorkspace('knowledge.read')
  @Get('threads/:threadId/workflow')
  getThreadWorkflow(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('threadId', { schema: uuid }) threadId: string,
    @Query({ schema: z.object({ audience: audienceSchema }) }) query: { audience: Audience },
  ) {
    return this.workflows.getThreadWorkflow(
      access.workspaceId,
      threadId,
      authorizeAudience(access, query.audience),
      access.capabilities,
      actorScopeFromAccess(user.userId, access),
    );
  }

  @RequireWorkspace('quotes.review')
  @Post('threads/:threadId/workflow/start-quote')
  @HttpCode(410)
  startQuoteFromSelection() {
    throw apiError(
      HttpStatus.GONE,
      'workflow_retired',
      'Manual product selection has been retired. Describe the products and quantities directly in chat to prepare a quotation.',
    );
  }

  @RequireWorkspace('knowledge.read')
  @Post('threads/:threadId/workflow/actions/:actionId/commit')
  @HttpCode(200)
  commitWorkflowAction(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('threadId', { schema: uuid }) threadId: string,
    @Param('actionId', { schema: uuid }) actionId: string,
    @Body({ schema: commitWorkflowActionSchema }) body: z.infer<typeof commitWorkflowActionSchema>,
  ) {
    const audience = authorizeAudience(access, body.audience);
    return this.workflows.commitAction(
      access.workspaceId,
      { userId: user.userId, capabilities: access.capabilities },
      threadId,
      actionId,
      { ...body, audience },
    );
  }
}
