import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

export const DEFAULT_EMBEDDING_DIMENSIONS = 1536;

export const WORKSPACE_ROLES = ['owner', 'admin', 'member'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];
export const INVITABLE_ROLES = ['admin', 'member'] as const;
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

/** How the organization sells: decides which knowledge is collected and retrieved. */
export const BUSINESS_TYPES = ['product', 'service', 'hybrid'] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

/**
 * A person, keyed by the verified OIDC (issuer, subject) pair. Email is a
 * profile attribute only and never grants membership by itself.
 */
export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    issuer: text('issuer').notNull(),
    subject: text('subject').notNull(),
    email: text('email'),
    emailVerified: boolean('email_verified').notNull().default(false),
    displayName: text('display_name'),
    lastWorkspaceId: uuid('last_workspace_id').references(
      (): AnyPgColumn => workspaces.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('users_issuer_subject_uidx').on(table.issuer, table.subject),
    index('users_email_lower_idx').on(sql`lower(${table.email})`),
    check(
      'users_issuer_subject_present',
      sql`length(${table.issuer}) > 0 AND length(${table.subject}) > 0`,
    ),
  ],
);

export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    createdByUserId: uuid('created_by_user_id').references(
      (): AnyPgColumn => users.id,
      { onDelete: 'set null' },
    ),
    creationKey: text('creation_key'),
    businessType: text('business_type').$type<BusinessType>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('workspaces_creator_creation_key_uidx')
      .on(table.createdByUserId, table.creationKey)
      .where(sql`${table.creationKey} IS NOT NULL`),
  ],
);

export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').$type<WorkspaceRole>().notNull().default('member'),
    invitedByUserId: uuid('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('memberships_workspace_user_uidx').on(
      table.workspaceId,
      table.userId,
    ),
    index('memberships_user_idx').on(table.userId),
    index('memberships_workspace_role_idx').on(table.workspaceId, table.role),
    check(
      'memberships_role_valid',
      sql`${table.role} IN ('owner', 'admin', 'member')`,
    ),
  ],
);

/**
 * Expiring, revocable, single-use invitations bound to one workspace, one
 * intended (verified) email address and one permitted role. Only a SHA-256
 * hash of the random token is stored.
 */
export const workspaceInvitations = pgTable(
  'workspace_invitations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').$type<InvitableRole>().notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    invitedByUserId: uuid('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    otpHash: text('otp_hash'),
    otpExpiresAt: timestamp('otp_expires_at', { withTimezone: true }),
    otpAttempts: integer('otp_attempts').notNull().default(0),
    otpSentAt: timestamp('otp_sent_at', { withTimezone: true }),
    otpVerifiedAt: timestamp('otp_verified_at', { withTimezone: true }),
    lastSentAt: timestamp('last_sent_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    deliveryChannel: text('delivery_channel').notNull().default('email'),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedByUserId: uuid('accepted_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedByUserId: uuid('revoked_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
  },
  (table) => [
    uniqueIndex('workspace_invitations_pending_email_uidx')
      .on(table.workspaceId, table.email)
      .where(sql`${table.acceptedAt} IS NULL AND ${table.revokedAt} IS NULL`),
    index('workspace_invitations_ws_created_idx').on(
      table.workspaceId,
      table.createdAt,
    ),
    index('workspace_invitations_email_pending_idx')
      .on(table.email)
      .where(sql`${table.acceptedAt} IS NULL AND ${table.revokedAt} IS NULL`),
    check(
      'workspace_invitations_role_valid',
      sql`${table.role} IN ('admin', 'member')`,
    ),
    check(
      'workspace_invitations_email_normalized',
      sql`${table.email} = lower(${table.email}) AND position('@' in ${table.email}) > 1`,
    ),
    check(
      'workspace_invitations_single_outcome',
      sql`NOT (${table.acceptedAt} IS NOT NULL AND ${table.revokedAt} IS NOT NULL)`,
    ),
  ],
);

/**
 * Server-side sessions. The browser only holds an opaque random handle; the
 * database stores its SHA-256 hash, so a database read cannot replay a session.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    remember: boolean('remember').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    idleExpiresAt: timestamp('idle_expires_at', { withTimezone: true }).notNull(),
    absoluteExpiresAt: timestamp('absolute_expires_at', {
      withTimezone: true,
    }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: text('revoked_reason'),
  },
  (table) => [
    index('sessions_user_idx').on(table.userId),
    index('sessions_absolute_expires_idx').on(table.absoluteExpiresAt),
  ],
);

/**
 * Short-lived, single-use OIDC authorization transactions. The browser holds a
 * random handle in a host-only cookie; PKCE verifier, nonce, state and return
 * path are stored encrypted server-side.
 */
export const loginTransactions = pgTable(
  'login_transactions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    handleHash: text('handle_hash').notNull().unique(),
    payloadEnc: text('payload_enc').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
  },
  (table) => [index('login_transactions_expires_idx').on(table.expiresAt)],
);

