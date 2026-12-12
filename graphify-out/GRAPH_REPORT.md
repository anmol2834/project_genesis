# Graph Report - project_genesis  (2026-12-12)

## Corpus Check
- 263 files · ~279,362 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 3315 nodes · 9169 edges · 141 communities (119 shown, 22 thin omitted)
- Extraction: 95% EXTRACTED · 5% INFERRED · 0% AMBIGUOUS · INFERRED: 444 edges (avg confidence: 0.86)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- Knowledge API Contract & Ingestion UI
- Postgres RLS & Tenant Context
- Multilingual Column Mapping Engine
- Knowledge Storage & Database Core
- Integrations & Schedule Pages
- AI Chat Elements & Artifacts UI
- Auth Security & Rate Throttling
- Spreadsheet & Document Parsers
- AWS S3, Textract & Fastify Plugins
- Cognito Password Auth & Session Flow
- Access Policy Guard & RBAC
- NestJS Request Context & App Wiring
- Knowledge Answer Check & Provenance UI
- Catalog Field Schema & Text Embeddings
- Hybrid Retrieval & Exact Lookup Core
- Knowledge Upload & Import Review Pages
- Fastify HTTP, Swagger & Throttler Layer
- NestJS Testing & Database Harness
- Conversations, Attachments & API Errors
- BullMQ Background Workers & Queues
- Manual Knowledge Entry & Visibility
- Workspace Diagnostics & Health UI
- Workspace Audit Log & Team Management
- Knowledge Controller & Projection Auth
- Platform Architecture & Pilot Specs
- Page Cluster
- Page Cluster
- Docker Compose Cluster
- Page Cluster
- Channel Adapter Cluster
- Transliterate Cluster
- Package Cluster
- Auth Policy.Decorator Cluster
- Ai.Service Cluster
- Package Cluster
- Conversations.Controller Cluster
- Module 36 Cluster
- Package Cluster
- Auth Data Cluster
- Channel Adapter Cluster
- Module 40 Cluster
- Eslint.Config Cluster
- Utils Cluster
- Hero Data Cluster
- How It Works Data Cluster
- Package Cluster
- Module 46 Cluster
- Package Cluster
- Page Cluster
- Page Cluster
- Page Cluster
- Claim Verifier.Service Cluster
- Layout Cluster
- Faqsection Cluster
- Module 54 Cluster
- Tsconfig Cluster
- Usecasessection Cluster
- Package Cluster
- Tsconfig Cluster
- Package Cluster
- Module 60 Cluster
- Channel Adapter Cluster
- Components Cluster
- Measure Registry Cluster
- Rfq.Controller Cluster
- Heroheader Cluster
- Categories Cluster
- Module 67 Cluster
- Knowledge Api Contract Cluster
- Conversation.Contracts Cluster
- Module 70 Cluster
- Route Cluster
- Readme Cluster
- Knowledge Api Contract Cluster
- Request Parser.Service Cluster
- Invitations.Controller Cluster
- Readme Cluster
- Authz Env Cluster
- Oidc Test Issuer.D Cluster
- Businesstypepicker Cluster
- Pricing Config Cluster
- Receiving Tray Cluster
- Readme Cluster
- Module 83 Cluster
- Neon Realtime.Service Cluster
- Rfq Intake Cluster
- Actuator 24V Cluster
- Knowledge Api Contract Cluster
- Quote Pdf Cluster
- Neon Cluster
- Tsconfig.Build Cluster
- Nest Cli Cluster
- .Oxlintrc Cluster
- Readme Cluster
- Knowledge Api Contract Cluster
- Schema Cluster
- Package Cluster
- Actuator 48V Cluster
- Proxipilot Logo Cluster
- Android Chrome 512X512 Cluster
- Apple Touch Icon Cluster
- Android Chrome 192X192 Cluster
- Favicon 32X32 Cluster
- Product Sku Cluster
- Thumb Inbox Digest Cluster
- Thumb Quote Doc Cluster
- Window Cluster
- Agents Cluster
- Knowledge Api Contract Cluster
- Next.Config Cluster
- Android Chrome 192X192 Cluster
- Favicon 32X32 Cluster
- Android Chrome 512X512 Cluster
- Apple Touch Icon Cluster
- Client Rohan Deshmukh Cluster
- Client Vikram Singhania Cluster
- Thumb Sku Item Cluster
- Next Cluster
- Favicon 16X16 Cluster
- Favicon 16X16 Cluster
- File Cluster
- Client Ananya Kulkarni Cluster
- Client Arjun Mehta Cluster
- Client Meera Subramanian Cluster
- Client Priya Nair Cluster
- Avatar Sales Rep Cluster
- Sales Lead Cluster
- Vercel Cluster
- Globe Cluster

## God Nodes (most connected - your core abstractions)
1. `@nestjs/common` - 94 edges
2. `WorkspaceAccess` - 92 edges
3. `react` - 91 edges
4. `DatabaseService` - 75 edges
5. `RequireWorkspace()` - 72 edges
6. `apiError()` - 72 edges
7. `CurrentWorkspace` - 71 edges
8. `AuthContext` - 70 edges
9. `lucide-react` - 58 edges
10. `CurrentUser` - 57 edges

## Surprising Connections (you probably didn't know these)
- `3. Screen-by-Screen Endpoints` --references--> `EvidenceReference`  [INFERRED]
  client/docs/knowledge-api-contract.md → client/lib/knowledge/contracts.ts
- `1. Security, Tenancy & Auth Boundaries` --references--> `requestJson()`  [INFERRED]
  client/docs/knowledge-api-contract.md → client/lib/api/client.ts
- `Production Deployment Blueprint (ECS Fargate, RDS, Redis, S3, Cognito)` --implements--> `AWS pilot hosting (ECS, RDS, managed Redis, S3, Cognito)`  [INFERRED]
  infra/ecs/README.md → AI_Quotation_Implementation_Plan.md
- `Client Next.js app (create-next-app, app/page.tsx)` --conceptually_related_to--> `Web workspace (React, Vite, MUI, TanStack Query)`  [AMBIGUOUS]
  client/README.md → AI_Quotation_Implementation_Plan.md
