import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { RequireWorkspace } from '../../../common/decorators/auth-policy.decorator.js';
import { CurrentUser, CurrentWorkspace } from '../../../common/decorators/current.decorator.js';
import type { AuthContext } from '../../identity/auth.types.js';
import type { WorkspaceAccess } from '../../workspaces/workspace.types.js';
import {
  acceptProposalSchema,
  createScheduleSchema,
  dismissProposalSchema,
  legacyImportRequestSchema,
  lifecycleActionSchema,
  patchScheduleSchema,
  scheduleAvailabilityQuerySchema,
  scheduleRangeQuerySchema,
  snoozeScheduleSchema,
  updatePreferencesSchema,
} from '../dto/schedule.contracts.js';
import { SchedulesService, type ScheduleActorContext } from '../services/schedules.service.js';

const uuid = z.string().uuid();

function toActor(user: AuthContext, access: WorkspaceAccess): ScheduleActorContext {
  return { userId: user.userId, capabilities: access.capabilities };
}

@ApiTags('schedules')
@Controller({ path: 'workspaces/:workspaceId/schedules', version: '1' })
export class SchedulesController {
  constructor(@Inject(SchedulesService) private readonly schedules: SchedulesService) {}

  @RequireWorkspace('schedules.read')
  @Get()
  listRange(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: scheduleRangeQuerySchema }) query: z.infer<typeof scheduleRangeQuerySchema>,
  ) {
    return this.schedules.listRange(access.workspaceId, toActor(user, access), query);
  }

  @RequireWorkspace('schedules.read')
  @Get('upcoming')
  listUpcoming(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ limit: z.coerce.number().int().min(1).max(50).default(15) }) })
    query: { limit: number },
  ) {
    return this.schedules.listUpcoming(access.workspaceId, toActor(user, access), query.limit);
  }

  @RequireWorkspace('schedules.read')
  @Get('availability')
  findFreeSlots(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: scheduleAvailabilityQuerySchema })
    query: z.infer<typeof scheduleAvailabilityQuerySchema>,
  ) {
    return this.schedules.findFreeSlots(access.workspaceId, toActor(user, access), query);
  }

  @RequireWorkspace('schedules.read')
  @Get('preferences')
  getPreferences(@CurrentUser() user: AuthContext, @CurrentWorkspace() access: WorkspaceAccess) {
    return this.schedules.getPreferences(access.workspaceId, user.userId);
  }

  @RequireWorkspace('schedules.manage_own')
  @Patch('preferences')
  updatePreferences(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: updatePreferencesSchema }) body: z.infer<typeof updatePreferencesSchema>,
  ) {
    return this.schedules.updatePreferences(access.workspaceId, user.userId, body);
  }

  @RequireWorkspace('schedules.read')
  @Get('proposals')
  listProposals(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ filter: z.enum(['active', 'all']).default('active') }) })
    query: { filter: 'active' | 'all' },
  ) {
    return this.schedules.listProposals(access.workspaceId, user.userId, query.filter);
  }

  @RequireWorkspace('schedules.manage_own')
  @Post('proposals/:proposalId/accept')
  @HttpCode(200)
  acceptProposal(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('proposalId', { schema: uuid }) proposalId: string,
    @Body({ schema: acceptProposalSchema }) body: z.infer<typeof acceptProposalSchema>,
  ) {
    return this.schedules.acceptProposal(access.workspaceId, toActor(user, access), proposalId, body);
  }

  @RequireWorkspace('schedules.manage_own')
  @Post('proposals/:proposalId/dismiss')
  @HttpCode(200)
  dismissProposal(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('proposalId', { schema: uuid }) proposalId: string,
    @Body({ schema: dismissProposalSchema }) _body: z.infer<typeof dismissProposalSchema>,
  ) {
    return this.schedules.dismissProposal(access.workspaceId, toActor(user, access), proposalId);
  }

  @RequireWorkspace('schedules.read')
  @Get('inbox')
  listInbox(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({
      schema: z.object({
        limit: z.coerce.number().int().min(1).max(100).default(30),
        unreadOnly: z.coerce.boolean().default(false),
      }),
    })
    query: { limit: number; unreadOnly: boolean },
  ) {
    return this.schedules.listInbox(access.workspaceId, user.userId, query.limit, query.unreadOnly);
  }

  @RequireWorkspace('schedules.read')
  @Post('inbox/:notificationId/read')
  @HttpCode(200)
  markNotificationRead(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('notificationId', { schema: uuid }) notificationId: string,
  ) {
    return this.schedules.markNotificationRead(access.workspaceId, user.userId, notificationId);
  }

  @RequireWorkspace('schedules.read')
  @Post('inbox/:notificationId/dismiss')
  @HttpCode(200)
  dismissNotification(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('notificationId', { schema: uuid }) notificationId: string,
  ) {
    return this.schedules.dismissNotification(access.workspaceId, user.userId, notificationId);
  }

  @RequireWorkspace('schedules.manage_own')
  @Post('inbox/:notificationId/snooze')
  @HttpCode(200)
  snoozeNotification(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('notificationId', { schema: uuid }) notificationId: string,
    @Body({ schema: z.object({ snoozeMinutes: z.number().int().min(1).max(1440).default(15) }) })
    body: { snoozeMinutes: number },
  ) {
    return this.schedules.snoozeNotification(
      access.workspaceId,
      toActor(user, access),
      notificationId,
      body.snoozeMinutes,
    );
  }

  @RequireWorkspace('schedules.read')
  @Get('changes')
  getChangesSince(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ cursor: z.string().max(64).optional() }) }) query: { cursor?: string },
  ) {
    return this.schedules.getChangesSince(access.workspaceId, user.userId, query.cursor ?? null);
  }

  /** Recipient-scoped SSE stream with initial cursor replay and heartbeat. */
  @RequireWorkspace('schedules.read')
  @Get('events/stream')
  async streamRecipientEvents(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ cursor: z.string().max(64).optional() }) }) query: { cursor?: string },
    @Res() reply: FastifyReply,
  ) {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const writeEvent = (eventName: string, data: unknown) => {
      if (reply.raw.writableEnded) return;
      reply.raw.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const replay = await this.schedules.getChangesSince(access.workspaceId, user.userId, query.cursor ?? null);
    writeEvent('ready', { cursor: replay.cursor, changed: replay.changed });
    for (const notif of replay.latestNotifications) {
      writeEvent('notification_delivered', notif);
    }

    const unsubscribe = this.schedules.subscribeRecipient(access.workspaceId, user.userId, (ev) => {
      writeEvent(ev.type, ev);
    });

    const heartbeat = setInterval(() => {
      if (!reply.raw.writableEnded) reply.raw.write(': heartbeat\n\n');
    }, 25_000);
    heartbeat.unref?.();

    const cleanup = () => {
      clearInterval(heartbeat);
      unsubscribe();
    };
    reply.raw.on('close', cleanup);
    reply.raw.on('error', cleanup);
  }

  @RequireWorkspace('schedules.manage_own')
  @Post('legacy-import/preview')
  @HttpCode(200)
  previewLegacyImport(
    @Body({ schema: legacyImportRequestSchema }) body: z.infer<typeof legacyImportRequestSchema>,
  ) {
    return this.schedules.previewLegacyImport(body);
  }

  @RequireWorkspace('schedules.manage_own')
  @Post('legacy-import/commit')
  @HttpCode(201)
  commitLegacyImport(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: legacyImportRequestSchema }) body: z.infer<typeof legacyImportRequestSchema>,
  ) {
    return this.schedules.commitLegacyImport(access.workspaceId, toActor(user, access), body);
  }

  @RequireWorkspace('schedules.read')
  @Get(':entryId')
  getEntryDetail(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('entryId', { schema: uuid }) entryId: string,
    @Query({ schema: z.object({ occurrenceKey: z.string().max(40).optional() }) })
    query: { occurrenceKey?: string },
  ) {
    return this.schedules.getEntryDetail(access.workspaceId, toActor(user, access), entryId, query.occurrenceKey);
  }

  @RequireWorkspace('schedules.manage_own')
  @Post()
  @HttpCode(201)
  createEntry(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: createScheduleSchema }) body: z.infer<typeof createScheduleSchema>,
  ) {
    return this.schedules.createEntry(access.workspaceId, toActor(user, access), body);
  }

  @RequireWorkspace('schedules.manage_own')
  @Patch(':entryId')
  patchEntry(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('entryId', { schema: uuid }) entryId: string,
    @Body({ schema: patchScheduleSchema }) body: z.infer<typeof patchScheduleSchema>,
  ) {
    return this.schedules.patchEntry(access.workspaceId, toActor(user, access), entryId, body);
  }

  @RequireWorkspace('schedules.manage_own')
  @Post(':entryId/cancel')
  @HttpCode(200)
  cancelEntry(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('entryId', { schema: uuid }) entryId: string,
    @Body({ schema: lifecycleActionSchema }) body: z.infer<typeof lifecycleActionSchema>,
  ) {
    return this.schedules.cancelEntry(access.workspaceId, toActor(user, access), entryId, body);
  }

  @RequireWorkspace('schedules.manage_own')
  @Post(':entryId/complete')
  @HttpCode(200)
  completeEntry(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('entryId', { schema: uuid }) entryId: string,
    @Body({ schema: lifecycleActionSchema }) body: z.infer<typeof lifecycleActionSchema>,
  ) {
    return this.schedules.completeEntry(access.workspaceId, toActor(user, access), entryId, body);
  }

  @RequireWorkspace('schedules.manage_own')
  @Post(':entryId/snooze')
  @HttpCode(200)
  snoozePersonalReminder(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('entryId', { schema: uuid }) entryId: string,
    @Body({ schema: snoozeScheduleSchema }) body: z.infer<typeof snoozeScheduleSchema>,
  ) {
    return this.schedules.snoozePersonalReminder(access.workspaceId, toActor(user, access), entryId, body);
  }
}
