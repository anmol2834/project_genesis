/**
 * Safe operator CLI for inspecting and remediating workspace knowledge (§22).
 *
 * Usage:
 *   npx tsx scripts/knowledge-ops.ts audit --workspace <uuid> [--source <uuid>]
 *   npx tsx scripts/knowledge-ops.ts dry-run --workspace <uuid> --source <uuid>
 *   npx tsx scripts/knowledge-ops.ts shadow-reindex --workspace <uuid> --source <uuid> --confirm-mutation
 *   npx tsx scripts/knowledge-ops.ts rollback --workspace <uuid> --source <uuid> [--generation <n>] --confirm-mutation
 *
 * Read-only commands never mutate tenant rows. Mutating commands require
 * `--confirm-mutation` so operators cannot trigger bulk/production changes accidentally.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from '../src/worker/worker.module.js';
import { KnowledgeRemediationService } from '../src/modules/knowledge/services/knowledge-remediation.service.js';

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

async function main() {
  const command = process.argv[2];
  const workspaceId = arg('workspace');
  const sourceId = arg('source');
  const targetGenRaw = arg('generation');

  if (!command || !workspaceId) {
    console.error('Usage: knowledge-ops <audit|dry-run|shadow-reindex|rollback> --workspace <uuid> [--source <uuid>] [--confirm-mutation]');
    process.exit(1);
  }

  const app = await NestFactory.createApplicationContext(WorkerModule, { logger: ['error', 'warn'] });
  try {
    const remediation = app.get(KnowledgeRemediationService);
    if (command === 'audit') {
      const report = await remediation.auditWorkspace(workspaceId, null, { sourceId });
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (command === 'dry-run') {
      if (!sourceId) throw new Error('--source <uuid> is required for dry-run');
      const report = await remediation.dryRunRemap(workspaceId, null, sourceId);
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (command === 'shadow-reindex') {
      if (!sourceId) throw new Error('--source <uuid> is required for shadow-reindex');
      if (!hasFlag('confirm-mutation')) throw new Error('Pass --confirm-mutation to explicitly authorize shadow reindex');
      const res = await remediation.shadowReindexSource(workspaceId, null, sourceId);
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    if (command === 'rollback') {
      if (!sourceId) throw new Error('--source <uuid> is required for rollback');
      if (!hasFlag('confirm-mutation')) throw new Error('Pass --confirm-mutation to explicitly authorize generation rollback');
      const targetGen = targetGenRaw ? Number(targetGenRaw) : undefined;
      const res = await remediation.rollbackGeneration(workspaceId, null, sourceId, targetGen);
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    throw new Error(`Unknown command: ${command}`);
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