- `@neon/realtime@^0.2.2` --declares--> `@neon/realtime`  [EXTRACTED]
  server/package.json → client/package.json

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **ProxiPilot production deployment components** — infra_ecs_readme_api_service, infra_ecs_readme_worker_service, infra_ecs_readme_database_roles, infra_ecs_readme_redis_queue, infra_ecs_readme_private_s3, infra_ecs_readme_cognito_oidc [EXTRACTED 1.00]
- **Quote pricing to approval and issue flow** — ai_quotation_implementation_plan_price_resolver, ai_quotation_implementation_plan_calculation_contract, ai_quotation_implementation_plan_golden_fixture, ai_quotation_implementation_plan_approval_state_machine, ai_quotation_implementation_plan_pdf_renderer [INFERRED 0.85]

## Communities (141 total, 22 thin omitted)

### Community 0 - "Knowledge API Contract & Ingestion UI"
Cohesion: 0.04
Nodes (71): KnowledgeIngestionProgressProps, QueuedFile, KnowledgeCategorySlug, 2. Commercial Zero vs. Blank (`null`) vs. Tax State Rules, 3. Screen-by-Screen Endpoints, buildColumns(), buildIssues(), colLetter() (+63 more)

### Community 1 - "Postgres RLS & Tenant Context"
Cohesion: 0.05
Nodes (51): AppDatabase, applyDbContext(), CONTEXT_SETTINGS, pgErrorOf(), RequestDbContext, withDbContext(), withWorkspaceContext(), auditEvents (+43 more)

### Community 2 - "Multilingual Column Mapping Engine"
Cohesion: 0.05
Nodes (82): ACCEPT_SCORE, autoMapColumns(), AutoMapResult, columnText(), dot(), fieldTexts(), LOCKED_ORIGINS, MIN_MARGIN (+74 more)

### Community 3 - "Knowledge Storage & Database Core"
Cohesion: 0.05
Nodes (29): decimal.js, drizzle-orm, SchemaStatus, withSystemWorkerContext(), RetrievalHit, KnowledgeCoreModule, SERVICES, one() (+21 more)

### Community 4 - "Integrations & Schedule Pages"
Cohesion: 0.05
Nodes (69): instant, metadata, WorkspaceIntegrationsPage(), instant, metadata, WorkspaceSchedulePage(), BusinessTypePicker(), Dialog() (+61 more)

### Community 5 - "AI Chat Elements & Artifacts UI"
Cohesion: 0.05
Nodes (63): CodeBlock(), ContextMeterPill(), FileTree(), FileTreeNode, ChainOfThought(), ChainOfThoughtProps, TraceStepItem, CheckpointBanner() (+55 more)

### Community 6 - "Auth Security & Rate Throttling"
Cohesion: 0.05
Nodes (40): BLOCKED_PREFIXES, authThrottle(), invitationThrottle(), limit(), authConfig, AuthConfig, num(), LoginErrorCode (+32 more)

### Community 7 - "Spreadsheet & Document Parsers"
Cohesion: 0.07
Nodes (69): exceljs, PassageUnit, Block, blocksToPassages(), decodeTextOrThrow(), decodeXml(), docxBlocks(), ensurePdfWorker() (+61 more)

### Community 8 - "AWS S3, Textract & Fastify Plugins"
Cohesion: 0.04
Nodes (76): @aws-sdk/client-s3, @aws-sdk/client-textract, @aws-sdk/s3-request-presigner, @fastify/compress, @fastify/cookie, @fastify/cors, @fastify/helmet, @fastify/multipart (+68 more)

### Community 9 - "Cognito Password Auth & Session Flow"
Cohesion: 0.07
Nodes (21): Public(), PasswordAuthController, CognitoApiError, CognitoPasswordService, hexHash(), modPow(), padHex(), probablePrime() (+13 more)

### Community 10 - "Access Policy Guard & RBAC"
Cohesion: 0.05
Nodes (15): AccessPolicyGuard, deriveKey(), hmac(), openJson(), randomToken(), safeEqual(), sealJson(), sha256() (+7 more)

### Community 11 - "NestJS Request Context & App Wiring"
Cohesion: 0.05
Nodes (23): @nestjs/common, RequestContextInterceptor, AppConfigModule, AiModule, CacheModule, DatabaseModule, DocumentsModule, AppLoggerModule (+15 more)

### Community 12 - "Knowledge Answer Check & Provenance UI"
Cohesion: 0.07
Nodes (58): AvailabilityResult(), BASIS, Candidates(), KnowledgeAnswerCheck(), Mode, MODES, money(), PriceResult() (+50 more)

### Community 13 - "Catalog Field Schema & Text Embeddings"
Cohesion: 0.07
Nodes (18): TextEmbedder, fieldByKey(), requiredFieldGroups(), targetFieldsFor(), layoutFingerprint(), crossRowIssues(), Tx, ColumnModelService (+10 more)

### Community 14 - "Hybrid Retrieval & Exact Lookup Core"
Cohesion: 0.08
Nodes (14): apiError(), RetrievalService, ConversationAttachmentService, sha256(), manifestHash(), audit(), jsonb(), dedupeFacts() (+6 more)

### Community 15 - "Knowledge Upload & Import Review Pages"
Cohesion: 0.10
Nodes (46): instant, KnowledgeCategoryUploadPage(), metadata, instant, KnowledgeImportReviewPage(), metadata, DialogTrigger(), Select() (+38 more)

### Community 16 - "Fastify HTTP, Swagger & Throttler Layer"
Cohesion: 0.07
Nodes (37): fastify, @nestjs/swagger, @nestjs/throttler, rxjs, AUTH_POLICY_KEY, CSRF_HEADER, IS_PUBLIC_KEY, REQUEST_ID_HEADER (+29 more)

### Community 17 - "NestJS Testing & Database Harness"
Cohesion: 0.09
Nodes (27): @nestjs/platform-fastify, @nestjs/testing, pg, AppModule, buildOpenApiDocument(), configureApp(), createFastifyAdapter(), parseTrustProxy() (+19 more)

### Community 18 - "Conversations, Attachments & API Errors"
Cohesion: 0.06
Nodes (38): ApiError, ALLOWED_ATTACHMENT_FORMATS, AttachmentRecord, category, columnSchema, grantSchema, idemKey, listSchema (+30 more)

