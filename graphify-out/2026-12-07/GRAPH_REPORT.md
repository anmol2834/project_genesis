# Graph Report - project_genesis  (2026-12-06)

## Corpus Check
- 243 files · ~102,454 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 116 file(s) not represented in the graph (top: (none) 95, .scss 12, .ico 3)
- WARNING: 116 of 359 files seen (32%) have no supported extractor and are missing from this graph entirely. It may look complete while representing only part of the codebase.

## Summary
- 1449 nodes · 2869 edges · 76 communities (69 shown, 7 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 118 edges (avg confidence: 0.84)
- Token cost: 334,388 input · 0 output

## Community Hubs (Navigation)
- Server Auth & Public Routes
- Server Config Modules
- App Module & Exception Filters
- Client Root Layout & API Lib
- Health, Throttling & Redis
- Server Runtime Dependencies
- Docker Compose Services
- Server Dev Tooling
- Login & Signup Pages
- Quotation Plan Architecture
- Diagnostic Job Queue
- Worker Processor & Database
- How-It-Works Section
- Workspace Seed Data
- Fastify Bootstrap & Swagger
- NestJS Production Guidance (.claude)
- NestJS HTTP Guidance (.agents)
- AI Service & Zod
- NestJS Auth Recipes (.agents)
- Swagger-Decorated Controllers
- FAQ & Sample Workspaces
- Client Dev Dependencies
- NestJS Module Guidance (.claude)
- Server npm Scripts
- Server TS Config
- Hero Data
- Use Cases Section
- Hero Header Components
- Client TS Config
- Drizzle Schema & Tenant Context
- shadcn Components Config
- Client Runtime Dependencies
- OpenTelemetry & Logging
- AI Confirmation & Actions UI
- NestJS Auth Recipes (.claude)
- Global Cache & DB Modules
- Outbox Relay
- Workspace Membership Guard
- AI Reasoning & Tool UI
- Reviews & Final CTA
- NestJS Production Guidance (.agents)
- NestJS Data Guidance (.claude)
- Data Guidance & API Map
- Next.js API Proxy Route
- Workspace Route & Artifacts
- Chain-of-Thought & Plan UI
- Quote & Email Domain Cards
- NestJS Testing Guidance (.claude)
- Home Page & Footer
- NestJS Authorization (.claude)
- ProxiPilot Server README
- RLS Tenancy & Capabilities
- Request ID & Fastify
- NestJS Pitfalls & Docs Map
- NestJS HTTP Guidance (.claude)
- Pricing Section
- Neon Realtime Service
- Card UI Component
- Workspace Sidebar
- Workspace Inspector
- NestJS Testing Guidance (.agents)
- Root Neon Config
- Database Migrations
- Server TS Build Config
- Vitest Configs
- Nest CLI Config
- Oxlint Config
- Outbox, Imports & RFQ Intake
- Client ESLint Config
- cn() Utility
- Client npm Scripts
- Client Next.js Docs
- React DOM
- Fastify Compress
- Fastify Cookie
- Fastify Helmet

## God Nodes (most connected - your core abstractions)
1. `@nestjs/common` - 57 edges
2. `react` - 46 edges
3. `lucide-react` - 32 edges
4. `DatabaseService` - 30 edges
5. `@nestjs/config` - 29 edges
6. `WorkspaceClientView()` - 28 edges
7. `AI Quotation & Sales Operations Platform Implementation Plan` - 28 edges
8. `next` - 25 edges
9. `motion` - 22 edges
10. `StorageService` - 22 edges

## Surprising Connections (you probably didn't know these)
- `Modular Monolith (one API + one worker)` --semantically_similar_to--> `Modular monolith before microservices`  [INFERRED] [semantically similar]
  AI_Quotation_Implementation_Plan.md → server/.agents/skills/nestjs-feature/references/structure.md
- `BullMQ jobs with PostgreSQL transactional outbox` --semantically_similar_to--> `BullMQ job attempts, idempotent jobIds, removeOnComplete`  [INFERRED] [semantically similar]
  AI_Quotation_Implementation_Plan.md → server/.agents/skills/nestjs-production/SKILL.md
- `Tenant enforcement via transaction-scoped PostgreSQL RLS` --semantically_similar_to--> `Scope queries by owner/tenant in WHERE`  [INFERRED] [semantically similar]
  AI_Quotation_Implementation_Plan.md → server/.agents/skills/nestjs-data/SKILL.md
- `Client Next.js app (create-next-app, app/page.tsx)` --conceptually_related_to--> `Web workspace (React, Vite, MUI, TanStack Query)`  [AMBIGUOUS]
  client/README.md → AI_Quotation_Implementation_Plan.md
- `Exact decimal money (decimal.js, PostgreSQL NUMERIC)` --semantically_similar_to--> `PostgreSQL numeric/bigint returned as strings; money as numeric`  [INFERRED] [semantically similar]
  AI_Quotation_Implementation_Plan.md → server/.agents/skills/nestjs-data/SKILL.md

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Credential providers registered with AuthenticationRegistry** — server__agents_skills_nestjs_auth_references_authentication_sessionauth, server__agents_skills_nestjs_auth_references_authentication_jwtauth, server__agents_skills_nestjs_auth_references_authentication_apikeyauth [EXTRACTED 1.00]
- **Quote pricing to approval and issue flow** — ai_quotation_implementation_plan_price_resolver, ai_quotation_implementation_plan_calculation_contract, ai_quotation_implementation_plan_golden_fixture, ai_quotation_implementation_plan_approval_state_machine, ai_quotation_implementation_plan_pdf_renderer [INFERRED 0.85]
- **ProxiPilot production deployment components** — infra_ecs_readme_api_service, infra_ecs_readme_worker_service, infra_ecs_readme_database_roles, infra_ecs_readme_redis_queue, infra_ecs_readme_private_s3, infra_ecs_readme_cognito_oidc [EXTRACTED 1.00]
- **Credential providers registered with AuthenticationRegistry** — server__claude_skills_nestjs_auth_references_authentication_sessioncookieprovider, server__claude_skills_nestjs_auth_references_authentication_jwtbearerprovider, server__claude_skills_nestjs_auth_references_authentication_apikeyprovider, server__claude_skills_nestjs_auth_references_authentication_authenticationprovider, server__claude_skills_nestjs_auth_references_authentication_authenticationregistry [EXTRACTED 1.00]
- **Global guard chain ordering (authentication, authorization, throttler)** — server__claude_skills_nestjs_auth_skill_global_auth_guard, server__claude_skills_nestjs_auth_skill_global_guard_order, server__claude_skills_nestjs_auth_skill_deny_by_default, server__claude_skills_nestjs_production_skill_throttler_per_user, server__claude_skills_nestjs_production_references_production_ratelimitmodule [INFERRED 0.85]
- **ProxiPilot durable job pipeline (outbox, BullMQ worker, SSE fan-out)** — server_readme_outbox_relay, server_readme_bullmq_worker, server_readme_diagnosticprocessor, server_readme_jobeventsservice [EXTRACTED 1.00]

## Communities (76 total, 7 thin omitted)

### Community 0 - "Server Auth & Public Routes"
Cohesion: 0.05
Nodes (17): IS_PUBLIC_KEY, Public(), ApiErrorEnvelope, CursorPage, fastify, FastifyRequest, formatFixedDecimal(), toDecimal() (+9 more)

### Community 1 - "Server Config Modules"
Cohesion: 0.05
Nodes (29): clientRoot, nextConfig, @nestjs/config, aiConfig, appConfig, AppConfigModule, authConfig, databaseConfig (+21 more)

### Community 2 - "App Module & Exception Filters"
Cohesion: 0.05
Nodes (20): @nestjs/common, HttpExceptionFilter, RequestContextInterceptor, AiModule, MailModule, RetrievalModule, ApprovalsModule, AuditModule (+12 more)

### Community 3 - "Client Root Layout & API Lib"
Cohesion: 0.06
Nodes (44): inter, jetbrainsMono, metadata, plusJakarta, RootLayout(), STRUCTURED_DATA, viewport, metadata (+36 more)

### Community 4 - "Health, Throttling & Redis"
Cohesion: 0.05
Nodes (11): @nestjs/core, @nestjs/terminus, @nestjs/throttler, @nestjs/terminus@^12.2.0, @nestjs/throttler@^6.8.0, buildRedisOptions(), CacheService, HealthController (+3 more)

### Community 5 - "Server Runtime Dependencies"
Cohesion: 0.04
Nodes (57): @aws-sdk/client-s3, @aws-sdk/client-textract, @aws-sdk/s3-request-presigner, csv-parse, decimal.js, exceljs, @fastify/cors, @fastify/multipart (+49 more)

### Community 6 - "Docker Compose Services"
Cohesion: 0.05
Nodes (47): MC_HOST_local, MINIO_ROOT_PASSWORD, MINIO_ROOT_USER, POSTGRES_DB, POSTGRES_PASSWORD, POSTGRES_USER, interval, retries (+39 more)

### Community 7 - "Server Dev Tooling"
Cohesion: 0.07
Nodes (42): drizzle-kit, @nestjs/cli, @nestjs/mau, @nestjs/schematics, @nestjs/testing, oxlint, oxlint-tsgolint, pino-pretty (+34 more)

### Community 8 - "Login & Signup Pages"
Cohesion: 0.11
Nodes (24): LoginPage(), metadata, metadata, SignupPage(), AuthShowcaseMode, evaluatePasswordStrength(), LOGIN_SHOWCASE_MODES, PasswordStrengthResult (+16 more)

### Community 9 - "Quotation Plan Architecture"
Cohesion: 0.09
Nodes (30): AI tool contract (read tools, draft tools, commercial actions), Approval, preview and issue state machine, AWS pilot hosting (ECS, RDS, managed Redis, S3, Cognito), Build sequence stages 0-10 with acceptance gates, BUILD_STATUS.md delivery tracker, Calculation contract (discount, tax, rounding policy), Narmada Engineering distributor demo walkthrough, AI Quotation & Sales Operations Platform Implementation Plan (+22 more)

### Community 10 - "Diagnostic Job Queue"
Cohesion: 0.12
Nodes (17): bullmq, @nestjs/bullmq, rxjs, DiagnosticJobsService, DiagnosticJobSummary, EnqueueDiagnosticJobInput, EnqueueDiagnosticJobBody, enqueueDiagnosticJobSchema (+9 more)

### Community 11 - "Worker Processor & Database"
Cohesion: 0.10
Nodes (6): DatabaseService, AppDatabase, RetrievalService, injectTraceCarrier(), withExtractedTraceContext(), DiagnosticProcessor

### Community 12 - "How-It-Works Section"
Cohesion: 0.13
Nodes (23): ChatReplyBullet, ChatReplyMetric, HOW_IT_WORKS_SCENARIO_ORDER, HOW_IT_WORKS_SCENARIOS, HowItWorksScenario, HowItWorksScenarioId, PdfDownloadAttachment, VectorSearchChunk (+15 more)

### Community 13 - "Workspace Seed Data"
Cohesion: 0.11
Nodes (24): APPROVAL_RULES, CHAT_HISTORY_SEED, CITATION_MODES, INITIAL_INTEGRATIONS, INITIAL_KNOWLEDGE_DOCS, INITIAL_MEMBERS, INITIAL_QUOTE_LINES, INITIAL_QUOTE_PROJECTS (+16 more)

### Community 14 - "Fastify Bootstrap & Swagger"
Cohesion: 0.16
Nodes (17): nestjs-pino, @nestjs/platform-fastify, @nestjs/swagger, envPath, nestjs-pino@^5.3.2, @nestjs/swagger@^12.1.3, AppModule, buildOpenApiDocument() (+9 more)

### Community 15 - "NestJS Production Guidance (.claude)"
Cohesion: 0.12
Nodes (23): NodeAdapter for throughput, Production recipes, createObserveModule (ObserveModule, ObserveInstrument), DatabaseHealthIndicator, EventsService beforeApplicationShutdown, HealthController (/health, /ready), nestjs-production skill, Graceful shutdown (enableShutdownHooks) (+15 more)

### Community 16 - "NestJS HTTP Guidance (.agents)"
Cohesion: 0.10
Nodes (20): API on NestJS with Fastify, Zod, OpenAPI, HTTP details reference, EventsController (SSE), HttpErrorFilter, RequestIdInterceptor, StreamRevocations, Modules, providers and scopes reference, Injection tokens for non-class providers (+12 more)

### Community 17 - "AI Service & Zod"
Cohesion: 0.13
Nodes (9): zod, zod@^4.6.7, AiService, buildDeterministicFixtureEmbedding(), AiProviderContract, EmbeddingResponse, StructuredPromptRequest, StructuredPromptResponse (+1 more)

### Community 18 - "NestJS Auth Recipes (.agents)"
Cohesion: 0.14
Nodes (19): ApiKeyAuth (ApiKeyProvider), ApiKeysController, AuthController (sign-in / sign-out), AuthenticationContext (AsyncLocalStorage user context), AuthenticationStorage production stores, CredentialsService, @nestjs/authentication recipes, JwtAuth (JwtBearerProvider / custom AuthenticationProvider) (+11 more)

### Community 20 - "FAQ & Sample Workspaces"
Cohesion: 0.13
Nodes (16): FaqEvidenceVisual(), FaqEvidenceVisualProps, FaqSection(), BriefParagraph, FAQ_QUESTIONS, FaqQuestionId, FaqQuestionItem, FIXED_WORKSPACE_QUESTION (+8 more)

### Community 21 - "Client Dev Dependencies"
Cohesion: 0.13
Nodes (20): devDependencies, openapi-typescript@^7.13.0, sass@^1.108.2, tailwindcss@^4.3.5, @tailwindcss/turbopack@^4.3.5, @types/node@^20, @types/react@^19, @types/react-dom@^19 (+12 more)

### Community 22 - "NestJS Module Guidance (.claude)"
Cohesion: 0.14
Nodes (14): AuthenticationContext (AsyncLocalStorage), Modules, providers and scopes reference, Circular module dependencies, Dynamic modules forRoot/forFeature/forRootAsync, Injection tokens for interfaces (@Inject(TOKEN)), Structure conventions reference, 49 Nest structure conventions, Validation in Nest 12 reference (+6 more)

### Community 23 - "Server npm Scripts"
Cohesion: 0.10
Nodes (21): scripts, build, db:generate, db:migrate, deploy, format, lint, openapi:generate (+13 more)

### Community 24 - "Server TS Config"
Cohesion: 0.10
Nodes (20): compilerOptions, allowSyntheticDefaultImports, declaration, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, incremental, isolatedModules (+12 more)

### Community 25 - "Hero Data"
Cohesion: 0.12
Nodes (13): FormattedBullet, HERO_MEDIA, HERO_NAV_ITEMS, HERO_TRUST_ITEMS, NavItem, PILOT_SCENARIOS, PilotQuoteLine, PilotReasoningStep (+5 more)

### Community 26 - "Use Cases Section"
Cohesion: 0.13
Nodes (17): UseCasesSectionProps, WEEKDAYS, AARNA_ONBOARDING_ITEMS, AARNA_REVIEW_SLOTS, ASSIGNED_WORK_ITEMS, AssignedWorkItem, INITIAL_FILE_IDS, KnowledgeFile (+9 more)

### Community 27 - "Hero Header Components"
Cohesion: 0.27
Nodes (13): emptySubscribe(), HeroHeader(), useIsClient(), HeroPromoBar(), HeroSection(), HeroVisualShowcase(), Button(), buttonVariants (+5 more)

### Community 28 - "Client TS Config"
Cohesion: 0.11
Nodes (18): compilerOptions, allowJs, esModuleInterop, incremental, isolatedModules, jsx, lib, module (+10 more)

### Community 29 - "Drizzle Schema & Tenant Context"
Cohesion: 0.25
Nodes (12): drizzle-orm, withWorkspaceContext(), jobs, memberships, outboxEvents, realtimeJobFeed, storageArtifacts, workspaceRecords (+4 more)

### Community 30 - "shadcn Components Config"
Cohesion: 0.11
Nodes (17): aliases, components, hooks, lib, ui, utils, iconLibrary, rsc (+9 more)

### Community 31 - "Client Runtime Dependencies"
Cohesion: 0.11
Nodes (18): dependencies, class-variance-authority@^0.7.1, cn@^0.5.2, lenis@^1.3.30, lucide-react@^1.87.0, motion@^14.14.0, @neon/realtime@^0.2.2, @neon/realtime-react@^0.2.0 (+10 more)

### Community 32 - "OpenTelemetry & Logging"
Cohesion: 0.12
Nodes (14): @opentelemetry/api, @opentelemetry/auto-instrumentations-node, @opentelemetry/exporter-trace-otlp-http, @opentelemetry/sdk-node, pino, @opentelemetry/api@^1.10.0, @opentelemetry/auto-instrumentations-node@^0.84.1, @opentelemetry/exporter-trace-otlp-http@^0.302.0 (+6 more)

### Community 33 - "AI Confirmation & Actions UI"
Cohesion: 0.14
Nodes (13): CheckpointBanner(), CheckpointProps, Confirmation(), ConfirmationProps, MessageActions(), MessageActionsProps, InlineCitationChip(), Sources() (+5 more)

### Community 34 - "NestJS Auth Recipes (.claude)"
Cohesion: 0.25
Nodes (12): @nestjs/authentication recipes, ApiKeyProvider (ApiKeyAuth), Custom AuthenticationProvider for fixed secrets, AuthenticationRegistry provider ordering, CredentialsService (register/verify), JwtBearerProvider (JwtAuth), SessionCookieProvider (SessionAuth), SignInService (session sign-in/sign-out) (+4 more)

### Community 35 - "Global Cache & DB Modules"
Cohesion: 0.14
Nodes (5): CacheModule, DatabaseModule, AppLoggerModule, QueueModule, StorageModule

### Community 36 - "Outbox Relay"
Cohesion: 0.15
Nodes (3): withSystemWorkerContext(), OutboxRelayService, WorkerModule

### Community 37 - "Workspace Membership Guard"
Cohesion: 0.19
Nodes (3): WorkspaceMembershipGuard, MembershipAccessService, WorkspacesModule

### Community 38 - "AI Reasoning & Tool UI"
Cohesion: 0.29
Nodes (10): Reasoning(), ReasoningProps, ShimmerText(), ShimmerTextProps, ToolCallCard(), ToolCallCardProps, Badge(), badgeVariants (+2 more)

### Community 39 - "Reviews & Final CTA"
Cohesion: 0.26
Nodes (8): CustomerReviewsSection(), CustomerReviewsSectionProps, FinalCtaSection(), PostHeroWorkspace(), CLIENT_STORIES, ClientStoryItem, SampleWorkspacesSection(), UseCasesSection()

### Community 40 - "NestJS Production Guidance (.agents)"
Cohesion: 0.22
Nodes (11): DatabaseHealthIndicator, Production recipes, EventsService (BeforeApplicationShutdown), HealthController, HealthModule, ObserveModule / ObserveInstrument setup, RateLimitModule, ConfigModule env validation at startup (+3 more)

### Community 41 - "NestJS Data Guidance (.claude)"
Cohesion: 0.28
Nodes (10): Data recipes (Drizzle/TypeORM), Drizzle schema (users, notes tables), isUniqueViolation(), Migrations at startup vs release step, NotesRepository (Drizzle), nestjs-data skill, Cursor pagination (not OFFSET), @nestjs/drizzle integration (+2 more)

### Community 42 - "Data Guidance & API Map"
Cohesion: 0.23
Nodes (10): Screen and /api/v1 workspace API map, PostgreSQL with Drizzle ORM and reviewed SQL migrations, Data recipes (Drizzle and TypeORM), Drizzle migrations at startup or release step, Drizzle users/notes schema and relations, isUniqueViolation, NotesRepository (Drizzle), TypeORM User/Note entities and service (+2 more)

### Community 43 - "Next.js API Proxy Route"
Cohesion: 0.29
Nodes (11): DELETE(), forwardProxy(), GET(), HEAD(), HOP_BY_HOP_REQUEST_HEADERS, HOP_BY_HOP_RESPONSE_HEADERS, OPTIONS(), PATCH() (+3 more)

### Community 44 - "Workspace Route & Artifacts"
Cohesion: 0.23
Nodes (10): metadata, WorkspaceLoadingFallback(), WorkspaceRoutePage(), CodeBlock(), ContextMeterPill(), FileTree(), buildAssistantReply(), slugToCompanyName() (+2 more)

### Community 45 - "Chain-of-Thought & Plan UI"
Cohesion: 0.17
Nodes (10): FileTreeNode, ChainOfThought(), ChainOfThoughtProps, TraceStepItem, Plan(), PlanProps, PlanTaskItem, SourceCitationRef (+2 more)

### Community 46 - "Quote & Email Domain Cards"
Cohesion: 0.21
Nodes (9): formatInr(), FormattedEmailDraft, ProductLookupMatch, QuoteLineItem, FormattedEmailCard(), ProductLookupCards(), ScheduleReminderCard(), WorkspaceQuoteCard() (+1 more)

### Community 47 - "NestJS Testing Guidance (.claude)"
Cohesion: 0.21
Nodes (8): RateLimitModule, Testing recipes, Notes e2e spec (Supertest), SSE stream test, nestjs-testing skill, configureApp(app) shared setup, Test.createTestingModule, Vitest in ESM projects

### Community 48 - "Home Page & Footer"
Cohesion: 0.24
Nodes (8): HomePage(), FooterLinkItem, FooterNavList(), LEGAL_COMPLIANCE_LINKS, PRODUCT_LINKS, RESOURCE_COMPANY_LINKS, SiteFooter(), SOLUTION_SEO_LINKS

### Community 49 - "NestJS Authorization (.claude)"
Cohesion: 0.29
Nodes (9): AuthenticationEvents audit stream, @nestjs/authorization recipes, AuthorizationService authorize()/can(), DenialLog (AuthorizationEvents subscriber), NotePolicy (@Policy with before()), NotesService record checks, Policy before() bypass hook, @Can(Policy, ability) decorator (+1 more)

### Community 50 - "ProxiPilot Server README"
Cohesion: 0.25
Nodes (10): ProxiPilot Server & Infrastructure README, AiProviderContract (OpenAI/mock) and retrieval (FTS, pg_trgm, pgvector), BullMQ background worker (worker.ts), DiagnosticProcessor, Document processing & PDF (PDF.js, ExcelJS, OCR, Playwright), Neon Realtime live queries, Next.js client (port 3000, /api/v1 proxy), Transactional outbox + OutboxRelayService (+2 more)

### Community 51 - "RLS Tenancy & Capabilities"
Cohesion: 0.20
Nodes (7): Explicit capabilities (prices.override, costs.read, quote.approve, quote.issue), Data design tables (identity, customers, catalogue, RFQs, quotes, operations), Idempotency keys bound to actor/workspace/payload hash, Separate MIGRATION_DATABASE_URL and proxipilot_app NOBYPASSRLS role, @nestjs/authentication package, @nestjs/authorization package, NestJS docs map (topic to chapter)

### Community 52 - "Request ID & Fastify"
Cohesion: 0.40
Nodes (4): fastify, fastify@^5.12.8, REQUEST_ID_HEADER, REQUEST_ID_PATTERN

### Community 53 - "NestJS Pitfalls & Docs Map"
Cohesion: 0.27
Nodes (7): nestjs-auth skill, 401 vs 403 semantics, NestJS docs map, nestjs skill, Mistakes that pass tests, nest new non-interactive scaffold, NestJS llms.txt docs index

### Community 54 - "NestJS HTTP Guidance (.claude)"
Cohesion: 0.24
Nodes (9): HTTP details reference, Bootstrap HTTP options (rawBody, prefix, versioning, trust proxy), EventsController SSE stream, HttpErrorFilter (global @Catch filter), RequestIdInterceptor, StreamRevocations (takeUntil revocation), Global exception filter for error body, Server-Sent Events (@Sse) (+1 more)

### Community 55 - "Pricing Section"
Cohesion: 0.33
Nodes (6): BillingCycle, PlanFeatureItem, PROXIPILOT_PRICING_PLANS, WorkspaceTierPlan, PricingSection(), renderPlanIcon()

### Community 58 - "Workspace Sidebar"
Cohesion: 0.36
Nodes (7): ChatThreadSummary, SIDEBAR_WORKFLOWS, WorkspaceToolItem, CenterViewMode, renderToolIcon(), WorkspaceSidebar(), WorkspaceSidebarProps

### Community 59 - "Workspace Inspector"
Cohesion: 0.39
Nodes (7): ScheduleReminderItem, emptySubscribe(), getInitials(), useIsMounted(), WorkspaceInspector(), WorkspaceInspectorProps, next-themes

### Community 60 - "NestJS Testing Guidance (.agents)"
Cohesion: 0.32
Nodes (6): configureApp shared setup, Testing recipes, Notes (e2e) Vitest + Supertest suite, NotesService unit test with container, nestjs-testing skill, Test levels (policy, service, service+policies, e2e)

### Community 61 - "Root Neon Config"
Cohesion: 0.38
Nodes (5): dependencies, @neon/config@^1.14.17, @neon/env@^2.1.20, @neon/config, @neon/env

### Community 62 - "Database Migrations"
Cohesion: 0.29
Nodes (5): pg, pg@^8.23.1, distMigrationsFolder, envPath, srcMigrationsFolder

### Community 63 - "Server TS Build Config"
Cohesion: 0.29
Nodes (6): ./tsconfig.json, compilerOptions, rootDir, exclude, extends, include

### Community 64 - "Vitest Configs"
Cohesion: 0.38
Nodes (4): unplugin-swc, vitest, unplugin-swc@^2.0.0, vitest@^4.1.2

### Community 65 - "Nest CLI Config"
Cohesion: 0.29
Nodes (6): collection, compilerOptions, assets, deleteOutDir, $schema, sourceRoot

### Community 66 - "Oxlint Config"
Cohesion: 0.29
Nodes (6): env, node, rules, typescript/no-explicit-any, typescript/no-floating-promises, $schema

### Community 67 - "Outbox, Imports & RFQ Intake"
Cohesion: 0.33
Nodes (4): BullMQ jobs with PostgreSQL transactional outbox, Company imports with staged preview and separate commit step, RFQ intake and field-level provenance, ElastiCache Valkey/Redis queue (TLS, QUEUE_PREFIX)

### Community 68 - "Client ESLint Config"
Cohesion: 0.33
Nodes (5): eslintConfig, eslint@^10, eslint-config-next@16.5.0, eslint, eslint-config-next

### Community 69 - "cn() Utility"
Cohesion: 0.33
Nodes (4): clsx@^2.1.1, tailwind-merge@^3.7.3, clsx, tailwind-merge

### Community 70 - "Client npm Scripts"
Cohesion: 0.33
Nodes (6): scripts, build, dev, gen:api-types, lint, start

### Community 71 - "Client Next.js Docs"
Cohesion: 0.50
Nodes (4): Next.js experimental.agentUpgrade reminders, Next.js agent rules (breaking-changes version; read node_modules/next/dist/docs), Geist font via next/font, Client Next.js app (create-next-app, app/page.tsx)

## Ambiguous Edges - Review These
- `Web workspace (React, Vite, MUI, TanStack Query)` → `Client Next.js app (create-next-app, app/page.tsx)`  [AMBIGUOUS]
  client/README.md · relation: conceptually_related_to

## Knowledge Gaps
- **39 isolated node(s):** `./tsconfig.json`, `BUILD_STATUS.md delivery tracker`, `Company imports with staged preview and separate commit step`, `Privacy test for public DTO / PDF`, `Test strategy and release evidence` (+34 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 448 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **7 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `next` connect `Login & Signup Pages` to `Server Config Modules`, `Client Root Layout & API Lib`, `Reviews & Final CTA`, `Next.js API Proxy Route`, `Workspace Route & Artifacts`, `How-It-Works Section`, `Workspace Seed Data`, `Home Page & Footer`, `FAQ & Sample Workspaces`, `Client Dev Dependencies`, `Hero Data`, `Workspace Sidebar`, `Hero Header Components`, `Client Runtime Dependencies`?**
  _High betweenness centrality (0.235) - this node is a cross-community bridge._
- **What connects `./tsconfig.json`, `BUILD_STATUS.md delivery tracker`, `Company imports with staged preview and separate commit step` to the rest of the system?**
  _39 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Server Auth & Public Routes` be split into smaller, more focused modules?**
  _Cohesion score 0.051577152600170505 - nodes in this community are weakly interconnected._
- **Why does `@nestjs/common` connect `App Module & Exception Filters` to `Server Auth & Public Routes`, `Server Config Modules`, `Global Cache & DB Modules`, `Health, Throttling & Redis`, `Server Runtime Dependencies`, `Workspace Membership Guard`, `Server Dev Tooling`, `Diagnostic Job Queue`, `Fastify Bootstrap & Swagger`, `AI Service & Zod`, `Request ID & Fastify`, `Drizzle Schema & Tenant Context`?**
  _High betweenness centrality (0.047) - this node is a cross-community bridge._
- **Should `Server Config Modules` be split into smaller, more focused modules?**
  _Cohesion score 0.05384615384615385 - nodes in this community are weakly interconnected._
- **Why does `react` connect `AI Reasoning & Tool UI` to `Client Root Layout & API Lib`, `Login & Signup Pages`, `How-It-Works Section`, `Workspace Seed Data`, `FAQ & Sample Workspaces`, `Client Dev Dependencies`, `Hero Data`, `Use Cases Section`, `Hero Header Components`, `Client Runtime Dependencies`, `AI Confirmation & Actions UI`, `Reviews & Final CTA`, `Workspace Route & Artifacts`, `Chain-of-Thought & Plan UI`, `Quote & Email Domain Cards`, `Pricing Section`, `Card UI Component`, `Workspace Sidebar`, `Workspace Inspector`?**
  _High betweenness centrality (0.047) - this node is a cross-community bridge._

### Low-confidence Hints
_AMBIGUOUS edges — the extractor was unsure. Verify before acting on these._

- **What is the exact relationship between `Web workspace (React, Vite, MUI, TanStack Query)` and `Client Next.js app (create-next-app, app/page.tsx)`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._