# Graph Report - project_genesis  (2026-12-07)

## Corpus Check
- 235 files · ~111,219 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 106 file(s) not represented in the graph (top: (none) 84, .scss 13, .ico 3)
- WARNING: 106 of 374 files seen (28%) have no supported extractor and are missing from this graph entirely. It may look complete while representing only part of the codebase.

## Summary
- 1812 nodes · 4323 edges · 95 communities (68 shown, 27 thin omitted)
- Extraction: 97% EXTRACTED · 3% INFERRED · 0% AMBIGUOUS · INFERRED: 143 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `4c1c2fae`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- .callback
- document-processing.smoke.spec.ts
- App Module & Exception Filters
- client.ts
- StorageService
- Server Runtime Dependencies
- Docker Compose Services
- Server Dev Tooling
- LoginClientView.tsx
- Quotation Plan Architecture
- Diagnostic Job Queue
- DiagnosticProcessor
- How-It-Works Section
- WorkspaceClientView.tsx
- Fastify Bootstrap & Swagger
- Server AGENTS.md
- auth-flow.browser.mjs
- AI Service & Zod
- SessionService
- WorkspaceAccess
- FAQ & Sample Workspaces
- Client Dev Dependencies
- workspaces.service.ts
- Server npm Scripts
- Server TS Config
- react
- Use Cases Section
- KnowledgeCategoryUploadView.tsx
- Client TS Config
- invitations.service.ts
- shadcn Components Config
- Client Runtime Dependencies
- OpenTelemetry & Logging
- QueryProvider.tsx
- CognitoPasswordService
- Global Cache & DB Modules
- Outbox Relay
- @nestjs/common
- AI Reasoning & Tool UI
- reviews-config.ts
- [slug]/layout.tsx
- server/package.json
- apiError
- Next.js API Proxy Route
- [slug]/page.tsx
- app-config.module.ts
- cognito-srp.ts
- health.controller.ts
- Home Page & Footer
- OnboardingClientView.tsx
- ProxiPilot Server README
- next
- logger.module.ts
- access-policy.guard.ts
- users.service.ts
- Pricing Section
- DatabaseService
- Card UI Component
- WorkspaceShellContext.tsx
- OidcService
- InvitationsService
- Root Neon Config
- Database Migrations
- Server TS Build Config
- CacheService
- Nest CLI Config
- Oxlint Config
- InviteClientView.tsx
- Client ESLint Config
- cn() Utility
- Client npm Scripts
- .accept
- JobEventsService
- pdf.service.ts
- OidcTestIssuer
- Cognito setup: email + password and Google sign-in
- .canActivate
- schema.ts
- @neon/realtime@^0.2.2

## God Nodes (most connected - your core abstractions)
1. `@nestjs/common` - 72 edges
2. `react` - 67 edges
3. `DatabaseService` - 46 edges
4. `next` - 44 edges
5. `lucide-react` - 40 edges
6. `WorkspaceAccess` - 39 edges
7. `AuthContext` - 35 edges
8. `@nestjs/config` - 34 edges
9. `SessionService` - 30 edges
10. `CognitoPasswordService` - 29 edges

## Surprising Connections (you probably didn't know these)
- `Client Next.js app (create-next-app, app/page.tsx)` --conceptually_related_to--> `Web workspace (React, Vite, MUI, TanStack Query)`  [AMBIGUOUS]
  client/README.md → AI_Quotation_Implementation_Plan.md
- `Production Deployment Blueprint (ECS Fargate, RDS, Redis, S3, Cognito)` --implements--> `AWS pilot hosting (ECS, RDS, managed Redis, S3, Cognito)`  [INFERRED]
  infra/ecs/README.md → AI_Quotation_Implementation_Plan.md
- `Separate MIGRATION_DATABASE_URL and proxipilot_app NOBYPASSRLS role` --implements--> `Tenant enforcement via transaction-scoped PostgreSQL RLS`  [INFERRED]
  infra/ecs/README.md → AI_Quotation_Implementation_Plan.md
- `ElastiCache Valkey/Redis queue (TLS, QUEUE_PREFIX)` --implements--> `BullMQ jobs with PostgreSQL transactional outbox`  [INFERRED]
  infra/ecs/README.md → AI_Quotation_Implementation_Plan.md