### Community 19 - "BullMQ Background Workers & Queues"
Cohesion: 0.07
Nodes (21): bullmq, @nestjs/bullmq, jobs, realtimeJobFeed, DiagnosticJobsService, DiagnosticJobSummary, EnqueueDiagnosticJobInput, JobEventsService (+13 more)

### Community 20 - "Manual Knowledge Entry & Visibility"
Cohesion: 0.10
Nodes (49): Visibility, amountValue(), BASIS, CategoryRecordSubmission, compact(), ev(), manualCategory(), manualDrafts() (+41 more)

### Community 21 - "Workspace Diagnostics & Health UI"
Cohesion: 0.08
Nodes (46): instant, metadata, WorkspaceDiagnosticsPage(), DiagnosticsClientView(), StreamedDiagnosticEvent, afterSignIn(), answerSignInChallenge(), ApiClientError (+38 more)

### Community 22 - "Workspace Audit Log & Team Management"
Cohesion: 0.09
Nodes (39): ACTIONS, AuditLogPanel(), detail(), Pending, roleLabel(), TeamMemberList(), ChatThreadSummary, KnowledgeDocItem (+31 more)

### Community 23 - "Knowledge Controller & Projection Auth"
Cohesion: 0.16
Nodes (5): RequireWorkspace(), CurrentWorkspace, authorizeProjection(), KnowledgeController, requestIdOf()

### Community 24 - "Platform Architecture & Pilot Specs"
Cohesion: 0.06
Nodes (44): AI tool contract (read tools, draft tools, commercial actions), Screen and /api/v1 workspace API map, Approval, preview and issue state machine, AWS pilot hosting (ECS, RDS, managed Redis, S3, Cognito), Build sequence stages 0-10 with acceptance gates, BUILD_STATUS.md delivery tracker, BullMQ jobs with PostgreSQL transactional outbox, Calculation contract (discount, tax, rounding policy) (+36 more)

### Community 25 - "Page Cluster"
Cohesion: 0.09
Nodes (33): instant, KnowledgeCategoryPage(), metadata, instant, metadata, WorkspaceKnowledgePage(), CustomerReviewsSectionProps, ClientStoryItem (+25 more)

### Community 26 - "Page Cluster"
Cohesion: 0.08
Nodes (43): instant, metadata, WorkspaceLoadingFallback(), WorkspaceRoutePage(), EvidenceInspectorModal(), EvidenceInspectorModalProps, RfqLedgerCard(), RfqLedgerCardProps (+35 more)

### Community 27 - "Docker Compose Cluster"
Cohesion: 0.05
Nodes (47): MC_HOST_local, MINIO_ROOT_PASSWORD, MINIO_ROOT_USER, POSTGRES_DB, POSTGRES_PASSWORD, POSTGRES_USER, interval, retries (+39 more)

### Community 28 - "Page Cluster"
Cohesion: 0.16
Nodes (31): ForgotPasswordPage(), metadata, LoginPage(), metadata, metadata, SignupPage(), AUTH_ERROR_MESSAGES, clearLegacyWorkspaceStorage() (+23 more)

### Community 29 - "Channel Adapter Cluster"
Cohesion: 0.10
Nodes (29): ChannelDraftResult, AnswerLanguage, BranchOutcome, Claim, ClaimVerdict, ConversationChannel, DisplayedItemMemory, EvidenceRef (+21 more)

### Community 30 - "Transliterate Cluster"
Cohesion: 0.09
Nodes (31): CONSONANTS, devanagariToLatin(), hasDevanagari(), MATRAS, queryVariants(), SIGNS, Syllable, VOWELS (+23 more)

### Community 31 - "Package Cluster"
Cohesion: 0.09
Nodes (14): @nestjs/config, aiConfig, appConfig, databaseConfig, knowledgeConfig, observabilityConfig, PLACEHOLDER_OBSERVE_KEYS, redisConfig (+6 more)

### Community 32 - "Auth Policy.Decorator Cluster"
Cohesion: 0.15
Nodes (5): Authenticated(), CurrentUser, AuthContext, requestIdOf(), WorkspacesController

### Community 33 - "Ai.Service Cluster"
Cohesion: 0.07
Nodes (3): AiService, DatabaseService, readMigrationJournal()

### Community 34 - "Package Cluster"
Cohesion: 0.06
Nodes (32): drizzle-kit, @nestjs/cli, @nestjs/mau, @nestjs/schematics, oxlint, oxlint-tsgolint, pino-pretty, prettier (+24 more)

### Community 35 - "Conversations.Controller Cluster"
Cohesion: 0.18
Nodes (5): authorizeAudience(), ConversationsController, requestIdOf(), Audience, WorkspaceAccess

### Community 37 - "Package Cluster"
Cohesion: 0.09
Nodes (15): nestjs-pino, envPath, nestjs-pino@^5.3.2, REQUEST_ID_PATTERN, PINO_REDACT_CONFIG, getTelemetryStatus(), initTelemetry(), recordGetter (+7 more)

### Community 38 - "Auth Data Cluster"
Cohesion: 0.12
Nodes (23): AuthShowcaseMode, evaluatePasswordStrength(), LOGIN_SHOWCASE_MODES, PasswordStrengthResult, SIGNUP_SHOWCASE_MODES, toWorkspaceSlug(), AuthShowcasePanel(), AuthShowcasePanelProps (+15 more)

### Community 39 - "Channel Adapter Cluster"
Cohesion: 0.13
Nodes (17): ChannelAdapterService, formatEmailBuyerDraft(), formatWhatsAppBuyerDraft(), InboundChannelEvent, stripQuotedEmailReply(), ConversationsModule, ThreadMemoryState, ACK_RE (+9 more)

### Community 41 - "Eslint.Config Cluster"
Cohesion: 0.10
Nodes (27): eslintConfig, devDependencies, eslint@^10, eslint-config-next@16.5.0, openapi-typescript@^7.13.0, sass@^1.108.2, tailwindcss@^4.3.5, @tailwindcss/turbopack@^4.3.5 (+19 more)

