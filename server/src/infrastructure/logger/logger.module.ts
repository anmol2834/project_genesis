import { randomUUID } from 'node:crypto';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import {
  REQUEST_ID_HEADER,
  REQUEST_ID_PATTERN,
} from '../../common/constants/injection-tokens.js';

export function stripQuery(url: string | undefined): string | undefined {
  if (!url) return url;
  const index = url.indexOf('?');
  return index === -1 ? url : url.slice(0, index);
}

export const PINO_REDACT_CONFIG = {
  paths: [
    'req.headers.authorization',
    'req.headers.cookie',
    'req.headers["x-api-key"]',
    'res.headers["set-cookie"]',
    'req.body',
    '*.password',
    '*.token',
    '*.inviteUrl',
    '*.csrfToken',
    '*.tokenHash',
    '*.code_verifier',
    '*.id_token',
    '*.access_token',
    '*.refresh_token',
    '*.secret',
    '*.clientSecret',
    '*.apiKey',
    '*.sessionSecret',
    '*.uploadedContent',
    '*.fileContent',
  ],
  censor: '[REDACTED]',
};

@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const nodeEnv = configService.get<string>('app.nodeEnv', 'development');
        const logLevel = configService.get<string>(
          'observability.logLevel',
          'info',
        );
        const isDev = nodeEnv === 'development';

        return {
          pinoHttp: {
            level: nodeEnv === 'test' ? 'silent' : logLevel,
            genReqId: (req) => {
              const incoming = req.headers[REQUEST_ID_HEADER];
              if (
                typeof incoming === 'string' &&
                REQUEST_ID_PATTERN.test(incoming)
              ) {
                return incoming;
              }
              return randomUUID();
            },
            autoLogging: {
              ignore: (req) =>
                req.url === '/health' ||
                req.url === '/ready' ||
                req.url?.startsWith('/docs') === true,
            },
            redact: PINO_REDACT_CONFIG,
            // Query strings can carry OAuth `code`/`state` and invitation
            // tokens; log the path only, and no headers (cookies live there).
            serializers: {
              req: (req: { id?: unknown; method?: string; url?: string }) => ({
                id: req.id,
                method: req.method,
                url: stripQuery(req.url),
              }),
              res: (res: { statusCode?: number }) => ({
                statusCode: res.statusCode,
              }),
            },
            transport: isDev
              ? {
                  target: 'pino-pretty',
                  options: {
                    colorize: true,
                    singleLine: true,
                    translateTime: 'SYS:standard',
                  },
                }
              : undefined,
          },
        };
      },
    }),
  ],
})
export class AppLoggerModule {}
