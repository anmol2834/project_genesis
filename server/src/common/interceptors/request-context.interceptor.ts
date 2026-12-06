import { randomUUID } from 'node:crypto';
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Observable } from 'rxjs';
import {
  REQUEST_ID_HEADER,
  REQUEST_ID_PATTERN,
} from '../constants/injection-tokens.js';

@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http') {
      const http = context.switchToHttp();
      const request = http.getRequest<FastifyRequest>();
      const reply = http.getResponse<FastifyReply>();

      const incoming = request.headers[REQUEST_ID_HEADER];
      const normalized =
        typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming)
          ? incoming
          : typeof request.id === 'string' && request.id.length > 0
            ? request.id
            : randomUUID();

      reply.header(REQUEST_ID_HEADER, normalized);
    }

    return next.handle();
  }
}