### Community 42 - "Utils Cluster"
Cohesion: 0.07
Nodes (27): dependencies, class-variance-authority@^0.7.1, clsx@^2.1.1, cn@^0.5.2, lenis@^1.3.30, lucide-react@^1.87.0, motion@^14.14.0, @neon/realtime@^0.2.2 (+19 more)

### Community 43 - "Hero Data Cluster"
Cohesion: 0.08
Nodes (14): FormattedBullet, HERO_MEDIA, HERO_NAV_ITEMS, HERO_TRUST_ITEMS, NavItem, PILOT_SCENARIOS, PilotQuoteLine, PilotReasoningStep (+6 more)

### Community 44 - "How It Works Data Cluster"
Cohesion: 0.13
Nodes (23): ChatReplyBullet, ChatReplyMetric, HOW_IT_WORKS_SCENARIO_ORDER, HOW_IT_WORKS_SCENARIOS, HowItWorksScenario, HowItWorksScenarioId, PdfDownloadAttachment, VectorSearchChunk (+15 more)

### Community 45 - "Package Cluster"
Cohesion: 0.11
Nodes (7): @nestjs/core, @nestjs/terminus, @nestjs/core@^12.6.3, @nestjs/terminus@^12.2.0, buildRedisOptions(), CacheService, HealthModule

### Community 46 - "Module 46 Cluster"
Cohesion: 0.11
Nodes (13): unplugin-swc, vitest, formatFixedDecimal(), toDecimal(), DEV_CREDENTIAL_MARKERS, EnvConfig, envSchema, isPlaceholder() (+5 more)

### Community 47 - "Package Cluster"
Cohesion: 0.08
Nodes (26): scripts, build, db:generate, db:migrate, deploy, format, lint, oidc:test-issuer (+18 more)

### Community 48 - "Page Cluster"
Cohesion: 0.14
Nodes (21): AppResolverPage(), instant, metadata, ResolveWorkspace(), instant, metadata, OnboardingGate(), OnboardingPage() (+13 more)

### Community 49 - "Page Cluster"
Cohesion: 0.14
Nodes (20): InvitePage(), metadata, INVITATION_ERROR_MESSAGES, InviteClientView(), readHashToken(), subscribeToHash(), isPublicPath(), PUBLIC_PREFIXES (+12 more)

### Community 50 - "Page Cluster"
Cohesion: 0.11
Nodes (14): HomePage(), CustomerReviewsSection(), FinalCtaSection(), PostHeroWorkspace(), CLIENT_STORIES, SampleWorkspacesSection(), FooterLinkItem, FooterNavList() (+6 more)

### Community 51 - "Claim Verifier.Service Cluster"
Cohesion: 0.21
Nodes (5): decodeCursor(), encodeCursor(), KnowledgeRetrievalService, liveEntity(), obsVisible()

### Community 52 - "Layout Cluster"
Cohesion: 0.17
Nodes (18): instant, WorkspaceGate(), WorkspaceLoading(), WorkspaceSlugLayout(), BusinessTypeControl, BusinessTypeReactContext, WorkspaceAccessProvider(), WorkspaceAccessReactContext (+10 more)

### Community 53 - "Faqsection Cluster"
Cohesion: 0.13
Nodes (16): FaqEvidenceVisual(), FaqEvidenceVisualProps, FaqSection(), BriefParagraph, FAQ_QUESTIONS, FaqQuestionId, FaqQuestionItem, FIXED_WORKSPACE_QUESTION (+8 more)

### Community 54 - "Module 54 Cluster"
Cohesion: 0.10
Nodes (13): API_PORT, APP_PORT, children, clientDir, colleague, failed, fullLog, here (+5 more)

### Community 55 - "Tsconfig Cluster"
Cohesion: 0.10
Nodes (20): compilerOptions, allowSyntheticDefaultImports, declaration, emitDecoratorMetadata, esModuleInterop, experimentalDecorators, incremental, isolatedModules (+12 more)

### Community 56 - "Usecasessection Cluster"
Cohesion: 0.13
Nodes (17): UseCasesSectionProps, WEEKDAYS, AARNA_ONBOARDING_ITEMS, AARNA_REVIEW_SLOTS, ASSIGNED_WORK_ITEMS, AssignedWorkItem, INITIAL_FILE_IDS, KnowledgeFile (+9 more)

### Community 57 - "Package Cluster"
Cohesion: 0.17
Nodes (11): zod, buildDeterministicFixtureEmbedding(), MOCK_EMBEDDING_MODEL, normalizeOpenAiStrictSchema(), AiProviderContract, EmbeddingBatchResponse, EmbeddingResponse, EmbeddingValidationError (+3 more)

### Community 58 - "Tsconfig Cluster"
Cohesion: 0.11
Nodes (18): compilerOptions, allowJs, esModuleInterop, incremental, isolatedModules, jsx, lib, module (+10 more)

### Community 59 - "Package Cluster"
Cohesion: 0.16
Nodes (12): csv-parse, pdfjs-dist, sharp, csv-parse@^7.0.3, pdfjs-dist@^6.5.438, sharp@^0.35.6, DocumentProcessingService, ensurePdfWorkerConfigured() (+4 more)

### Community 60 - "Module 60 Cluster"
Cohesion: 0.15
Nodes (15): CacheEntry, clearDnsFallbackCacheForTests(), createLookupWithFallback(), DEFAULT_PUBLIC_SERVERS, defaultResolvePublic(), dns, fallbackCache, getConfiguredServers() (+7 more)

### Community 62 - "Components Cluster"
Cohesion: 0.11
Nodes (17): aliases, components, hooks, lib, ui, utils, iconLibrary, rsc (+9 more)

### Community 63 - "Measure Registry Cluster"
Cohesion: 0.16
Nodes (14): BUILTIN_MEASURES, CONTINUITY_DISQUALIFIERS, convertUnit(), DIMENSION_UNITS, evaluateMeasureFact(), fromWorkspaceMeasureRow(), HINDI_UNITS, INDIAN_SCALES (+6 more)

### Community 65 - "Heroheader Cluster"
Cohesion: 0.32
Nodes (11): emptySubscribe(), HeroHeader(), useIsClient(), HeroPromoBar(), HeroSection(), HeroVisualShowcase(), Button(), buttonVariants (+3 more)