export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, {
      onDelete: 'cascade',
    }),
    actorUserId: uuid('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    requestId: text('request_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('audit_events_ws_created_idx').on(table.workspaceId, table.createdAt),
    index('audit_events_actor_idx').on(table.actorUserId),
  ],
);

/**
 * Minimal RLS-protected workspace-scoped record used for storage/retrieval
 * and tenant-isolation foundation verification without business logic.
 */
export const workspaceRecords = pgTable(
  'workspace_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    title: text('title').notNull(),
    searchText: text('search_text').notNull().default(''),
    embedding: vector('embedding', { dimensions: DEFAULT_EMBEDDING_DIMENSIONS }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('workspace_records_ws_code_uidx').on(
      table.workspaceId,
      table.code,
    ),
    index('workspace_records_embedding_hnsw_idx').using(
      'hnsw',
      table.embedding.op('vector_cosine_ops'),
    ),
  ],
);

export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    idempotencyKey: text('idempotency_key').notNull(),
    queueName: text('queue_name').notNull(),
    jobName: text('job_name').notNull(),
    status: text('status').notNull().default('queued'),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull(),
    resultJson: jsonb('result_json').$type<Record<string, unknown> | null>(),
    attempts: integer('attempts').notNull().default(0),
    errorMessage: text('error_message'),
    traceId: text('trace_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('jobs_ws_idempotency_uidx').on(
      table.workspaceId,
      table.idempotencyKey,
    ),
    index('jobs_ws_status_idx').on(table.workspaceId, table.status),
  ],
);

export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id').references(() => jobs.id, { onDelete: 'cascade' }),
    topic: text('topic').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index('outbox_unpublished_idx').on(table.publishedAt, table.createdAt)],
);

export const storageArtifacts = pgTable(
  'storage_artifacts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    bucket: text('bucket').notNull(),
    objectKey: text('object_key').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    checksumSha256: text('checksum_sha256'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('storage_artifacts_ws_key_uidx').on(
      table.workspaceId,
      table.objectKey,
    ),
  ],
);

/**
 * Projection table intentionally free of PostgreSQL RLS so Neon Realtime live
 * queries can subscribe directly while authorization joins memberships in sealed queries.
 */
export const realtimeJobFeed = pgTable(
  'realtime_job_feed',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    status: text('status').notNull(),
    summary: text('summary').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('realtime_job_feed_job_uidx').on(table.jobId),
    index('realtime_job_feed_ws_idx').on(table.workspaceId, table.updatedAt),
  ],
);

/**
 * RLS-free projection of (workspace, user) access, maintained by a database
 * trigger on memberships. Sealed realtime queries join it so a removed member
 * stops receiving rows as soon as the membership is deleted.
 */
export const realtimeWorkspaceMembers = pgTable(
  'realtime_workspace_members',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.userId], name: 'realtime_workspace_members_pk' })],
);
