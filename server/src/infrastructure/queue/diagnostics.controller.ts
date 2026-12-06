import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  MessageEvent,
  Param,
  Post,
  Sse,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Observable } from 'rxjs';
import { z } from 'zod';
import { RequireWorkspace } from '../../common/decorators/auth-policy.decorator.js';
import { CurrentUser, CurrentWorkspace } from '../../common/decorators/current.decorator.js';
import { RequestId } from '../../common/decorators/request-id.decorator.js';
import '../../common/types/http.types.js';
import type { AuthContext } from '../../modules/identity/auth.types.js';
import { SessionService } from '../../modules/identity/services/session.service.js';
import { WorkspaceAccessService } from '../../modules/workspaces/services/workspace-access.service.js';
import type { WorkspaceAccess } from '../../modules/workspaces/workspace.types.js';
import { NeonRealtimeService } from '../database/neon-realtime.service.js';
import { DiagnosticJobsService } from './diagnostic-jobs.service.js';
import { JobEventsService } from './job-events.service.js';

const jobIdParamSchema = z.uuid();
const enqueueDiagnosticJobSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(128),
  label: z.string().trim().min(1).max(160).default('diagnostic-smoke-check'),
});

type EnqueueDiagnosticJobBody = z.infer<typeof enqueueDiagnosticJobSchema>;

@ApiTags('Diagnostics')
@ApiBearerAuth()
@Controller('workspaces/:workspaceId/diagnostics')
export class DiagnosticsController {
  constructor(
    @Inject(DiagnosticJobsService)
    private readonly jobsService: DiagnosticJobsService,
    @Inject(JobEventsService)
    private readonly jobEvents: JobEventsService,
    @Inject(NeonRealtimeService)
    private readonly neonRealtime: NeonRealtimeService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(WorkspaceAccessService)
    private readonly workspaceAccess: WorkspaceAccessService,
  ) {}

