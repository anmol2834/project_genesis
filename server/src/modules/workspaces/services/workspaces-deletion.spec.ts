import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';
import { StorageService } from '../../../infrastructure/storage/storage.service.js';
import { AuditService } from './audit.service.js';
import { MembersService } from './members.service.js';
import { WorkspacesService } from './workspaces.service.js';

describe('Organization Deletion (DB + S3) & Ownership Transfer', () => {
  it('deletes all workspace directory files and explicit keys on filesystem storage driver', async () => {
    const root = mkdtempSync(join(tmpdir(), 'proxipilot-ws-del-'));
    try {
      const wsId = '11111111-1111-4111-8111-111111111111';
      const otherWsId = '22222222-2222-4222-8222-222222222222';
      const wsDir = join(root, 'workspaces', wsId);
      const otherDir = join(root, 'workspaces', otherWsId);
      mkdirSync(join(wsDir, 'knowledge', 'uploads'), { recursive: true });
      mkdirSync(join(wsDir, 'quotations', 'drafts'), { recursive: true });
      mkdirSync(otherDir, { recursive: true });

      writeFileSync(join(wsDir, 'knowledge', 'uploads', 'catalog.xlsx'), 'xlsx-bytes');
      writeFileSync(join(wsDir, 'quotations', 'drafts', 'quote.pdf'), 'pdf-bytes');
      writeFileSync(join(root, 'legacy-export.bin'), 'legacy');
      writeFileSync(join(otherDir, 'keep.pdf'), 'other-tenant-bytes');

      const config = new ConfigService({
        storage: {
          driver: 'filesystem',
          filesystemRoot: root,
          bucket: 'unused-local',
        },
      });
      const storage = new StorageService(config);

      const res = await storage.deleteWorkspaceData(wsId, [
        `workspaces/${wsId}/knowledge/uploads/catalog.xlsx`,
        'legacy-export.bin',
      ]);

      expect(res).toEqual({ deletedCount: 3, failedKeys: [] });
      expect(await storage.objectExists(`workspaces/${wsId}/knowledge/uploads/catalog.xlsx`)).toBe(false);
      expect(await storage.objectExists(`workspaces/${wsId}/quotations/drafts/quote.pdf`)).toBe(false);
      expect(await storage.objectExists('legacy-export.bin')).toBe(false);
      expect(await storage.objectExists(`workspaces/${otherWsId}/keep.pdf`)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('lists paginated S3 prefix and batch-deletes both listed and explicit DB keys in S3 mode', async () => {
    const wsId = '33333333-3333-4333-8333-333333333333';
    const sentCommands: unknown[] = [];

    const mockSend = vi.fn(async (cmd: unknown) => {
      sentCommands.push(cmd);
      if (cmd instanceof ListObjectsV2Command) {
        if (!cmd.input.ContinuationToken) {
          return {
            IsTruncated: true,
            NextContinuationToken: 'page-2',
            Contents: [
              { Key: `workspaces/${wsId}/knowledge/uploads/a.xlsx` },
              { Key: `workspaces/${wsId}/brand/logos/logo.png` },
            ],
          };
        }
        return {
          IsTruncated: false,
          Contents: [{ Key: `workspaces/${wsId}/quotations/drafts/q1.pdf` }],
        };
      }
      if (cmd instanceof DeleteObjectsCommand) {
        const objs = cmd.input.Delete?.Objects ?? [];
        return {
          Deleted: objs.map((o) => ({ Key: o.Key })),
          Errors: [],
        };
      }
      return {};
    });

    const config = new ConfigService({
      storage: {
        driver: 's3',
        bucket: 'test-bucket',
        region: 'ap-south-1',
      },
    });
    const storage = new StorageService(config);
    vi.spyOn(storage, 'getInternalClient').mockReturnValue({
      send: mockSend,
    } as never);

    const res = await storage.deleteWorkspaceData(wsId, [
      `workspaces/${wsId}/knowledge/uploads/a.xlsx`,
      'extra/orphan/quote.pdf',
    ]);

    expect(res).toEqual({ deletedCount: 4, failedKeys: [] });
    const deleteCmd = sentCommands.find(
      (c): c is DeleteObjectsCommand => c instanceof DeleteObjectsCommand,
    );
    expect(deleteCmd?.input.Bucket).toBe('test-bucket');
    const deletedKeys = (deleteCmd?.input.Delete?.Objects ?? []).map((o) => o.Key).sort();
    expect(deletedKeys).toEqual([
      'extra/orphan/quote.pdf',
      `workspaces/${wsId}/brand/logos/logo.png`,
      `workspaces/${wsId}/knowledge/uploads/a.xlsx`,
      `workspaces/${wsId}/quotations/drafts/q1.pdf`,
    ]);
  });

  it('WorkspacesService.deleteOrganization enforces owner + name/slug match, deletes DB in safe topological order, then purges S3', async () => {
    const wsId = '44444444-4444-4444-8444-444444444444';
    const userId = '55555555-5555-4555-8555-555555555555';
    const executedSql: string[] = [];

    const flattenSql = (node: unknown): string => {
      if (!node || typeof node !== 'object') return String(node ?? '');
      const obj = node as { value?: unknown; queryChunks?: unknown[] };
      if (Array.isArray(obj.value)) return obj.value.join('');
      if (Array.isArray(obj.queryChunks)) return obj.queryChunks.map(flattenSql).join('');
      return '';
    };

    const tx = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn((..._args: unknown[]) => ({
            for: vi.fn(async () => [{ id: wsId }]),
            limit: vi.fn(async () => [{ role: 'owner' }]),
          })),
        })),
      })),
      execute: vi.fn(async (query: unknown) => {
        const text = flattenSql(query);
        executedSql.push(text);
        if (text.includes('pg_tables')) {
          return {
            rows: [
              { tablename: 'storage_artifacts' },
              { tablename: 'quote_draft_versions' },
              { tablename: 'quote_confirmation_challenges' },
              { tablename: 'knowledge_entities' },
              { tablename: 'knowledge_evidence' },
              { tablename: 'knowledge_source_versions' },
              { tablename: 'knowledge_sources' },
            ],
          };
        }
        if (text.includes('storage_artifacts')) {
          return { rows: [{ object_key: `workspaces/${wsId}/uploads/a.pdf` }] };
        }
        if (text.includes('pdf_object_key')) {
          return { rows: [{ object_key: `workspaces/${wsId}/quotations/q.pdf` }] };
        }
        return { rows: [] };
      }),
      delete: vi.fn(() => ({
        where: vi.fn(() => ({
          returning: vi.fn(async () => [{ id: wsId, slug: 'acme-corp', name: 'Acme Corp' }]),
        })),
      })),
    };

    const database = {
      withTenant: vi.fn(async (_wsId: string, fn: (t: unknown) => Promise<unknown>) => fn(tx)),
      withUserContext: vi.fn(async (_uid: string, fn: (t: unknown) => Promise<unknown>) =>
        fn({ insert: vi.fn(() => ({ values: vi.fn(async () => undefined) })) }),
      ),
    };
    const storage = {
      deleteWorkspaceData: vi.fn(async () => ({ deletedCount: 2, failedKeys: [] })),
    };
    const audit = new AuditService();
    const users = {} as never;

    const service = new WorkspacesService(
      database as never,
      audit,
      users,
      storage as never,
    );

    const access = {
      workspaceId: wsId,
      slug: 'acme-corp',
      name: 'Acme Corp',
      role: 'owner' as const,
      capabilities: [],
    };
    const actor = { userId } as never;

    // 1. Rejects mismatched confirmation string without touching DB/S3
    await expect(service.deleteOrganization(actor, access, 'wrong-name')).rejects.toThrow();
    expect(storage.deleteWorkspaceData).not.toHaveBeenCalled();

    // 2. Accepts workspace slug OR name case-insensitively and purges DB + S3
    const result = await service.deleteOrganization(actor, access, 'acme corp', 'req-1');
    expect(result).toEqual({
      deleted: true,
      workspaceId: wsId,
      slug: 'acme-corp',
      name: 'Acme Corp',
      storageCleanup: { deletedCount: 2, failedKeys: [] },
    });

    // Verifies quote_draft_versions deleted before quote_confirmation_challenges,
    // and knowledge_entities before knowledge_evidence & knowledge_source_versions.
    const joinedSql = executedSql.join('\n');
    const draftIdx = joinedSql.indexOf('DELETE FROM "quote_draft_versions"');
    const challengeIdx = joinedSql.indexOf('DELETE FROM "quote_confirmation_challenges"');
    const entityIdx = joinedSql.indexOf('DELETE FROM "knowledge_entities"');
    const evidenceIdx = joinedSql.indexOf('DELETE FROM "knowledge_evidence"');
    const versionIdx = joinedSql.indexOf('DELETE FROM "knowledge_source_versions"');

    expect(draftIdx).toBeGreaterThanOrEqual(0);
    expect(challengeIdx).toBeGreaterThan(draftIdx);
    expect(entityIdx).toBeGreaterThanOrEqual(0);
    expect(evidenceIdx).toBeGreaterThan(entityIdx);
    expect(versionIdx).toBeGreaterThan(entityIdx);

    expect(storage.deleteWorkspaceData).toHaveBeenCalledWith(wsId, [
      `workspaces/${wsId}/uploads/a.pdf`,
      `workspaces/${wsId}/quotations/q.pdf`,
    ]);
  });

  it('MembersService.transferOwnership promotes target to owner and demotes actor to admin cleanly', async () => {
    const wsId = '66666666-6666-4666-8666-666666666666';
    const ownerId = '77777777-7777-4777-8777-777777777777';
    const memberId = '88888888-8888-4888-8888-888888888888';

    const updates: Array<{ role: string }> = [];
    let callCount = 0;

    const tx = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => {
            callCount += 1;
            if (callCount === 1) {
              return { for: vi.fn(async () => [{ id: wsId }]) };
            }
            if (callCount === 2) {
              return { limit: vi.fn(async () => [{ role: 'owner' }]) };
            }
            return { limit: vi.fn(async () => [{ userId: memberId, role: 'member' }]) };
          }),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn((vals: { role: string }) => {
          updates.push(vals);
          return { where: vi.fn(async () => undefined) };
        }),
      })),
      insert: vi.fn(() => ({ values: vi.fn(async () => undefined) })),
    };

    const listRows = [
      {
        userId: ownerId,
        role: 'admin',
        joinedAt: new Date('2026-01-01T00:00:00Z'),
        email: 'owner@acme.test',
        displayName: 'Original Owner',
      },
      {
        userId: memberId,
        role: 'owner',
        joinedAt: new Date('2026-01-02T00:00:00Z'),
        email: 'newowner@acme.test',
        displayName: 'New Owner',
      },
    ];

    const listTx = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          innerJoin: vi.fn(() => ({
            where: vi.fn(() => ({
              orderBy: vi.fn(async () => listRows),
            })),
          })),
        })),
      })),
    };

    let tenantCall = 0;
    const database = {
      withTenant: vi.fn(async (_wsId: string, fn: (t: unknown) => Promise<unknown>) => {
        tenantCall += 1;
        return fn(tenantCall === 1 ? tx : listTx);
      }),
    };

    const members = new MembersService(database as never, new AuditService());
    const result = await members.transferOwnership(
      { workspaceId: wsId, slug: 'acme', name: 'Acme', role: 'owner', capabilities: [] },
      ownerId,
      memberId,
      'req-transfer',
    );

    expect(updates).toEqual([{ role: 'owner' }, { role: 'admin' }]);
    expect(result.map((m) => [m.userId, m.role, m.isYou])).toEqual([
      [ownerId, 'admin', true],
      [memberId, 'owner', false],
    ]);
  });
});
