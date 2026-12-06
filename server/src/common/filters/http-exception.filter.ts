import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { REQUEST_ID_HEADER } from '../constants/injection-tokens.js';
import type { ApiErrorEnvelope } from '../types/http.types.js';

function stripQuery(url: string | undefined): string {
  if (!url) return '';
  const index = url.indexOf('?');
  return index === -1 ? url : url.slice(0, index);
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  constructor(private readonly httpAdapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.httpAdapterHost;
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<FastifyRequest>();
    const reply = ctx.getResponse<FastifyReply>();

    const requestIdHeader = request.headers[REQUEST_ID_HEADER];
    const requestId =
      typeof request.id === 'string' && request.id.length > 0
        ? request.id
        : typeof requestIdHeader === 'string'
          ? requestIdHeader
          : undefined;

    if (requestId) {
      reply.header(REQUEST_ID_HEADER, requestId);
    }

    const statusCode =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    let error = HttpStatus[statusCode] ?? 'Error';
    let message: string | string[] = 'Internal server error';
    let code: string | undefined;

    if (exception instanceof HttpException) {
      const response = exception.getResponse();
      if (typeof response === 'string') {
        message = response;
      } else if (typeof response === 'object' && response !== null) {
        const body = response as {
          message?: string | string[];
          error?: string;
          code?: string;
        };
        message = body.message ?? exception.message;
        if (body.error) {
          error = body.error;
        }
        if (typeof body.code === 'string') {
          code = body.code;
        }
      }
    } else {
      this.logger.error(
        { err: exception, requestId, path: stripQuery(request.url) },
        'Unhandled exception',
      );
    }

    const payload: ApiErrorEnvelope = {
      statusCode,
      error,
      ...(code ? { code } : {}),
      message,
      // Query strings may carry OAuth codes or tokens; never echo them back.
      path: stripQuery(httpAdapter.getRequestUrl(request) as string),
      ...(requestId ? { requestId } : {}),
      timestamp: new Date().toISOString(),
    };

    httpAdapter.reply(reply, payload, statusCode);
  }
}
