import { Inject, Injectable } from '@nestjs/common';
import { and, cosineDistance, desc, eq, sql } from 'drizzle-orm';
import { AiService } from '../ai/ai.service.js';
import { DatabaseService } from '../database/database.service.js';
import { workspaceRecords } from '../database/schema/core.schema.js';

export interface RetrievalHit {
  id: string;
  workspaceId: string;
  code: string;
  title: string;
  score: number;
}

@Injectable()
export class RetrievalService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  async findByExactCode(
    workspaceId: string,
    code: string,
  ): Promise<RetrievalHit | null> {
    return this.database.withTenant(workspaceId, async (tx) => {
      const [row] = await tx
        .select({
          id: workspaceRecords.id,
          workspaceId: workspaceRecords.workspaceId,
          code: workspaceRecords.code,
          title: workspaceRecords.title,
        })
        .from(workspaceRecords)
        .where(
          and(
            eq(workspaceRecords.workspaceId, workspaceId),
            eq(workspaceRecords.code, code),
          ),
        )
        .limit(1);

      return row ? { ...row, score: 1 } : null;
    });
  }

  async searchLexical(
    workspaceId: string,
    query: string,
    limit = 5,
  ): Promise<RetrievalHit[]> {
    return this.database.withTenant(workspaceId, async (tx) => {
      const ftsScore = sql<number>`ts_rank_cd(to_tsvector('simple', coalesce(${workspaceRecords.code}, '') || ' ' || coalesce(${workspaceRecords.title}, '') || ' ' || coalesce(${workspaceRecords.searchText}, '')), plainto_tsquery('simple', ${query}))`;
      const trgmScore = sql<number>`similarity(${workspaceRecords.title}, ${query})`;
      const combinedScore = sql<number>`(${ftsScore} + ${trgmScore})`;

      const rows = await tx
        .select({
          id: workspaceRecords.id,
          workspaceId: workspaceRecords.workspaceId,
          code: workspaceRecords.code,
          title: workspaceRecords.title,
          score: combinedScore,
        })
        .from(workspaceRecords)
        .where(
          and(
            eq(workspaceRecords.workspaceId, workspaceId),
            sql`(
              to_tsvector('simple', coalesce(${workspaceRecords.code}, '') || ' ' || coalesce(${workspaceRecords.title}, '') || ' ' || coalesce(${workspaceRecords.searchText}, '')) @@ plainto_tsquery('simple', ${query})
              OR ${workspaceRecords.title} % ${query}
              OR ${workspaceRecords.code} ILIKE ${'%' + query + '%'}
            )`,
          ),
        )
        .orderBy(desc(combinedScore))
        .limit(limit);

      return rows.map((row) => ({ ...row, score: Number(row.score) }));
    });
  }

  async searchSemantic(
    workspaceId: string,
    query: string,
    limit = 5,
  ): Promise<RetrievalHit[]> {
    const { vector } = await this.ai.embedText(query);

    return this.database.withTenant(workspaceId, async (tx) => {
      const similarity = sql<number>`1 - (${cosineDistance(workspaceRecords.embedding, vector)})`;
      const rows = await tx
        .select({
          id: workspaceRecords.id,
          workspaceId: workspaceRecords.workspaceId,
          code: workspaceRecords.code,
          title: workspaceRecords.title,
          score: similarity,
        })
        .from(workspaceRecords)
        .where(
          and(
            eq(workspaceRecords.workspaceId, workspaceId),
            sql`${workspaceRecords.embedding} IS NOT NULL`,
          ),
        )
        .orderBy(desc(similarity))
        .limit(limit);

      return rows.map((row) => ({ ...row, score: Number(row.score) }));
    });
  }
}