- `AI_PROVIDER=openai / OCR_PROVIDER=textract (mock rejected in prod)` --implements--> `Document & AI adapters (PDF.js, ExcelJS, Textract OCR, OpenAI LLM)`  [INFERRED]
  infra/ecs/README.md → AI_Quotation_Implementation_Plan.md

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **ProxiPilot production deployment components** — infra_ecs_readme_api_service, infra_ecs_readme_worker_service, infra_ecs_readme_database_roles, infra_ecs_readme_redis_queue, infra_ecs_readme_private_s3, infra_ecs_readme_cognito_oidc [EXTRACTED 1.00]
- **ProxiPilot durable job pipeline (outbox, BullMQ worker, SSE fan-out)** — server_readme_outbox_relay, server_readme_bullmq_worker, server_readme_diagnosticprocessor, server_readme_jobeventsservice [EXTRACTED 1.00]
- **Quote pricing to approval and issue flow** — ai_quotation_implementation_plan_price_resolver, ai_quotation_implementation_plan_calculation_contract, ai_quotation_implementation_plan_golden_fixture, ai_quotation_implementation_plan_approval_state_machine, ai_quotation_implementation_plan_pdf_renderer [INFERRED 0.85]

## Communities (95 total, 27 thin omitted)

### Community 0 - ".callback"
Cohesion: 0.17
Nodes (3): safeReturnPath(), AuthController, firstString()

### Community 1 - "document-processing.smoke.spec.ts"
Cohesion: 0.11
Nodes (14): csv-parse, exceljs, sharp, csv-parse@^7.0.3, exceljs@^4.4.0, DocumentProcessingService, ensurePdfWorkerConfigured(), formatCellValue() (+6 more)

### Community 2 - "App Module & Exception Filters"
Cohesion: 0.06
Nodes (17): AiModule, MailModule, RateLimitModule, RetrievalModule, ApprovalsModule, AuditModule, BillingModule, CatalogModule (+9 more)

### Community 3 - "client.ts"
Cohesion: 0.08
Nodes (46): metadata, WorkspaceDiagnosticsPage(), DiagnosticsClientView(), StreamedDiagnosticEvent, useCan(), useWorkspaceAccess(), WorkspaceAccessReactContext, WorkspaceShellProvider() (+38 more)

### Community 5 - "Server Runtime Dependencies"
Cohesion: 0.05
Nodes (38): decimal.js, @fastify/compress, @fastify/cookie, @fastify/cors, @fastify/helmet, @fastify/static, @fontsource/noto-sans, @neon/realtime-drizzle (+30 more)

### Community 6 - "Docker Compose Services"
Cohesion: 0.05
Nodes (47): MC_HOST_local, MINIO_ROOT_PASSWORD, MINIO_ROOT_USER, POSTGRES_DB, POSTGRES_PASSWORD, POSTGRES_USER, interval, retries (+39 more)

### Community 7 - "Server Dev Tooling"
Cohesion: 0.06
Nodes (33): drizzle-kit, @nestjs/mau, @nestjs/testing, oxlint, oxlint-tsgolint, pino-pretty, source-map-support, @swc/core (+25 more)

### Community 8 - "LoginClientView.tsx"
Cohesion: 0.15
Nodes (34): ForgotPasswordPage(), metadata, LoginPage(), metadata, metadata, SignupPage(), evaluatePasswordStrength(), AUTH_ERROR_MESSAGES (+26 more)

### Community 9 - "Quotation Plan Architecture"
Cohesion: 0.06
Nodes (44): AI tool contract (read tools, draft tools, commercial actions), Screen and /api/v1 workspace API map, Approval, preview and issue state machine, AWS pilot hosting (ECS, RDS, managed Redis, S3, Cognito), Build sequence stages 0-10 with acceptance gates, BUILD_STATUS.md delivery tracker, BullMQ jobs with PostgreSQL transactional outbox, Calculation contract (discount, tax, rounding policy) (+36 more)

### Community 10 - "Diagnostic Job Queue"
Cohesion: 0.21
Nodes (13): bullmq, @nestjs/bullmq, jobs, realtimeJobFeed, DiagnosticJobSummary, EnqueueDiagnosticJobInput, JobProgressPayload, PendingOutboxRow (+5 more)

### Community 12 - "How-It-Works Section"
Cohesion: 0.13
Nodes (23): ChatReplyBullet, ChatReplyMetric, HOW_IT_WORKS_SCENARIO_ORDER, HOW_IT_WORKS_SCENARIOS, HowItWorksScenario, HowItWorksScenarioId, PdfDownloadAttachment, VectorSearchChunk (+15 more)