### Community 66 - "Categories Cluster"
Cohesion: 0.15
Nodes (13): PREPROCESSING_VERSION, buildChunks(), ChunkDraft, ChunkEvidenceLink, contentHash(), hardSplit(), KIND_LABEL, ProjectionCapability (+5 more)

### Community 67 - "Module 67 Cluster"
Cohesion: 0.18
Nodes (12): inter, jetbrainsMono, metadata, plusJakarta, RootLayout(), STRUCTURED_DATA, viewport, QueryProvider() (+4 more)

### Community 68 - "Knowledge Api Contract Cluster"
Cohesion: 0.15
Nodes (15): 4. Three Compact Payload Examples, 5. Development Preview Switch & Walkthrough Verification, Frontend Knowledge API Adapter (client/lib/knowledge/api-adapter.ts), Example A: Import Run with Ambiguous Column & Evidence Reference, Example B: Honest Service vs. Explicit Zero vs. Unknown (`null`) Record, Example C: 409 Optimistic Concurrency Version Conflict Error, Production Backend Adapter Guardrail (isPreviewBuildAllowed), ProxiPilot Knowledge Center — Frontend-to-Backend API Contract (+7 more)

### Community 69 - "Conversation.Contracts Cluster"
Cohesion: 0.41
Nodes (5): Requirement, TrustedScope, ClaimVerifierService, evRef(), formatMoney()

### Community 70 - "Module 70 Cluster"
Cohesion: 0.14
Nodes (11): admin, app, conceptId, entityCount, evId, iterations, percentile(), srcId (+3 more)

### Community 71 - "Route Cluster"
Cohesion: 0.27
Nodes (13): clientIp(), DELETE(), forwardProxy(), GET(), HEAD(), HOP_BY_HOP_REQUEST_HEADERS, HOP_BY_HOP_RESPONSE_HEADERS, OPTIONS() (+5 more)

### Community 72 - "Readme Cluster"
Cohesion: 0.14
Nodes (11): Controlled OIDC Test Issuer (server/test/support/oidc-test-issuer.mjs), Audited Architecture Invariants & Deliberate Deferrals (Exact Vector Scan), End-to-End Upload-to-Retrieval Execution Trace (SKU M-42), Knowledge Services & 26 Workspace-Scoped API Routes, Local Verification Results (21/21 PG18 RLS Tests, 7/7 Semantic Queries, Unit & Builds), Upload -> Review -> Publish -> Search-Ready Generation Pipeline, 6 Release Gates & Operational Metrics (dead jobs, building lag), Operator Runbook: Diagnosing Stuck Imports & Job Backoff States (+3 more)

### Community 73 - "Knowledge Api Contract Cluster"
Cohesion: 0.15
Nodes (11): Implemented Knowledge Contract Deltas (Body Revisions, Grant-PUT-Finalize, 6 Categories), Knowledge RBAC Capabilities (knowledge.read, knowledge.import, knowledge.publish), Migration Order & 0004_knowledge_ingestion Schema, 5-Layer Defence-in-Depth Tenant Isolation, PostgreSQL + Drizzle ORM + Fail-Closed RLS + Neon Realtime, OIDC PKCE + Global AccessPolicyGuard & Workspace Request Pipeline, SHA-256 Fragment-Token Workspace Invitations, Migration 0002_identity_authz & Legacy Subject Membership Handling (+3 more)

### Community 74 - "Request Parser.Service Cluster"
Cohesion: 0.35
Nodes (8): extractDocumentRefs(), extractQuantity(), extractSkuRefs(), InventoryRegion, normalizeIdentifierCode(), computeGroupKey(), ParsedRfqLine, RfqParserService

### Community 76 - "Readme Cluster"
Cohesion: 0.18
Nodes (11): 1. Google Cloud OAuth client, 2. Deploy the user pool, 3. Configure `server/.env` (never committed), Account linking, Cognito setup: email + password and Google sign-in, Amazon Cognito Setup Guide (Email/Password & Google Sign-In), Existing pools where email is an alias, Local testing without AWS (+3 more)

### Community 77 - "Authz Env Cluster"
Cohesion: 0.35
Nodes (9): b64url(), RFC-5054, SRP_K, SRP_N, srpH(), srpPad(), srpPow(), srpVerifier() (+1 more)

### Community 79 - "Businesstypepicker Cluster"
Cohesion: 0.28
Nodes (6): CARD_TITLE, ICONS, SHORT_BODY, BUSINESS_TYPE_PROFILES, BUSINESS_TYPES, isBusinessType()

### Community 80 - "Pricing Config Cluster"
Cohesion: 0.33
Nodes (6): BillingCycle, PlanFeatureItem, PROXIPILOT_PRICING_PLANS, WorkspaceTierPlan, PricingSection(), renderPlanIcon()

### Community 81 - "Receiving Tray Cluster"
Cohesion: 0.39
Nodes (9): Black Machined Flanged Ring Mounting Bracket, Blank White String-Tied Part Inspection Hang Tags, Knurled Brass Threaded Right-Angle Elbow Fitting, Coiled Black Industrial Sensor Cable with Circular Metal Connector, Machine Shop Workbench with Parts Bins, Hardware, and Bench Vise, Wood-Framed Metal-Lined Parts Receiving Tray, Industrial Parts Receiving, Tagging, and Intake Workflow Stage, Receiving Tray Workflow Photograph (Industrial Shop Parts Intake) (+1 more)

### Community 82 - "Readme Cluster"
Cohesion: 0.25
Nodes (7): No Auto-Merge by Email Policy (Pre-Sign-Up AdminLinkProviderForUser), Google Federated OAuth (Authorization Code + PKCE), Server-Side HttpOnly Session & Immediate Cognito Token Revocation, SRP Email + Password Authentication (USER_SRP_AUTH), Cognito CloudFormation User Pool Template (infra/cognito/user-pool.yaml), Cognito Alias Username Mode (COGNITO_USERNAME_MODE), Cognito Password Endpoints, Google OIDC & Provider Settings

### Community 83 - "Module 83 Cluster"
Cohesion: 0.22
Nodes (5): distMigrationsFolder, envPath, srcMigrationsFolder, installDnsFallback(), storageRoot

