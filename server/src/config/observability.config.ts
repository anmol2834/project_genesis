import { registerAs } from '@nestjs/config';

const PLACEHOLDER_OBSERVE_KEYS = new Set(['YOUR_APP_KEY', 'YOUR_APP_SECRET', '']);

export const observabilityConfig = registerAs('observability', () => {
  const appKey = process.env.OBSERVE_APP_KEY ?? '';
  const appSecret = process.env.OBSERVE_APP_SECRET ?? '';
  const hasRealObserveKeys =
    !PLACEHOLDER_OBSERVE_KEYS.has(appKey) &&
    !PLACEHOLDER_OBSERVE_KEYS.has(appSecret);

  return {
    logLevel: process.env.LOG_LEVEL ?? 'info',
    otelServiceName: process.env.OTEL_SERVICE_NAME ?? 'proxipilot-api',
    workerOtelServiceName:
      process.env.WORKER_OTEL_SERVICE_NAME ?? 'proxipilot-worker',
    otelSdkDisabled: (process.env.OTEL_SDK_DISABLED ?? 'true') === 'true',
    otlpEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
    observeEnabled:
      (process.env.OBSERVE_ENABLED ?? 'false') === 'true' && hasRealObserveKeys,
    observeAppKey: appKey,
    observeAppSecret: appSecret,
    observeServiceId: process.env.OBSERVE_SERVICE_ID ?? 'proxipilot-api',
  };
});
