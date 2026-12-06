import { trace, context, propagation, type TextMapGetter, type TextMapSetter } from '@opentelemetry/api';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { NodeSDK } from '@opentelemetry/sdk-node';

let sdk: NodeSDK | null = null;
let startedServiceName: string | null = null;

const recordSetter: TextMapSetter<Record<string, string>> = {
  set(carrier, key, value) {
    carrier[key] = value;
  },
};

const recordGetter: TextMapGetter<Record<string, unknown>> = {
  keys(carrier) {
    return Object.keys(carrier);
  },
  get(carrier, key) {
    const value = carrier[key];
    return typeof value === 'string' ? value : undefined;
  },
};

export function initTelemetry(defaultServiceName: string): void {
  if (sdk) {
    return;
  }

  const disabled = (process.env.OTEL_SDK_DISABLED ?? 'true') === 'true';
  const serviceName = process.env.OTEL_SERVICE_NAME || defaultServiceName;
  startedServiceName = serviceName;

  if (disabled) {
    return;
  }

  const otlpEndpoint =
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318';

  sdk = new NodeSDK({
    serviceName,
    traceExporter: new OTLPTraceExporter({
      url: `${otlpEndpoint.replace(/\/$/, '')}/v1/traces`,
    }),
    instrumentations: [
      getNodeAutoInstrumentations({
        '@opentelemetry/instrumentation-fs': { enabled: false },
      }),
    ],
  });

  sdk.start();
}

export async function shutdownTelemetry(): Promise<void> {
  if (!sdk) return;
  const active = sdk;
  sdk = null;
  await active.shutdown();
}

export function getTelemetryStatus(): {
  serviceName: string | null;
  enabled: boolean;
} {
  return {
    serviceName: startedServiceName,
    enabled: sdk !== null,
  };
}

export function injectTraceCarrier(): Record<string, string> {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier, recordSetter);
  return carrier;
}

export async function withExtractedTraceContext<T>(
  carrier: Record<string, unknown> | undefined,
  spanName: string,
  fn: () => Promise<T>,
): Promise<T> {
  const parentCtx = carrier
    ? propagation.extract(context.active(), carrier, recordGetter)
    : context.active();

  return context.with(parentCtx, async () => {
    const tracer = trace.getTracer('proxipilot');
    return tracer.startActiveSpan(spanName, async (span) => {
      try {
        return await fn();
      } finally {
        span.end();
      }
    });
  });
}
