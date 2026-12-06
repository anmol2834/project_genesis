import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DatabaseService } from '../../../infrastructure/database/database.service.js';
import { users } from '../../../infrastructure/database/schema/core.schema.js';
import type { OidcIdentityProfile } from './oidc.service.js';

export interface UserRecord {
  id: string;
  issuer: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  lastWorkspaceId: string | null;
}

export type UserProfile = Omit<UserRecord, 'lastWorkspaceId'>;

const PROFILE_CACHE_TTL_MS = 60_000;
const PROFILE_CACHE_MAX = 5_000;

@Injectable()
export class UsersService {
  private readonly profiles = new Map<string, { value: UserProfile; expiresAt: number }>();

  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  /**
   * One internal user per verified (issuer, subject). Profile attributes are
   * refreshed from the ID token on each login; email never links accounts.
   */
  async upsertFromOidc(profile: OidcIdentityProfile): Promise<UserRecord> {
    const record = await this.database.withContext(
      { oidcIssuer: profile.issuer, oidcSubject: profile.subject },
      async (tx) => {
        const now = new Date();
        const [row] = await tx
          .insert(users)
          .values({
            issuer: profile.issuer,
            subject: profile.subject,
            email: profile.email,
            emailVerified: profile.emailVerified,
            displayName: profile.displayName,
            lastLoginAt: now,
          })
          .onConflictDoUpdate({
            target: [users.issuer, users.subject],
            set: {
              email: profile.email,
              emailVerified: profile.emailVerified,
              // Keep a name the user chose during onboarding if the IdP has none.
              displayName: sql`COALESCE(${profile.displayName}, ${users.displayName})`,
              lastLoginAt: now,
              updatedAt: now,
            },
          })
          .returning();
        return toRecord(row);
      },
    );
    this.profiles.delete(record.id);
    return record;
  }

  async setDisplayName(userId: string, displayName: string): Promise<void> {
    this.profiles.delete(userId);
    await this.database.withUserContext(userId, (tx) =>
      tx
        .update(users)
        .set({ displayName, updatedAt: new Date() })
        .where(eq(users.id, userId)),
    );
    this.profiles.delete(userId);
  }

  /**
   * The profile shown with every authenticated request. It only changes
   * through this service (sign-in upsert, display name), which clears the
   * entry, so a short per-process cache saves a transaction on each request.
   * Session validity is never cached.
   */
  async profile(userId: string): Promise<UserProfile | null> {
    const cached = this.profiles.get(userId);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const [row] = await this.database.withUserContext(userId, (tx) =>
      tx
        .select({
          id: users.id,
          issuer: users.issuer,
          email: users.email,
          emailVerified: users.emailVerified,
          displayName: users.displayName,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1),
    );
    if (!row) {
      this.profiles.delete(userId);
      return null;
    }
    if (this.profiles.size >= PROFILE_CACHE_MAX) {
      const oldest = this.profiles.keys().next().value;
      if (oldest !== undefined) this.profiles.delete(oldest);
    }
    this.profiles.set(userId, { value: row, expiresAt: Date.now() + PROFILE_CACHE_TTL_MS });
    return row;
  }
}

function toRecord(row: typeof users.$inferSelect): UserRecord {
  return {
    id: row.id,
    issuer: row.issuer,
    email: row.email,
    emailVerified: row.emailVerified,
    displayName: row.displayName,
    lastWorkspaceId: row.lastWorkspaceId,
  };
}