### Community 13 - "WorkspaceClientView.tsx"
Cohesion: 0.08
Nodes (45): CodeBlock(), ContextMeterPill(), FileTree(), FileTreeNode, ChainOfThought(), ChainOfThoughtProps, TraceStepItem, CheckpointBanner() (+37 more)

### Community 14 - "Fastify Bootstrap & Swagger"
Cohesion: 0.14
Nodes (16): @nestjs/core, @nestjs/platform-fastify, envPath, AppModule, buildOpenApiDocument(), configureApp(), createFastifyAdapter(), initTelemetry() (+8 more)

### Community 15 - "Server AGENTS.md"
Cohesion: 0.40
Nodes (5): Server AGENTS.md, Nest first-party packages list, npx @nestjs/observe link (OBSERVE_APP_KEY), Observe MCP server, Server CLAUDE.md

### Community 16 - "auth-flow.browser.mjs"
Cohesion: 0.06
Nodes (26): clientRoot, nextConfig, playwright, playwright@^1.65.2, API_PORT, APP_PORT, children, clientDir (+18 more)

### Community 17 - "AI Service & Zod"
Cohesion: 0.09
Nodes (12): openai, zod, openai@^7.71.0, zod@^4.6.7, AiService, buildDeterministicFixtureEmbedding(), AiProviderContract, EmbeddingResponse (+4 more)

### Community 18 - "SessionService"
Cohesion: 0.11
Nodes (10): deriveKey(), hmac(), openJson(), randomToken(), safeEqual(), sealJson(), sha256(), LoginTransactionPayload (+2 more)

### Community 19 - "WorkspaceAccess"
Cohesion: 0.06
Nodes (25): Authenticated(), RequireWorkspace(), CurrentUser, CurrentWorkspace, RequestId, HttpExceptionFilter, stripQuery(), ApiErrorEnvelope (+17 more)

### Community 20 - "FAQ & Sample Workspaces"
Cohesion: 0.13
Nodes (16): FaqEvidenceVisual(), FaqEvidenceVisualProps, FaqSection(), BriefParagraph, FAQ_QUESTIONS, FaqQuestionId, FaqQuestionItem, FIXED_WORKSPACE_QUESTION (+8 more)

### Community 21 - "Client Dev Dependencies"
Cohesion: 0.13
Nodes (20): devDependencies, openapi-typescript@^7.13.0, sass@^1.108.2, tailwindcss@^4.3.5, @tailwindcss/turbopack@^4.3.5, @types/node@^20, @types/react@^19, @types/react-dom@^19 (+12 more)

### Community 22 - "workspaces.service.ts"
Cohesion: 0.10
Nodes (11): auditEvents, UsersService, AuditAction, AuditEventInput, AuditService, CreateWorkspaceInput, WorkspacesService, isUsableSlug() (+3 more)

### Community 23 - "Server npm Scripts"
Cohesion: 0.08
Nodes (24): scripts, build, db:generate, db:migrate, deploy, format, lint, oidc:test-issuer (+16 more)

### Community 24 - "Server TS Config"
Cohesion: 0.10
Nodes (20): compilerOptions, allowSyntheticDefaultImports, declaration, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, incremental, isolatedModules (+12 more)

### Community 25 - "react"
Cohesion: 0.11
Nodes (25): FormattedBullet, HERO_MEDIA, HERO_NAV_ITEMS, HERO_TRUST_ITEMS, NavItem, PILOT_SCENARIOS, PilotQuoteLine, PilotReasoningStep (+17 more)

### Community 26 - "Use Cases Section"
Cohesion: 0.13
Nodes (17): UseCasesSectionProps, WEEKDAYS, AARNA_ONBOARDING_ITEMS, AARNA_REVIEW_SLOTS, ASSIGNED_WORK_ITEMS, AssignedWorkItem, INITIAL_FILE_IDS, KnowledgeFile (+9 more)

### Community 27 - "KnowledgeCategoryUploadView.tsx"
Cohesion: 0.14
Nodes (22): KnowledgeCategoryPage(), metadata, KnowledgeCategoryUploadPage(), metadata, metadata, WorkspaceKnowledgePage(), KnowledgeCategoryDetailView(), getFileExtension() (+14 more)

### Community 28 - "Client TS Config"
Cohesion: 0.11
Nodes (18): compilerOptions, allowJs, esModuleInterop, incremental, isolatedModules, jsx, lib, module (+10 more)

