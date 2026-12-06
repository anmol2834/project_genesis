import { registerAs } from '@nestjs/config';

export const redisConfig = registerAs('redis', () => ({
  url: process.env.REDIS_URL,
  queuePrefix: process.env.QUEUE_PREFIX ?? 'proxipilot-dev',
  workerConcurrency: Number(process.env.WORKER_CONCURRENCY ?? 2),
}));
