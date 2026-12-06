import { registerAs } from '@nestjs/config';

export const databaseConfig = registerAs('database', () => ({
  url: process.env.DATABASE_URL,
  migrationUrl: process.env.MIGRATION_DATABASE_URL,
  poolMax: Number(process.env.DB_POOL_MAX ?? 10),
  // Warm connections kept open: a new TLS + auth handshake to a remote Postgres costs several round trips.
  poolMin: Number(process.env.DB_POOL_MIN ?? 2),
  poolIdleTimeoutMs: Number(process.env.DB_POOL_IDLE_TIMEOUT_MS ?? 300_000),
  neonRealtimeUrl: process.env.NEON_REALTIME_URL,
  neonRealtimeSecret: process.env.NEON_REALTIME_SECRET,
}));
