import { Writable } from 'node:stream';
import { trace } from '@opentelemetry/api';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { PINO_REDACT_CONFIG } from '../logger/logger.module.js';
import {
  getTelemetryStatus,
  injectTraceCarrier,
  withExtractedTraceContext,
} from '../telemetry/telemetry.js';

describe('Observability redaction & trace context smoke', () => {
  it('redacts credentials, cookies, request bodies, and uploaded file content in Pino logs', () => {
    const lines: string[] = [];
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString('utf8'));
        callback();
      },
    });

    const logger = pino(
      {
        level: 'info',
        redact: PINO_REDACT_CONFIG,
      },
      destination,
    );

    logger.info(
      {
        req: {
          headers: {
            authorization: 'Bearer super-secret-jwt-token',
            cookie: 'proxipilot_session=secret-session-cookie',
            'x-api-key': 'secret-api-key-value',
          },
          body: {
            uploadedDocumentText: 'CONFIDENTIAL_BUYER_PRICING_BODY',
          },
        },
        res: {
          headers: {
            'set-cookie': 'proxipilot_session=new-secret-cookie; HttpOnly',
          },
        },
        payload: {
          password: 'db_password_123',
          clientSecret: 'cognito_secret_xyz',
          uploadedContent: 'SECRET_RFQ_CONTENT',
          fileContent: 'RAW_FILE_BYTES_SHOULD_NOT_LEAK',
        },
        safeField: 'visible-trace-id',
      },
      'diagnostic-request-audit',
    );

    const serialized = lines.join('');
    expect(serialized).toContain('[REDACTED]');
    expect(serialized).toContain('visible-trace-id');
    expect(serialized).not.toContain('super-secret-jwt-token');
    expect(serialized).not.toContain('secret-session-cookie');
    expect(serialized).not.toContain('secret-api-key-value');
    expect(serialized).not.toContain('CONFIDENTIAL_BUYER_PRICING_BODY');
    expect(serialized).not.toContain('new-secret-cookie');
    expect(serialized).not.toContain('db_password_123');
    expect(serialized).not.toContain('cognito_secret_xyz');
    expect(serialized).not.toContain('SECRET_RFQ_CONTENT');
    expect(serialized).not.toContain('RAW_FILE_BYTES_SHOULD_NOT_LEAK');
  });

  it('keeps OpenTelemetry safely disabled when OTEL_SDK_DISABLED=true and runs trace-wrapped worker callbacks', async () => {
    const status = getTelemetryStatus();
    expect(status.enabled).toBe(false);

    const carrier = injectTraceCarrier();
    expect(typeof carrier).toBe('object');

    const result = await withExtractedTraceContext(
      { ...carrier, 'x-request-id': 'req-trace-001' },
      'smoke.worker.span',
      async () => {
        const activeSpan = trace.getActiveSpan();
        return {
          executed: true,
          noopWhenDisabled: activeSpan === undefined,
        };
      },
    );

    expect(result).toEqual({
      executed: true,
      noopWhenDisabled: true,
    });
  });
});