### Community 29 - "invitations.service.ts"
Cohesion: 0.10
Nodes (33): drizzle-orm, ApiError, SchemaStatus, AppDatabase, applyDbContext(), CONTEXT_SETTINGS, pgErrorOf(), RequestDbContext (+25 more)

### Community 30 - "shadcn Components Config"
Cohesion: 0.11
Nodes (17): aliases, components, hooks, lib, ui, utils, iconLibrary, rsc (+9 more)

### Community 31 - "Client Runtime Dependencies"
Cohesion: 0.12
Nodes (16): dependencies, cn@^0.5.2, lenis@^1.3.30, lucide-react@^1.87.0, motion@^14.14.0, @neon/realtime-react@^0.2.0, next@16.5.0, radix-ui@^1.8.1 (+8 more)

### Community 32 - "OpenTelemetry & Logging"
Cohesion: 0.12
Nodes (15): @opentelemetry/api, @opentelemetry/auto-instrumentations-node, @opentelemetry/exporter-trace-otlp-http, @opentelemetry/sdk-node, pino, @opentelemetry/api@^1.10.0, @opentelemetry/auto-instrumentations-node@^0.84.1, @opentelemetry/exporter-trace-otlp-http@^0.302.0 (+7 more)

### Community 33 - "QueryProvider.tsx"
Cohesion: 0.11
Nodes (23): inter, jetbrainsMono, metadata, plusJakarta, RootLayout(), STRUCTURED_DATA, viewport, isPublicPath() (+15 more)

### Community 35 - "Global Cache & DB Modules"
Cohesion: 0.16
Nodes (4): CacheModule, DatabaseModule, QueueModule, StorageModule

### Community 36 - "Outbox Relay"
Cohesion: 0.15
Nodes (3): withSystemWorkerContext(), OutboxRelayService, WorkerModule

### Community 37 - "@nestjs/common"
Cohesion: 0.07
Nodes (44): fastify, @nestjs/common, @nestjs/config, @nestjs/swagger, @nestjs/throttler, BLOCKED_PREFIXES, authThrottle(), invitationThrottle() (+36 more)

### Community 38 - "AI Reasoning & Tool UI"
Cohesion: 0.14
Nodes (18): CheckpointProps, ConfirmationProps, MessageActionsProps, Reasoning(), ReasoningProps, ShimmerText(), ShimmerTextProps, SuggestionsProps (+10 more)

### Community 39 - "reviews-config.ts"
Cohesion: 0.21
Nodes (3): CustomerReviewsSectionProps, CLIENT_STORIES, ClientStoryItem

### Community 40 - "[slug]/layout.tsx"
Cohesion: 0.14
Nodes (22): AppResolverPage(), instant, metadata, ResolveWorkspace(), instant, WorkspaceGate(), WorkspaceLoading(), WorkspaceSlugLayout() (+14 more)

### Community 41 - "server/package.json"
Cohesion: 0.08
Nodes (25): @aws-sdk/client-textract, @fastify/multipart, @nestjs/cli, @nestjs/schematics, @opentelemetry/semantic-conventions, pdfjs-dist, prettier, reflect-metadata (+17 more)

### Community 42 - "apiError"
Cohesion: 0.29
Nodes (3): Public(), apiError(), PasswordAuthController

### Community 43 - "Next.js API Proxy Route"
Cohesion: 0.27
Nodes (12): clientIp(), DELETE(), forwardProxy(), GET(), HEAD(), HOP_BY_HOP_REQUEST_HEADERS, HOP_BY_HOP_RESPONSE_HEADERS, OPTIONS() (+4 more)

### Community 44 - "[slug]/page.tsx"
Cohesion: 0.67
Nodes (3): metadata, WorkspaceLoadingFallback(), WorkspaceRoutePage()

### Community 45 - "app-config.module.ts"
Cohesion: 0.12
Nodes (15): aiConfig, appConfig, AppConfigModule, parseTrustProxy(), databaseConfig, DEV_CREDENTIAL_MARKERS, EnvConfig, envSchema (+7 more)

### Community 46 - "cognito-srp.ts"
Cohesion: 0.22
Nodes (17): hexHash(), modPow(), padHex(), probablePrime(), SRP_G, SRP_K, SRP_N, SRP_N_HEX (+9 more)