### Community 85 - "Rfq Intake Cluster"
Cohesion: 0.39
Nodes (8): Sunlit Stone Drafting Desk, Black Mechanical Pen, and Wooden Shelf, RFQ Intake Hero Visual (rfq-intake.jpg), Impeller Shaft and A-A Section Mechanical Engineering Drawings, Printed Request for Quotation Document (Project Omega-7), Project Omega-7 Turbomachinery Engineering Subject, Paper-to-Digital Industrial RFQ Intake and Schematic Review, RFQ Line-Item Specification Table (Item #, Description, Qty, Part Number, Specifications), Digital Tablet CAD Assembly Schematic Viewer (Project Omega-7)

### Community 86 - "Actuator 24V Cluster"
Cohesion: 0.43
Nodes (8): Daylit Stone Countertop and Light Oak Cabinetry Showcase Setting, Brushed Metal Cylindrical Actuator Housing, Keyed Cylindrical Precision Drive Shaft with Center Bore, Square Black-Anodized Mounting Flange with Four Corner Holes and Eight Socket-Head Screws, 24V Rotary Actuator Product Photograph (actuator-24v.jpg), Rear Knurled Circular Electrical Connector and Secondary Pin Port, 24V Industrial Rotary Actuator / Servo Gearmotor Component, Workflow UI Hardware Showcase Product Image

### Community 87 - "Knowledge Api Contract Cluster"
Cohesion: 0.29
Nodes (7): Safe API Error Descriptor (lib/api/errors.ts#describeApiError), EvidenceReference Provenance Locator, Mixed RFQ Batch Line Reconciliation Invariant, Screen-to-Endpoint Mapping & Knowledge Status Operations, Knowledge Center REST API (/api/v1/workspaces/:workspaceId/knowledge), Operator Runbook: Publication Recovery & Transactional Source Deletion, Operator Runbook: Idempotent Job Replay & Content-Hash Reindex

### Community 88 - "Quote Pdf Cluster"
Cohesion: 0.33
Nodes (6): 3.0 Commercial Quotation Pricing Table, Editorial Desk and Hardware Scene, Quote PDF Hero Image (quote-pdf.jpg), 1.0 Project Overview Section, Global Partnerships Q4 Commercial Proposal Document, 2.0 Scope of Work Section

### Community 89 - "Neon Cluster"
Cohesion: 0.38
Nodes (5): dependencies, @neon/config@^1.14.17, @neon/env@^2.1.20, @neon/config, @neon/env

### Community 90 - "Tsconfig.Build Cluster"
Cohesion: 0.29
Nodes (6): ./tsconfig.json, compilerOptions, rootDir, exclude, extends, include

### Community 91 - "Nest Cli Cluster"
Cohesion: 0.29
Nodes (6): collection, compilerOptions, assets, deleteOutDir, $schema, sourceRoot

### Community 92 - ".Oxlintrc Cluster"
Cohesion: 0.29
Nodes (6): env, node, rules, typescript/no-explicit-any, typescript/no-floating-promises, $schema

### Community 93 - "Readme Cluster"
Cohesion: 0.38
Nodes (7): AiProviderContract & Hybrid Exact/FTS/pgvector Retrieval, Document Parsing, Pluggable OCR & Playwright PDF Rendering, NestJS + Fastify HTTP API (server/src/main.ts, server/src/app.setup.ts), Next.js Same-Origin /api/v1 Proxy (client/app/api/v1/[...path]/route.ts), BullMQ Queue, Transactional Outbox & Worker (OutboxRelayService, worker.ts), S3 Private Storage & Presigner (server/src/infrastructure/storage/), OpenTelemetry NodeSDK & NestJS Observe Telemetry

### Community 94 - "Knowledge Api Contract Cluster"
Cohesion: 0.33
Nodes (5): CommercialValueState (numeric vs explicit zero vs unknown/null), TaxClassificationState (taxable_verified, zero_rated, exempt, pending_finance_verification), Knowledge Domain Module (modules/knowledge/domain/*), Devanagari Romanization, Attribute Key Uniqueness, Chunk Sizing & Deferred Visibility, Indian Money, Quantity & Local Calendar Parsing Rules (domain/values.ts)

### Community 95 - "Schema Cluster"
Cohesion: 0.33
Nodes (5): components, $defs, operations, paths, webhooks

### Community 96 - "Package Cluster"
Cohesion: 0.33
Nodes (6): scripts, build, dev, gen:api-types, lint, start

### Community 97 - "Actuator 48V Cluster"
Cohesion: 0.40
Nodes (6): Rear Flange-Mounted Circular Multi-Pin Industrial Power and Signal Connector, Black Anodized Finned Stator Housing with Brushed Bronze Central Band, Machined Hollow-Bore Output Flange with Keyway Slot and Six-Bolt Mounting Ring, Studio Product Photo: 48V Robotic Rotary Actuator on Neutral Stone Backdrop (actuator-48v.jpg), 48V Cylindrical Electromechanical Robotic Rotary Actuator, Workflow UI Hardware Showcase Visual Asset (48V Robotics Actuator)

### Community 98 - "Proxipilot Logo Cluster"
Cohesion: 0.47
Nodes (5): ProxiPilot Brand Identity Mark, ProxiPilot Brand Logo (Minimalist Folded Upward-Right Arrow PNG), Client Public Web Application Logo Asset, Violet-to-Royal-Blue-to-Cyan Diagonal Gradient Palette on Transparent Background, Curved Upward-Right Folded Arrow & Paper-Plane Wing Motif

### Community 99 - "Android Chrome 512X512 Cluster"
Cohesion: 0.40
Nodes (5): Android Chrome 512x512 App Icon (client/public/android-chrome-512x512.png), PWA and Android Chrome Home Screen Launcher Icon Asset (512x512), Folded Upward-Right Trajectory Arrow Logo Mark, Upward Momentum, Launch, and Forward Trajectory Symbolism, Purple-Indigo-Royal-Blue-to-Cyan Gradient Styling with Vertical Fold Crease

### Community 100 - "Apple Touch Icon Cluster"
Cohesion: 0.50
Nodes (5): apple-touch-icon.png (Client App Brand Icon), Stylized Folded Curved Upward-Right Arrow Logo Mark, iOS / Web App Home Screen Touch Icon Asset, Forward Momentum and Upward Growth Trajectory Motif, Violet-to-Royal-Blue-to-Cyan Gradient with Indigo Fold Shadow

### Community 101 - "Android Chrome 192X192 Cluster"
Cohesion: 0.40
Nodes (4): Android Chrome 192x192 Brand Logo Icon (android-chrome-192x192.png), Upward-Right Curved Folded Ribbon Arrow Mark on Transparent Background, Violet-to-Indigo-to-Cyan Diagonal Gradient with Folded Facet Shading, Android Chrome 192x192 PWA Home Screen and Web Manifest Favicon Asset

### Community 102 - "Favicon 32X32 Cluster"
Cohesion: 0.50
Nodes (5): Favicon 32x32 Brand Logo Icon (Purple-to-Cyan Curved Upward Arrow), 32x32 Client Web App Browser Favicon Asset, Curved Upward-Right Arrow Swoosh Geometric Mark, Violet-Purple to Bright-Cyan Diagonal Color Gradient, Upward Trajectory and Forward Momentum Brand Symbolism

### Community 103 - "Product Sku Cluster"
Cohesion: 0.50
Nodes (5): Anodized Black Motor Housing and Multi-Pin Connector, Machined Aluminum Mounting Flange and Keyed Threaded Shaft, Product SKU Hero Photograph, Industrial Servo Motor and Gearbox Assembly, Minimalist Cylindrical Studio Pedestal Presentation

### Community 104 - "Thumb Inbox Digest Cluster"
Cohesion: 0.50
Nodes (5): AI Inbox Digest Feature Metaphor, Floating Purple-to-Coral Gradient 3D Sphere with Centered White Four-Point Sparkle Icon, Isometric Translucent Smoked-Glass Inbox Tray with Rounded Corners and Front U-Notch Cutout, Inbox Digest Hero Thumbnail (3D Glass Inbox Tray with AI Sparkle Orb on Warm Cream Background), Square Hero UI Card Thumbnail Aesthetic (Soft Cream Backdrop and 3D Glassmorphism)

### Community 105 - "Thumb Quote Doc Cluster"
Cohesion: 0.60
Nodes (5): Approved Quote Document UI Concept, Green Circular Checkmark Verification Badge, 3D Document Card with Purple Header and Grey Text Bars, Lavender to Coral Pastel Gradient Backdrop, Hero Quote Document Thumbnail

### Community 106 - "Window Cluster"
Cohesion: 0.50
Nodes (5): Browser or Application Window UI Metaphor, Static Client Public UI Icon Asset, Window Control Dots (Three 0.75-Radius Circles at Top-Left), Window Frame Outline (16x14 Even-Odd Path with Rounded Bottom Corners), Window UI Icon (16x16 #666 Gray SVG)

### Community 107 - "Agents Cluster"
Cohesion: 0.40
Nodes (5): Server AGENTS.md, Nest first-party packages list, npx @nestjs/observe link (OBSERVE_APP_KEY), Observe MCP server, Server CLAUDE.md

### Community 108 - "Knowledge Api Contract Cluster"
Cohesion: 0.50
Nodes (4): CSRF Mutating Request Helper (client/lib/api/client.ts#requestJson), Security, Tenancy & Auth Boundaries, Workspace Members & Audit Events UI (TeamMemberList.tsx), WorkspaceAccessContext Session Authentication

### Community 110 - "Android Chrome 192X192 Cluster"
Cohesion: 0.50
Nodes (4): Android Chrome 192x192 App Icon (android-chrome-192x192.png), Upward Growth and Forward Trajectory Brand Motif, PWA and Android Chrome Home Screen Launcher Icon (192x192), Folded Curved Upward-Right Arrow Logo Mark (Purple-to-Blue-to-Cyan Gradient)

### Community 111 - "Favicon 32X32 Cluster"
Cohesion: 0.50
Nodes (3): 32x32 Web Browser Favicon UI Asset, Favicon 32x32 Icon (Purple-to-Cyan Curved Upward-Right Arrow), Curved Upward-Right Arrow Brand Mark (Deep Purple to Royal Blue to Cyan Gradient on Transparent Background)

### Community 112 - "Android Chrome 512X512 Cluster"
Cohesion: 0.83
Nodes (3): android-chrome-512x512.png (512x512 Brand Logo and Favicon Icon), Stylized Curved-Shaft Upward-Right Folded Arrow Mark, Violet-Indigo to Royal-Blue-Cyan Gradient Palette

### Community 113 - "Apple Touch Icon Cluster"
Cohesion: 0.50
Nodes (3): Apple Touch Icon Brand Logo (Upward Gradient Arrow), iOS Apple Touch Icon and Web Favicon Asset, Upward Folded Arrow Visual Motif

### Community 114 - "Client Rohan Deshmukh Cluster"
Cohesion: 0.67
Nodes (4): Client Avatar & Testimonial Portrait UI Asset, Modern Office Headshot Composition (Daylight, Shallow Depth of Field), client-rohan-deshmukh.jpg (Client Portrait Headshot), Rohan Deshmukh (Client Subject)

### Community 115 - "Client Vikram Singhania Cluster"
Cohesion: 0.67
Nodes (3): Client Portrait: Vikram Singhania (client-vikram-singhania.jpg), Vikram Singhania, Studio Headshot Visuals: Smiling Male Subject, Dark Navy Collared Shirt, Light Gray Backdrop

### Community 116 - "Thumb Sku Item Cluster"
Cohesion: 0.50
Nodes (4): Hero Section SKU Item Thumbnail UI Asset, SKU Item Hero Thumbnail (thumb-sku-item.jpg), Orthogonal Dual-Shaft CNC-Machined Metal Assembly, Right-Angle Gearbox / Rotary Actuator Component

### Community 117 - "Next Cluster"
Cohesion: 0.67
Nodes (4): Client Frontend Static Public Logo Asset, Next.js Web Framework Brand Identity, Next.js Monochrome Wordmark Logo SVG (394x80 viewBox, #000 fill, transparent background), Two-Path Vector Typography (Uppercase NEXT + Baseline-Aligned .JS Glyphs)

### Community 118 - "Favicon 16X16 Cluster"
Cohesion: 0.67
Nodes (3): Client Web Application 16x16 Browser Favicon Asset, Favicon 16x16 Icon (favicon-16x16.png): Purple-to-Cyan Upward-Right Arrow Mark, Stylized Upward-Right Winged Arrow Brand Mark (Violet-Blue-Cyan Gradient)

### Community 119 - "Favicon 16X16 Cluster"
Cohesion: 0.67
Nodes (3): Stylized Upward-Right Winged Arrow Brand Motif (Violet-Blue-Cyan Gradient), 16x16 Browser Tab Favicon Asset (client/public), Favicon 16x16 PNG Icon (Purple-to-Cyan Diagonal Upward Arrow)

### Community 120 - "File Cluster"
Cohesion: 0.67
Nodes (3): Static Document Icon Asset for Client UI, Folded-Corner Page and Three Text Bars (SVG Path), file.svg (16x16 Monochrome Document UI Icon)

### Community 121 - "Client Ananya Kulkarni Cluster"
Cohesion: 0.67
Nodes (3): Ananya Kulkarni (Client Subject), Client Testimonial / Profile Avatar Asset, Client Portrait: Ananya Kulkarni (Corporate Studio Headshot)

### Community 122 - "Client Arjun Mehta Cluster"
Cohesion: 1.00
Nodes (3): Arjun Mehta (Client Subject), Client Profile & Testimonial Headshot UI Asset, Client Portrait: Arjun Mehta (Square Studio Headshot of Smiling Man in Navy Blazer and Open-Collar White Dress Shirt on Off-White Backdrop)

### Community 124 - "Client Priya Nair Cluster"
Cohesion: 0.67
Nodes (3): Client Profile Portrait UI Asset, Priya Nair Client Portrait Photograph, Priya Nair

### Community 125 - "Avatar Sales Rep Cluster"
Cohesion: 1.00
Nodes (3): Sales Rep Avatar Portrait (Square Headshot of Smiling Woman with Dark Hair, Glasses, Charcoal Sweater, Soft-Focus Modern Office), Hero Section UI Avatar Asset, Sales Representative Persona

### Community 126 - "Sales Lead Cluster"
Cohesion: 1.00
Nodes (3): Sales Lead Hero Portrait (sales-lead.jpg), Modern Glass-and-Wood Office Workspace, Sales Lead Persona

### Community 127 - "Vercel Cluster"
Cohesion: 1.00
Nodes (3): Vercel Brand Identity Mark (Next.js Client Public Static Icon for Dark Surfaces), Vercel Logo SVG (client/public/vercel.svg, 1155x1000 viewBox), White Equilateral Triangle Vector Path (fill #fff, d="m577.3 0 577.4 1000H0z")

## Ambiguous Edges - Review These
- `Web workspace (React, Vite, MUI, TanStack Query)` → `Client Next.js app (create-next-app, app/page.tsx)`  [AMBIGUOUS]
  client/README.md · relation: conceptually_related_to

## Knowledge Gaps
- **86 isolated node(s):** `./tsconfig.json`, `Nest first-party packages list`, `npx @nestjs/observe link (OBSERVE_APP_KEY)`, `Observe MCP server`, `Server CLAUDE.md` (+81 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 1007 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **22 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `next` connect `Page Cluster` to `Integrations & Schedule Pages`, `AI Chat Elements & Artifacts UI`, `Knowledge Answer Check & Provenance UI`, `Knowledge Upload & Import Review Pages`, `Workspace Diagnostics & Health UI`, `Workspace Audit Log & Team Management`, `Page Cluster`, `Page Cluster`, `Auth Data Cluster`, `Eslint.Config Cluster`, `Utils Cluster`, `Hero Data Cluster`, `How It Works Data Cluster`, `Page Cluster`, `Page Cluster`, `Page Cluster`, `Layout Cluster`, `Faqsection Cluster`, `Heroheader Cluster`, `Module 67 Cluster`, `Route Cluster`, `Next.Config Cluster`?**
  _High betweenness centrality (0.224) - this node is a cross-community bridge._
- **What connects `./tsconfig.json`, `Nest first-party packages list`, `npx @nestjs/observe link (OBSERVE_APP_KEY)` to the rest of the system?**
  _86 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Knowledge API Contract & Ingestion UI` be split into smaller, more focused modules?**
  _Cohesion score 0.039992234517569406 - nodes in this community are weakly interconnected._
- **Why does `@neon/realtime` connect `Utils Cluster` to `AWS S3, Textract & Fastify Plugins`, `Page Cluster`, `NestJS Request Context & App Wiring`, `Eslint.Config Cluster`?**
  _High betweenness centrality (0.114) - this node is a cross-community bridge._
- **Should `Postgres RLS & Tenant Context` be split into smaller, more focused modules?**
  _Cohesion score 0.04961340206185567 - nodes in this community are weakly interconnected._
- **Why does `@nestjs/common` connect `NestJS Request Context & App Wiring` to `Postgres RLS & Tenant Context`, `Multilingual Column Mapping Engine`, `Knowledge Storage & Database Core`, `Auth Security & Rate Throttling`, `AWS S3, Textract & Fastify Plugins`, `Access Policy Guard & RBAC`, `Fastify HTTP, Swagger & Throttler Layer`, `NestJS Testing & Database Harness`, `Conversations, Attachments & API Errors`, `BullMQ Background Workers & Queues`, `Channel Adapter Cluster`, `Transliterate Cluster`, `Package Cluster`, `Package Cluster`, `Channel Adapter Cluster`, `Package Cluster`, `Module 46 Cluster`, `Package Cluster`, `Package Cluster`, `Request Parser.Service Cluster`?**
  _High betweenness centrality (0.090) - this node is a cross-community bridge._

### Low-confidence Hints
_AMBIGUOUS edges — the extractor was unsure. Verify before acting on these._

- **What is the exact relationship between `Web workspace (React, Vite, MUI, TanStack Query)` and `Client Next.js app (create-next-app, app/page.tsx)`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._