import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { RfqService } from '../modules/rfq/services/rfq.service.js';
import { KnowledgeJobsService } from '../modules/knowledge/services/knowledge-jobs.service.js';
import { DiagnosticProcessor } from './diagnostic.processor.js';
import { WorkerModule } from './worker.module.js';

describe('WorkerModule DI graph', () => {
  it('resolves all worker providers including MailService and RfqService without missing dependencies', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    try {
      const moduleRef = await Test.createTestingModule({
        imports: [WorkerModule],
      })
        .setLogger(false)
        .compile();

      expect(moduleRef.get(KnowledgeJobsService)).toBeDefined();
      expect(moduleRef.get(RfqService)).toBeDefined();
      expect(moduleRef.get(DiagnosticProcessor)).toBeDefined();

      await moduleRef.close();
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });
});