### Community 47 - "health.controller.ts"
Cohesion: 0.13
Nodes (10): @aws-sdk/client-s3, @aws-sdk/s3-request-presigner, ioredis, @nestjs/terminus, @aws-sdk/client-s3@^3.1185.0, @aws-sdk/s3-request-presigner@^3.1185.0, ioredis@^6.1.1, @nestjs/terminus@^12.2.0 (+2 more)

### Community 48 - "Home Page & Footer"
Cohesion: 0.18
Nodes (13): HomePage(), CustomerReviewsSection(), FinalCtaSection(), PostHeroWorkspace(), SampleWorkspacesSection(), FooterLinkItem, FooterNavList(), LEGAL_COMPLIANCE_LINKS (+5 more)

### Community 49 - "OnboardingClientView.tsx"
Cohesion: 0.20
Nodes (16): instant, metadata, OnboardingGate(), OnboardingPage(), SIGNUP_SHOWCASE_MODES, toWorkspaceSlug(), EXPO_EASE, OnboardingClientView() (+8 more)

### Community 50 - "ProxiPilot Server README"
Cohesion: 0.17
Nodes (16): ProxiPilot Server & Infrastructure README, AiProviderContract (OpenAI/mock) and retrieval (FTS, pg_trgm, pgvector), BullMQ background worker (worker.ts), DiagnosticProcessor, Document processing & PDF (PDF.js, ExcelJS, OCR, Playwright), Environment variables contract, NestJS + Fastify API (port 4000), JobEventsService (Redis pub/sub SSE fan-out) (+8 more)

### Community 51 - "next"
Cohesion: 0.18
Nodes (12): AuthShowcaseMode, LOGIN_SHOWCASE_MODES, PasswordStrengthResult, AuthShowcasePanel(), AuthShowcasePanelProps, EXPO_EASE, AuthSplitShellProps, EXPO_EASE (+4 more)

### Community 52 - "logger.module.ts"
Cohesion: 0.18
Nodes (6): nestjs-pino, nestjs-pino@^5.3.2, REQUEST_ID_HEADER, REQUEST_ID_PATTERN, RequestContextInterceptor, AppLoggerModule

### Community 53 - "access-policy.guard.ts"
Cohesion: 0.19
Nodes (12): AUTH_POLICY_KEY, CSRF_HEADER, IS_PUBLIC_KEY, WORKSPACE_CAPABILITY_KEY, WORKSPACE_ID_HEADER, AuthPolicy, SAFE_METHODS, formatFixedDecimal() (+4 more)

### Community 54 - "users.service.ts"
Cohesion: 0.16
Nodes (10): users, decodeSegment(), IdTokenInvalidError, IdTokenVerifier, JwkSet, OidcIdentityProfile, profileFromClaims(), toRecord() (+2 more)

### Community 55 - "Pricing Section"
Cohesion: 0.33
Nodes (6): BillingCycle, PlanFeatureItem, PROXIPILOT_PRICING_PLANS, WorkspaceTierPlan, PricingSection(), renderPlanIcon()

### Community 56 - "DatabaseService"
Cohesion: 0.10
Nodes (5): DatabaseService, readMigrationJournal(), NeonRealtimeService, parseDbName(), realtimeWorkspaceMembers

### Community 58 - "WorkspaceShellContext.tsx"
Cohesion: 0.11
Nodes (28): CHAT_HISTORY_SEED, ChatThreadSummary, INITIAL_KNOWLEDGE_DOCS, INITIAL_SCHEDULES, KnowledgeCategorySlug, KnowledgeDocItem, ScheduleReminderItem, SIDEBAR_WORKFLOWS (+20 more)

### Community 60 - "InvitationsService"
Cohesion: 0.13
Nodes (4): MeController, InvitationsService, maskEmail(), statusOf()

### Community 61 - "Root Neon Config"
Cohesion: 0.38
Nodes (5): dependencies, @neon/config@^1.14.17, @neon/env@^2.1.20, @neon/config, @neon/env

### Community 62 - "Database Migrations"
Cohesion: 0.29
Nodes (5): pg, pg@^8.23.1, distMigrationsFolder, envPath, srcMigrationsFolder

### Community 63 - "Server TS Build Config"
Cohesion: 0.29
Nodes (6): ./tsconfig.json, compilerOptions, rootDir, exclude, extends, include

### Community 65 - "Nest CLI Config"
Cohesion: 0.29
Nodes (6): collection, compilerOptions, assets, deleteOutDir, $schema, sourceRoot

