# ProxiPilot Server & Infrastructure Foundation

ProxiPilot runs a modular NestJS + Fastify API (`server/src/main.ts`, default port `4000`), an independent BullMQ background worker (`server/src/worker.ts`), and a Next.js App Router frontend (`client/`, default port `3000`).

## Architecture Overview

- **HTTP & API (`server/src/main.ts`, `server/src/app.setup.ts`)**: `FastifyAdapter` with `cookie`, `helmet`, `compress`, `cors`, `multipart`, Pino structured logging with redaction (`PINO_REDACT_CONFIG`), `x-request-id` correlation, Zod validation pipe, Swagger `/docs` & `/docs-json`, and Terminus `/health` + `/ready`.
- **Database & RLS (`server/src/infrastructure/database/`)**: `pg` + Drizzle ORM (`drizzle-orm` / `drizzle-kit`), PostgreSQL `vector` (`1536` dims) and `pg_trgm` extensions, separate `MIGRATION_DATABASE_URL` (schema owner) and `DATABASE_URL` (`proxipilot_app` restricted `NOBYPASSRLS` role), fail-closed RLS (`app.workspace_id` / `app.system_worker`), plus optional Neon Realtime (`@neon/realtime`, `realtime_job_feed` without RLS, workspace membership join in sealed queries).
- **Queue & Outbox (`server/src/infrastructure/queue/`, `server/src/worker.ts`)**: Durable `jobs` and transactional `outbox_events` tables in PostgreSQL flushed by `OutboxRelayService` into BullMQ (`ioredis`) and processed by `DiagnosticProcessor` with exponential backoff, configurable `WORKER_CONCURRENCY`, graceful shutdown, and Redis pub/sub SSE fan-out (`JobEventsService`).
- **Storage (`server/src/infrastructure/storage/`)**: AWS SDK v3 S3 client & presigner supporting separated internal container endpoint (`S3_ENDPOINT`) and browser signing endpoint (`S3_PUBLIC_SIGNING_ENDPOINT`), MinIO locally, and IAM task roles in AWS ECS/Fargate when static keys are omitted.
- **Document Processing & PDF (`server/src/infrastructure/documents/`, `server/src/infrastructure/pdf/`)**: PDF.js (`pdfjs-dist`, page refs), ExcelJS (`exceljs`, sheet/row refs), `csv-parse`, `sharp`, pluggable `OcrAdapter` (default `mock` locally, AWS Textract when `OCR_PROVIDER=textract`), and Playwright Chromium + bundled `@fontsource/noto-sans` (`₹` glyph support).
- **AI & Retrieval (`server/src/infrastructure/ai/`, `server/src/infrastructure/retrieval/`)**: Typed `AiProviderContract` backed by OpenAI SDK or deterministic local `mock` embeddings/structured outputs with Zod, plus tenant-scoped exact, PostgreSQL FTS + `pg_trgm`, and `pgvector` semantic search.
- **Identity & organizations (`server/src/modules/identity/`, `server/src/modules/workspaces/`)**: server-managed OIDC (Amazon Cognito or any OIDC issuer) authorization code + PKCE S256 via `openid-client`, opaque server-side sessions in PostgreSQL, a global `AccessPolicyGuard` (every route is `@Public`, `@Authenticated` or `@RequireWorkspace(capability)`; unclassified routes are denied), CSRF protection, Owner/Admin/Member capabilities, invitations and audit events. See [Authentication & organization authorization](#authentication--organization-authorization).
- **Telemetry (`server/src/infrastructure/telemetry/`)**: OpenTelemetry `NodeSDK` (`OTEL_SERVICE_NAME=proxipilot-api`, `WORKER_OTEL_SERVICE_NAME=proxipilot-worker`), API-to-worker W3C trace propagation carrier, and optional `@nestjs/observe` (`OBSERVE_ENABLED`).

## Local Startup (Windows PowerShell)

1. Ensure Docker Desktop (for local Postgres + `pgvector`, Redis, and MinIO) is running, and optionally run `neon login` + `neon deploy` at the repo root (`c:\Users\anmol\webapp\project_genesis`) if provisioning remote Neon Postgres + Realtime.
2. Start local backing services from the repo root:
   ```powershell
   Set-Location "c:\Users\anmol\webapp\project_genesis"
   docker compose up -d
   ```
3. Build, apply idempotent database migrations, and verify server tests:
   ```powershell
   Set-Location "c:\Users\anmol\webapp\project_genesis\server"
   npm run build
   npm run db:migrate
   npm run lint
   npm test
   npm run test:e2e
   npm run test:infra
   ```
4. Start the API (`localhost:4000`), Worker, and Client (`localhost:3000`) in separate terminals:
   ```powershell
   # Terminal 1 — API
   Set-Location "c:\Users\anmol\webapp\project_genesis\server"
   npm run start:dev

   # Terminal 2 — Background Worker
   Set-Location "c:\Users\anmol\webapp\project_genesis\server"
   npm run worker:dev

   # Terminal 3 — Next.js Frontend (same-origin /api/v1 proxy -> :4000)
   Set-Location "c:\Users\anmol\webapp\project_genesis\client"
   npm run dev
   ```
5. To regenerate OpenAPI JSON and client TypeScript types after API route changes:
   ```powershell
   Set-Location "c:\Users\anmol\webapp\project_genesis\server"; npm run build; npm run openapi:generate
   Set-Location "c:\Users\anmol\webapp\project_genesis\client"; npm run gen:api-types
   ```

## Environment Variables Contract

All commit-safe templates live in [`server/.env.example`](./.env.example) and [`../client/.env.example`](../client/.env.example). Local `server/.env` and `client/.env.local` are gitignored.

| Variable | File | Default / Local Status | Placeholder / Replace? | Feature Enabled |
| --- | --- | --- | --- | --- |
| `PORT`, `HOST`, `APP_ORIGIN`, `API_PUBLIC_ORIGIN` | `server/.env` | `4000`, `0.0.0.0`, `http://localhost:3000`, `http://localhost:4000` | No | Fastify API listener & CORS |
| `DATABASE_URL` | `server/.env` | Local `proxipilot_app` URL | Replace in AWS/Neon | Restricted `NOBYPASSRLS` runtime DB role |
| `MIGRATION_DATABASE_URL` | `server/.env` | Local `proxipilot_migrator` URL | Replace in AWS/Neon | Drizzle schema & RLS migrations |
| `NEON_REALTIME_URL`, `NEON_REALTIME_SECRET` | `server/.env` | Empty (optional) | Set via `neon deploy` / `neon env pull` | Sealed Neon Realtime live queries |
| `REDIS_URL`, `QUEUE_PREFIX`, `WORKER_CONCURRENCY` | `server/.env` | Local Redis on `16379` | Replace in production | BullMQ queue, worker, & SSE pub/sub |
| `S3_ENDPOINT`, `S3_PUBLIC_SIGNING_ENDPOINT`, `S3_BUCKET`, `S3_LOCAL_*` | `server/.env` | Local MinIO (`9000`, `proxipilot-dev-private`) | Omit `S3_LOCAL_*` & custom endpoints on ECS | Private S3 uploads & presigned URLs |
| `SESSION_SECRET`, `COOKIE_SECRET` | `server/.env` | Random local 64-hex secrets | Rotate in production | HTTP-only signed cookies & sessions |
| `OIDC_ENABLED`, `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_REDIRECT_URI` | `server/.env` | `false`, `REPLACE_ME_OIDC_*`, `http://localhost:3000/api/v1/auth/callback` | Yes (Cognito / IdP) | Managed OIDC Authorization Code + PKCE |
| `OIDC_SCOPES`, `OIDC_SIGNUP_ENDPOINT`, `OIDC_GOOGLE_IDENTITY_PROVIDER`, `OIDC_PASSWORD_RESET_URL`, `OIDC_LOGOUT_ENDPOINT` | `server/.env` | `openid email profile`, empty | Optional | Sign-up page, Google button, reset link, provider sign-out |
| `SESSION_IDLE_TTL_SECONDS`, `SESSION_ABSOLUTE_TTL_SECONDS`, `SESSION_REMEMBER_*`, `SESSION_COOKIE_SECURE` | `server/.env` | 2h/12h, remember 7d/30d | No | Session idle/absolute expiry and "remember me" |
| `TRUST_PROXY`, `AUTH_THROTTLE_LIMIT`, `INVITATION_THROTTLE_LIMIT` | `server/.env` | `loopback`, `20`, `20` | Set hop count/CIDRs in prod | Trusted proxy hops and auth/invite rate limits |
| `COGNITO_PASSWORD_AUTH_ENABLED`, `PASSWORD_MIN_LENGTH` | `server/.env` | `false`, `10` | Enable with a Cognito pool | Email + password sign-up/sign-in/reset on our own pages |
| `COGNITO_PASSWORD_FLOW`, `COGNITO_USERNAME_MODE` | `server/.env` | `srp`, auto | Optional | Sign-in flow (`srp` needs no client change; `password` needs `ALLOW_USER_PASSWORD_AUTH`) and pool username style (`email` or `alias`) |
| `LEGACY_OIDC_ISSUER` | `server/.env` (migration only) | Empty | Only when migrating old memberships | Maps legacy subject-only memberships |
| `AI_PROVIDER`, `OPENAI_API_KEY`, `OPENAI_CHAT_MODEL`, `OPENAI_EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS` | `server/.env` | `mock`, `REPLACE_ME_OPENAI_*`, `1536` | Yes (`openai` + key/models) | Live OpenAI chat & embeddings (rejected as `mock` in prod) |
| `OCR_PROVIDER`, `AWS_TEXTRACT_REGION` | `server/.env` | `mock`, `us-east-1` | Set `textract` + IAM permissions | Scanned document OCR via AWS Textract |
| `OTEL_SDK_DISABLED`, `OTEL_SERVICE_NAME`, `WORKER_OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT` | `server/.env` | `true`, `proxipilot-api`, `proxipilot-worker` | Enable when collector runs | Distributed OpenTelemetry tracing |
| `OBSERVE_ENABLED`, `OBSERVE_APP_KEY`, `OBSERVE_APP_SECRET` | `server/.env` | `false`, empty | Optional (`npx @nestjs/observe link`) | NestJS Observe dashboard telemetry |
| `NEXT_PUBLIC_API_BASE_PATH`, `API_INTERNAL_ORIGIN` | `client/.env.local` | `/api/v1`, `http://localhost:4000` | No (prod internal origin) | Same-origin Next.js API & SSE proxy |
| `TRUSTED_PROXY_HOPS` | `client/.env.local` | `0` | `1` behind one load balancer | Client IP derivation in the Next proxy |
| `NEXT_PUBLIC_NEON_REALTIME_URL` | `client/.env.local` | Empty | Optional (`neon deploy`) | Browser Neon Realtime WebSocket client |

See [`../infra/ecs/README.md`](../infra/ecs/README.md) for AWS ECS/Fargate task roles, RDS/ElastiCache, and production startup validation requirements.

## Authentication & organization authorization

"Workspace" is the internal identifier for an organization.

### Request flow

1. The browser only talks to `APP_ORIGIN`. `/api/v1/*` is forwarded by the Next route handler (`client/app/api/v1/[...path]/route.ts`), which drops client-supplied `X-Forwarded-*` headers and passes redirects and every `Set-Cookie` header through unchanged.
2. `GET /api/v1/auth/login` stores a single-use login transaction (state, nonce, PKCE verifier, sanitized `returnTo`, remember-me) in Postgres, sealed in a short-lived HttpOnly cookie, and redirects to the provider.
3. `GET /api/v1/auth/callback` consumes the transaction atomically, exchanges the code at the exact `OIDC_REDIRECT_URI`, and has `openid-client` validate issuer, audience, signature, expiry, state and nonce. It then upserts the user on `(issuer, subject)`, rotates the session and redirects to a same-origin path only.
4. The session is an opaque random handle in a host-only HttpOnly cookie (`__Host-` and `Secure` in production, `SameSite=Lax`). Only its SHA-256 hash is stored. It expires on idle and absolute timeouts and is revoked durably on sign-out.
5. Every request runs session → canonical workspace → membership → capability. The slug, `:workspaceId` parameter and `X-Workspace-Id` header only select a workspace; conflicting selectors are rejected, and a workspace the user isn't a member of answers `404`.
6. Unsafe methods with a session cookie need a trusted `Origin` and the `x-csrf-token` from `GET /api/v1/auth/session`. This includes `POST /auth/logout`.
7. Tenant queries run in one transaction with `app.user_id` / `app.workspace_id` set locally, under `FORCE ROW LEVEL SECURITY`. The runtime role `proxipilot_app` is not a table owner and has no `BYPASSRLS`; migration `0002` asserts both.

### Role matrix

| Capability | Owner | Admin | Member |
| --- | :-: | :-: | :-: |
| View workspace, members, run/read diagnostics | ✓ | ✓ | ✓ |
| Rename workspace, read audit log, view invitations | ✓ | ✓ | – |
| Invite / revoke invitations | any role | Member role only | – |
| Change roles | ✓ (never own role) | – | – |
| Remove members | anyone | Members only | – |
| Leave workspace | ✓ (unless last owner) | ✓ | ✓ |
| Transfer ownership | ✓ (to another member; the old owner becomes Admin) | – | – |

Every workspace always keeps at least one Owner. A deferred database constraint enforces this under concurrency, and the API answers `409 last_owner`. A role in one workspace has no effect in any other.

### Invitations

An invitation belongs to one workspace, one email and one role. It expires after `INVITATION_TTL_HOURS` and can be revoked. Only the SHA-256 hash of its 256-bit token is stored. The inviter sees the link once (`/invite#token=…`); the fragment is never sent to servers or logs. Opening the link only previews it. Accepting it requires a signed-in user whose verified email matches, and consumes it atomically. Email alone never grants membership.

### Sign-in methods

- **Email + password** (`/signup`, `/login`, `/forgot-password`): `POST /api/v1/auth/password/{signup,confirm,resend,login,challenge,forgot,reset}`.
  - Proxied to the Cognito user pool with `SECRET_HASH`; Cognito stores passwords, sends codes and enforces lockout.
  - These endpoints require our `Origin` (login-CSRF defence) and are rate limited.
  - Responses never reveal whether an email is registered.
  - An MFA challenge is kept in a sealed, HttpOnly, 5-minute cookie.
  - A password reset ends the user's other sessions.
- **Google**: redirect flow through Cognito (`identity_provider=Google`).
- **Shared ending:** both verify Cognito's ID token (signature against JWKS, issuer, audience, `token_use`, expiry), then create the same server-side session. Cognito's tokens are discarded and its refresh token revoked.

Step-by-step Cognito and Google setup, plus a deployable user-pool template: [`../infra/cognito/README.md`](../infra/cognito/README.md).

### Provider settings (manual, per environment)

Amazon Cognito app client:

- Allowed callback URLs: `http://localhost:3000/api/v1/auth/callback` (local) and `https://<app-domain>/api/v1/auth/callback` (production). These must equal `OIDC_REDIRECT_URI` exactly.
- Allowed sign-out URLs: `http://localhost:3000/login?signedOut=1` and `https://<app-domain>/login?signedOut=1`. Only needed when `OIDC_LOGOUT_ENDPOINT` (`https://<cognito-domain>/logout`) is set.
- OAuth grant: Authorization code only (no implicit). Scopes: `openid email profile`. PKCE is always sent.
- Confidential client with a secret (`OIDC_CLIENT_SECRET`), or a public client with an empty secret.
- `OIDC_ISSUER_URL` = `https://cognito-idp.<region>.amazonaws.com/<user-pool-id>`.
- Google: add Google as a federated identity provider, enable it on the app client, map `email` and `email_verified`, and set `OIDC_GOOGLE_IDENTITY_PROVIDER=Google`. Login then sends `identity_provider=Google`.
- Optional: `OIDC_SIGNUP_ENDPOINT=https://<cognito-domain>/signup` and a password-reset page in `OIDC_PASSWORD_RESET_URL`.
- Production: put one load balancer in front, set `TRUST_PROXY=1` on the API and `TRUSTED_PROXY_HOPS=1` on Next.js, and serve over HTTPS. The API refuses to start in production without OIDC, with `TRUST_PROXY=true`, or with non-HTTPS origins.

### Migration `0002_identity_authz` and rollback

- **Before migrating:** take a snapshot or Neon branch. The migration ends every existing session (they had no user binding) and changes `memberships` to reference internal user IDs.
- **Legacy memberships** keyed only by OIDC subject are mapped only when `LEGACY_OIDC_ISSUER` names their issuer. Otherwise they are copied to `legacy_subject_memberships`, which the runtime role cannot read, and removed. Nothing is ever imported from browser storage.
- **Apply:** `npm run build && npm run db:migrate` (uses `MIGRATION_DATABASE_URL`).
- **Rollback:** there is no automatic down migration, because it would discard users, invitations and audit history. Restore the pre-migration snapshot or branch and deploy the previous application build. Users sign in again afterwards.

### Migration `0003_workspace_business_type`

Adds nullable `workspaces.business_type` (`product` | `service` | `hybrid`, CHECK-constrained). Additive and safe to run on a live database; take a branch first as usual and apply with `npm run build && npm run db:migrate`.

- `POST /api/v1/workspaces` now **requires** `businessType`; `PATCH /api/v1/workspaces/:id` accepts `name` and/or `businessType` (owners/admins, `workspace.update`), audited as `workspace.updated`.
- Workspace context (`by-slug`, `:id`) and `GET /me/workspaces` return `businessType`. Existing workspaces stay `null` until an owner/admin picks one in the app (the UI asks and treats `null` like `hybrid` meanwhile).
- Sign-up flow: `/signup` takes only email + password (`name` is optional on `POST /auth/password/signup`); after verification the user lands on `/onboarding` ("Create your workspace": name, company, business type) unless they already belong to a workspace or came from an invitation.
- Future ingestion/retrieval should key off `workspaces.business_type` (server-owned), not client state.

### Migration `0004_knowledge_ingestion` (Knowledge Center backend)

Adds the 19 `knowledge_*` tables (sources, immutable versions, uploads, imports, staged regions/cells/passages, column decisions, mapping templates, review issues, evidence, entities, facts, commercial observations, aliases, publications, chunks, pgvector embeddings, index generations, jobs) with composite tenant foreign keys and forced RLS. Additive: take a branch, then `npm run build && npm run db:migrate`. Rollback = drop the `knowledge_*` tables and deploy the previous build.

Runbook (stuck imports, replaying a job, reindexing, recovering a publication), API contract, configuration and release gates: [`docs/knowledge-ingestion.md`](./docs/knowledge-ingestion.md). New settings: `STORAGE_DRIVER`, `STORAGE_FILESYSTEM_ROOT`, `KNOWLEDGE_WORKER_IN_API`, `KNOWLEDGE_WORKER_CONCURRENCY`, `KNOWLEDGE_EMBED_BATCH_SIZE`, `KNOWLEDGE_EMBED_TIMEOUT_MS`, `KNOWLEDGE_MAX_ROWS_PER_FILE`, `KNOWLEDGE_MAX_DOCUMENT_PAGES` (see `.env.example`). Run the worker (`npm run worker:prod`) wherever the API runs; it also processes knowledge jobs.

### Tests

```powershell
npm test                     # unit + smoke (includes the access-policy pipeline)
npm run test:e2e
# Isolated database whose name ends in _test (the suites refuse anything else):
$env:AUTHZ_DATABASE_URL="postgresql://proxipilot_app:local_app_password@localhost:15432/proxipilot_authz_test"
$env:AUTHZ_MIGRATION_DATABASE_URL="postgresql://proxipilot_migrator:local_migration_password@localhost:15432/proxipilot_authz_test"
npm run test:authz           # DB roles/RLS, pooled-connection reuse, 7 acceptance scenarios
npm run test:browser         # real Chromium via Next proxy + controlled OIDC issuer (ports 3100/4100)
# Knowledge ingestion on real PG + pgvector (isolated *_test DB; API runs as proxipilot_app):
$env:KNOWLEDGE_MIGRATION_DATABASE_URL="<owner URL to proxipilot_knowledge_test>"
$env:KNOWLEDGE_DATABASE_URL="<same URL>&options=-c%20role%3Dproxipilot_app"
npm run test:knowledge
$env:KNOWLEDGE_SEMANTIC="1"; npm run test:knowledge-semantic   # real embedding model, Hindi/Hinglish/English fixture
```

`test/support/oidc-test-issuer.mjs` is a controlled local OIDC issuer (discovery, JWKS, PKCE-checked code exchange, RS256 ID tokens). It is for tests only. Run it alone with `npm run oidc:test-issuer`.
