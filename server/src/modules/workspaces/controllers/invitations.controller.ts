import { Body, Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Authenticated, Public } from '../../../common/decorators/auth-policy.decorator.js';
import { CurrentUser } from '../../../common/decorators/current.decorator.js';
import { invitationThrottle } from '../../../common/utils/throttle.util.js';
import type { AuthContext } from '../../identity/auth.types.js';
import { InvitationsService } from '../services/invitations.service.js';

const previewSchema = z.object({ token: z.string().min(1).max(128) });
const acceptSchema = z
  .object({
    token: z.string().min(1).max(128).optional(),
    invitationId: z.string().uuid().optional(),
  })
  .refine((v) => Boolean(v.token) !== Boolean(v.invitationId), {
    message: 'Provide exactly one of token or invitationId',
  });

/** Tokens travel in POST bodies (never URLs) so they stay out of access logs. */
@ApiTags('invitations')
@Controller({ path: 'invitations', version: '1' })
export class InvitationsController {
  constructor(@Inject(InvitationsService) private readonly invitations: InvitationsService) {}

  @Public()
  @Throttle(invitationThrottle())
  @Post('preview')
  @HttpCode(200)
  @ApiOperation({ summary: 'Inspect invitation status without leaking target details to unverified callers' })
  preview(
    @Req() request: FastifyRequest,
    @Body({ schema: previewSchema }) body: z.infer<typeof previewSchema>,
  ) {
    return this.invitations.preview(body.token, request.authUser ?? null);
  }

  @Authenticated()
  @Throttle(invitationThrottle())
  @Post('accept')
  @HttpCode(200)
  @ApiOperation({ summary: 'Atomically join the workspace after Cognito/Google email verification' })
  accept(
    @CurrentUser() user: AuthContext,
    @Body({ schema: acceptSchema }) body: z.infer<typeof acceptSchema>,
    @Req() request: FastifyRequest,
  ) {
    return this.invitations.accept(user, body, typeof request.id === 'string' ? request.id : undefined);
  }
}