### Community 66 - "Oxlint Config"
Cohesion: 0.29
Nodes (6): env, node, rules, typescript/no-explicit-any, typescript/no-floating-promises, $schema

### Community 67 - "InviteClientView.tsx"
Cohesion: 0.27
Nodes (10): InvitePage(), metadata, INVITATION_ERROR_MESSAGES, InviteClientView(), readHashToken(), subscribeToHash(), acceptInvitation(), logout() (+2 more)

### Community 68 - "Client ESLint Config"
Cohesion: 0.33
Nodes (5): eslintConfig, eslint@^10, eslint-config-next@16.5.0, eslint, eslint-config-next

### Community 69 - "cn() Utility"
Cohesion: 0.33
Nodes (4): clsx@^2.1.1, tailwind-merge@^3.7.3, clsx, tailwind-merge

### Community 70 - "Client npm Scripts"
Cohesion: 0.33
Nodes (6): scripts, build, dev, gen:api-types, lint, start

### Community 73 - "pdf.service.ts"
Cohesion: 0.24
Nodes (3): PdfModule, getBundledFontFaceCss(), PdfService

### Community 75 - "Cognito setup: email + password and Google sign-in"
Cohesion: 0.22
Nodes (8): 1. Google Cloud OAuth client, 2. Deploy the user pool, 3. Configure `server/.env` (never committed), Account linking, Cognito setup: email + password and Google sign-in, Existing pools where email is an alias, Local testing without AWS, What the template configures

### Community 78 - "schema.ts"
Cohesion: 0.33
Nodes (5): components, $defs, operations, paths, webhooks

## Ambiguous Edges - Review These
- `Client Next.js app (create-next-app, app/page.tsx)` → `Web workspace (React, Vite, MUI, TanStack Query)`  [AMBIGUOUS]
  client/README.md · relation: conceptually_related_to

## Knowledge Gaps
- **27 isolated node(s):** `RFC-5054`, `RFC-5054`, `./tsconfig.json`, `Nest first-party packages list`, `npx @nestjs/observe link (OBSERVE_APP_KEY)` (+22 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 596 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **27 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `next` connect `next` to `client.ts`, `LoginClientView.tsx`, `How-It-Works Section`, `WorkspaceClientView.tsx`, `auth-flow.browser.mjs`, `FAQ & Sample Workspaces`, `Client Dev Dependencies`, `react`, `KnowledgeCategoryUploadView.tsx`, `Client Runtime Dependencies`, `QueryProvider.tsx`, `reviews-config.ts`, `[slug]/layout.tsx`, `Next.js API Proxy Route`, `[slug]/page.tsx`, `Home Page & Footer`, `OnboardingClientView.tsx`, `WorkspaceShellContext.tsx`, `InviteClientView.tsx`?**
  _High betweenness centrality (0.288) - this node is a cross-community bridge._
- **What connects `RFC-5054`, `RFC-5054`, `./tsconfig.json` to the rest of the system?**
  _27 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `document-processing.smoke.spec.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.11397849462365592 - nodes in this community are weakly interconnected._
- **Why does `@neon/realtime` connect `QueryProvider.tsx` to `DatabaseService`, `server/package.json`?**
  _High betweenness centrality (0.090) - this node is a cross-community bridge._
- **Should `App Module & Exception Filters` be split into smaller, more focused modules?**
  _Cohesion score 0.05673758865248227 - nodes in this community are weakly interconnected._
- **Why does `@nestjs/common` connect `@nestjs/common` to `document-processing.smoke.spec.ts`, `App Module & Exception Filters`, `Server Runtime Dependencies`, `Diagnostic Job Queue`, `Fastify Bootstrap & Swagger`, `AI Service & Zod`, `SessionService`, `WorkspaceAccess`, `workspaces.service.ts`, `invitations.service.ts`, `Global Cache & DB Modules`, `server/package.json`, `app-config.module.ts`, `health.controller.ts`, `logger.module.ts`, `access-policy.guard.ts`, `users.service.ts`, `DatabaseService`, `pdf.service.ts`?**
  _High betweenness centrality (0.083) - this node is a cross-community bridge._

### Low-confidence Hints
_AMBIGUOUS edges — the extractor was unsure. Verify before acting on these._

- **What is the exact relationship between `Client Next.js app (create-next-app, app/page.tsx)` and `Web workspace (React, Vite, MUI, TanStack Query)`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._