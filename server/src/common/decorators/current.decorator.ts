import {
  createParamDecorator,
  type ExecutionContext,
  InternalServerErrorException,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { AuthContext } from '../../modules/identity/auth.types.js';
import type { WorkspaceAccess } from '../../modules/workspaces/workspace.types.js';

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthContext => {
    const request = ctx.switchToHttp().getRequest<FastifyRequest>();
    if (!request.authUser) {
      throw new InternalServerErrorException('Route is missing an auth policy');
    }
    return request.authUser;
  },
);

export const CurrentWorkspace = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): WorkspaceAccess => {
    const request = ctx.switchToHttp().getRequest<FastifyRequest>();
    if (!request.workspaceAccess) {
      throw new InternalServerErrorException(
        'Route is missing a workspace policy',
      );
    }
    return request.workspaceAccess;
  },
);
