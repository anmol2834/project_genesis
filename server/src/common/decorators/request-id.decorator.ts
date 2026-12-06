import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { REQUEST_ID_HEADER } from '../constants/injection-tokens.js';

export const RequestId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const request = ctx.switchToHttp().getRequest<FastifyRequest>();
    const rawHeader = request.headers[REQUEST_ID_HEADER];
    if (typeof request.id === 'string' && request.id.length > 0) {
      return request.id;
    }
    return typeof rawHeader === 'string' ? rawHeader : undefined;
  },
);