  /**
   * Long-lived streams outlive the request-time authorization check, so access
   * is re-verified periodically: a revoked session or removed membership ends
   * the stream with an `access_revoked` event.
   */
  private guardStream(
    source: Observable<MessageEvent>,
    user: AuthContext,
    workspaceId: string,
  ): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let closed = false;
      const stillAllowed = async () =>
        (await this.sessions.isActive(user.sessionId)) &&
        (await this.workspaceAccess.resolve(user.userId, { id: workspaceId }))?.capabilities.includes(
          'diagnostics.read',
        ) === true;
      const revoke = () => {
        if (closed) return;
        closed = true;
        subscriber.next({ type: 'access_revoked', data: { workspaceId } });
        subscriber.complete();
      };
      const timer = setInterval(() => {
        void stillAllowed()
          .then((ok) => {
            if (!ok) revoke();
          })
          .catch(() => revoke());
      }, DiagnosticsController.STREAM_RECHECK_MS);
      const inner = source.subscribe({
        next: (event) => {
          const data = event.data as { workspaceId?: string } | undefined;
          if (!closed && (!data?.workspaceId || data.workspaceId === workspaceId)) {
            subscriber.next(event);
          }
        },
        error: (error) => subscriber.error(error),
        complete: () => {
          closed = true;
          subscriber.complete();
        },
      });
      return () => {
        closed = true;
        clearInterval(timer);
        inner.unsubscribe();
      };
    });
  }

  static STREAM_RECHECK_MS = 5_000;

  @RequireWorkspace('diagnostics.run')
  @Post('jobs')
  @HttpCode(202)
  @ApiOperation({ summary: 'Enqueue a workspace-scoped diagnostic job via outbox' })
  @ApiParam({ name: 'workspaceId', type: String, format: 'uuid' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['idempotencyKey'],
      properties: {
        idempotencyKey: { type: 'string', minLength: 1, maxLength: 128 },
        label: { type: 'string', default: 'diagnostic-smoke-check' },
      },
    },
  })
  @ApiResponse({
    status: 202,
    description: 'Diagnostic job queued cleanly',
    schema: {
      type: 'object',
      required: [
        'id',
        'workspaceId',
        'idempotencyKey',
        'status',
        'replayed',
        'attempts',
        'traceId',
        'result',
        'errorMessage',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        workspaceId: { type: 'string', format: 'uuid' },
        idempotencyKey: { type: 'string' },
        status: { type: 'string' },
        replayed: { type: 'boolean' },
        attempts: { type: 'number' },
        traceId: { type: 'string', nullable: true },
        result: { type: 'object', additionalProperties: true, nullable: true },
        errorMessage: { type: 'string', nullable: true },
      },
    },
  })
  async enqueue(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: enqueueDiagnosticJobSchema }) body: EnqueueDiagnosticJobBody,
    @RequestId() requestId?: string,
  ) {
    return this.jobsService.enqueueDiagnosticJob({
      workspaceId: access.workspaceId,
      idempotencyKey: body.idempotencyKey,
      label: body.label,
      traceId: requestId,
    });
  }

  @RequireWorkspace('diagnostics.read')
  @Get('jobs/:jobId')
  @ApiOperation({ summary: 'Read durable status for a diagnostic job' })
  @ApiParam({ name: 'workspaceId', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiResponse({
    status: 200,
    description: 'Current durable job state',
    schema: {
      type: 'object',
      required: [
        'id',
        'workspaceId',
        'idempotencyKey',
        'status',
        'replayed',
        'attempts',
        'traceId',
        'result',
        'errorMessage',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        workspaceId: { type: 'string', format: 'uuid' },
        idempotencyKey: { type: 'string' },
        status: { type: 'string' },
        replayed: { type: 'boolean' },
        attempts: { type: 'number' },
        traceId: { type: 'string', nullable: true },
        result: { type: 'object', additionalProperties: true, nullable: true },
        errorMessage: { type: 'string', nullable: true },
      },
    },
  })
  async getStatus(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('jobId', { schema: jobIdParamSchema }) jobId: string,
  ) {
    return this.jobsService.getJobStatus(access.workspaceId, jobId);
  }

  @RequireWorkspace('diagnostics.read')
  @Sse('jobs/:jobId/events')
  @ApiOperation({ summary: 'Stream real-time Server-Sent Events for job status' })
  @ApiParam({ name: 'workspaceId', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiResponse({
    status: 200,
    description: 'Server-Sent Events stream of diagnostic job progress',
  })
  async streamEvents(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('jobId', { schema: jobIdParamSchema }) jobId: string,
  ): Promise<Observable<MessageEvent>> {
    const workspaceId = access.workspaceId;
    const current = await this.jobsService.getJobStatus(workspaceId, jobId);
    const snapshotStatus =
      current.status === 'running' ||
      current.status === 'completed' ||
      current.status === 'failed'
        ? current.status
        : 'queued';

    const stream = this.jobEvents.streamJobEvents(jobId, {
      jobId: current.id,
      workspaceId: current.workspaceId,
      status: snapshotStatus,
      step: 'initial-snapshot',
      traceId: current.traceId ?? undefined,
      result: current.result,
      error: current.errorMessage,
      timestamp: new Date().toISOString(),
    });
    return this.guardStream(stream, user, workspaceId);
  }

  @RequireWorkspace('diagnostics.read')
  @Post('realtime/seal')
  @HttpCode(200)
  @ApiOperation({ summary: 'Seal a workspace-scoped Neon Realtime live job feed query' })
  @ApiParam({ name: 'workspaceId', type: String, format: 'uuid' })
  @ApiResponse({
    status: 200,
    description: 'Sealed query capability or configuration status',
    schema: {
      type: 'object',
      required: ['configured', 'workspaceId', 'sealedQuery'],
      properties: {
        configured: { type: 'boolean' },
        workspaceId: { type: 'string', format: 'uuid' },
        sealedQuery: {
          type: 'object',
          additionalProperties: true,
          nullable: true,
        },
      },
    },
  })
  async sealFeed(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
  ) {
    const workspaceId = access.workspaceId;
    if (!this.neonRealtime.isConfigured) {
      return {
        configured: false,
        workspaceId,
        sealedQuery: null,
      };
    }

    const sealedQuery = await this.neonRealtime.sealWorkspaceFeed(
      workspaceId,
      user.userId,
    );

    return {
      configured: true,
      workspaceId,
      sealedQuery,
    };
  }
}
