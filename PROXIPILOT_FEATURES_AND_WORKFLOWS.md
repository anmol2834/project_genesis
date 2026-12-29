# ProxiPilot — Complete Product Features & End-to-End Workflows Guide

ProxiPilot is an enterprise multi-tenant **B2B Commercial Operations, Knowledge Intelligence (Hybrid RAG), Bulk RFQ Processing, Quotation Lifecycle, and Smart Scheduling Platform** built for product-based, service-based, and hybrid businesses.

It transforms scattered company spreadsheets, PDF rate cards, policies, and client inquiries into **100% verified answers, audited commercial quotations, branded PDFs, and automated follow-up schedules** — without LLM price hallucinations or cross-tenant data leaks.

---

## Table of Contents

1. [Core Design Principles](#1-core-design-principles)
2. [End-to-End User Journey & Workspace Onboarding Workflow](#2-end-to-end-user-journey--workspace-onboarding-workflow)
3. [Knowledge & Catalog Intelligence Engine (6-Category Hybrid RAG)](#3-knowledge--catalog-intelligence-engine-6-category-hybrid-rag)
4. [Conversational AI, Intent Planning & 6-Route Retrieval Workflow](#4-conversational-ai-intent-planning--6-route-retrieval-workflow)
5. [Bulk RFQ & Scanned Document (OCR) Processing Workflow](#5-bulk-rfq--scanned-document-ocr-processing-workflow)
6. [Commercial Pricing, Tiered Rate Lists, Stock & Tax/GST Engine](#6-commercial-pricing-tiered-rate-lists-stock--taxgst-engine)
7. [Quotation Engine, Templates Studio, Live Editor & PDF Workflow](#7-quotation-engine-templates-studio-live-editor--pdf-workflow)
8. [Spend Governance, Approval Routing & Separation of Duties](#8-spend-governance-approval-routing--separation-of-duties)
9. [Smart Scheduling, Proactive PO/Chat Milestone Detection & Reminders](#9-smart-scheduling-proactive-pochat-milestone-detection--reminders)
10. [Team Roles (RBAC), Chat Privacy, Security & Audit Compliance](#10-team-roles-rbac-chat-privacy-security--audit-compliance)
11. [Integrations Hub & External Ecosystem](#11-integrations-hub--external-ecosystem)
12. [Enterprise High-Concurrency & Reliability Architecture](#12-enterprise-high-concurrency--reliability-architecture)

---

## 1. Core Design Principles

1. **Zero-Hallucination Commercial Numbers**: Prices, discounts, stock quantities, currencies, and taxes are never guessed by an AI model. Every commercial figure is resolved deterministically from typed database records using arbitrary-precision `Decimal` arithmetic and backed by a verifiable source citation (exact Excel row/cell or PDF page).
2. **Strict Multi-Tenant Workspace Isolation**: Every query, vector search, file object, cache entry, quotation, and background job runs inside a tenant-scoped PostgreSQL transaction (`DatabaseService.withTenant`) isolated by `workspace_id`.
3. **Audience-Safe Knowledge Projections (`Buyer` vs `Internal`)**: Confidential internal cost sheets, dealer margins, and private sales playbooks marked `internal_only` are structurally excluded from buyer-facing answers, customer email drafts, and external quotations.
4. **Mandatory Workspace Readiness Gate**: The AI chat composer unlocks only after the organization completes its core foundation (**Company Info**, **Products & Services Catalog**, and an **Active Quotation Template**), ensuring accurate answers and formatted quotes from the very first message.
5. **Human-in-the-Loop Live Document Control**: Every quotation first generates an interactive live draft preview that users can inspect and modify either by **clicking directly on any field in the live A4 document** or by **sending natural-language revision instructions in chat** before confirming final PDF generation.

---

## 2. End-to-End User Journey & Workspace Onboarding Workflow

```mermaid
flowchart LR
    A["Sign Up / Sign In (Email, Password, 2FA, SSO/OIDC)"] --> B["Create Workspace & Select Business Type (Product / Service / Hybrid)"]
    B --> C["Step 1: Save Company Info (Legal Name, GSTIN, Address, Contact)"]
    C --> D["Step 2: Upload & Publish Products / Services Catalog (Excel / CSV / Manual)"]
    D --> E["Step 3: Activate & Brand Quotation Template (Logo, Colors, E-Sign, Tax)"]
    E --> F["Workspace Unlocked — Live AI Chat & Operations Active"]
    F --> G["Conversational Q&A & Price/Stock Lookups"]
    F --> H["Direct & Multi-Item Quotation Drafts -> Live Edit -> PDF"]
    F --> I["Bulk Multi-File RFQ & Scanned PO Decoding"]
    F --> J["Smart Follow-Ups, Dispatch Reminders & Team Calendar"]
```

### Step-by-Step Onboarding Flow
1. **Identity & Authentication**:
   - Users sign up or log in with email & password (backed by Cognito SRP / OIDC verification) or accept a single-use OTP-verified team invitation link.
   - Browser sessions use opaque random handles whose SHA-256 hashes are stored server-side (preventing token replay even if session metadata is inspected).
2. **Workspace Creation & Business Classification**:
   - Each workspace gets a unique URL slug (`/w/[workspace-slug]`) and selects its operating model:
     - **Product-Based** (physical SKUs, stock, units, shipping/freight, HSN/codes)
     - **Service-Based** (hourly/daily/monthly/milestone rates, service areas, daily capacity slots, SLAs)
     - **Hybrid** (combined hardware/products + installation/AMC/retainer services)
3. **3-Requirement Unlock Gate**:
   - **Company Info**: Seller legal name, registered address, billing email, phone, website, and GSTIN/Tax ID.
   - **Products & Services**: At least one published, search-ready catalog source.
   - **Active Quotation Template**: An activated workspace quotation template matching the business type, customized with brand colors, optional logo, watermark, and authorized signature.
   - Once all three checks pass, the sidebar lock clears and full conversational quoting unlocks across all workspace members.

---

## 3. Knowledge & Catalog Intelligence Engine (6-Category Hybrid RAG)

ProxiPilot organizes company knowledge into **6 structured categories**, combining **typed relational facts + commercial observations + `pgvector` semantic embeddings**.

### The 6 Knowledge Categories
| Category | Purpose | Accepted Inputs |
| :--- | :--- | :--- |
| **1. Company Info** | Official business profile, GSTIN/tax IDs, addresses, bank/payment details, contact channels | Structured workspace form |
| **2. Products & Services** | Master SKUs, variants, service offerings, specifications, tiered price lists, stock/capacity | `.xlsx`, `.csv`, manual product/service entry, or in-chat catalog intake |
| **3. Policies & SLAs** | Warranty terms, return/refund rules, delivery timelines, cancellation & service SLAs | `.pdf`, `.docx`, `.md`, `.txt`, manual records |
| **4. Coupons & Offers** | Promotional campaigns, seasonal discounts, bundle schemes, validity windows | `.xlsx`, `.csv`, manual records |
| **5. FAQs & Sales Playbooks** | Buyer FAQs, objection handling, comparison guides, internal sales scripts | `.pdf`, `.docx`, `.xlsx`, `.csv`, `.md`, `.txt`, manual records |
| **6. Brand & Collateral** | Brand guidelines, brochures, standard commercial terms & reference sheets | `.pdf`, `.docx`, `.md`, `.txt` |

### Knowledge Ingestion, Staging & Publication Workflow

```mermaid
flowchart TD
    U1["1. Idempotent Upload Grant & Chunked Transfer"] --> U2["2. Magic-Byte Verification & Safe Parsing (Spreadsheet / PDF / DOCX / OCR)"]
    U2 --> U3["3. AI Column & Region Intelligence (Auto-Maps SKU, Title, Price, Currency, Stock, Units, Custom Specs)"]
    U3 --> U4["4. Interactive Staging & Import Review UI"]
    U4 -->|"Fix validation issues / Adjust column mapping / Set visibility"| U4
    U4 --> U5["5. Choose Publish Mode: Incremental Merge vs Full Replacement"]
    U5 --> U6["6. Atomic Commit (Admin / Owner)"]
    U6 --> U7["Typed Entities & Facts (SQL)"]
    U6 --> U8["Decimal Price & Stock Observations"]
    U6 --> U9["Active-Generation pgvector Chunks & Entity Capabilities"]
```

### Key Knowledge Capabilities
- **Multi-Sheet & Multi-Region Spreadsheet Parsing**: Detects distinct tables/sheets inside complex Excel workbooks, classifies whether a sheet contains products, services, or mixed records, and lets reviewers exclude irrelevant scratch sheets.
- **Custom Typed Fields & Measure Registry**: Supports custom attributes (`decimal`, `integer`, `unit`, `date`, `boolean`, `text`) so queries like *"hand dryers under ₹15,000"* or *"grab bars 600mm"* evaluate mathematically rather than relying on fuzzy text similarity.
- **Visibility Controls (`public`, `buyer_facing`, `internal_only`)**: Every source—and even individual fields—carries a visibility tag. Buyer-mode queries physically filter out `internal_only` chunks, facts, and price scopes.
- **Zero-Downtime Shadow Re-Indexing & Instant Generation Rollback**:
  - Updating a 20,000-row catalog builds a new **generation** in the background while live chats continue reading the active generation without interruption.
  - Admins can run **Dry-Run Remapping Audits** and perform a **1-Click Rollback** to any previously verified catalog generation if an uploaded sheet had bad prices.

---

## 4. Conversational AI, Intent Planning & 6-Route Retrieval Workflow

ProxiPilot's conversational engine acts like an experienced sales & operations colleague: it reads the conversation history, understands what exists in the workspace's knowledge base, separates buyer details from product lines, and executes only the minimum required retrieval.

### Turn Execution & Intent Planning Pipeline

```mermaid
sequenceDiagram
    participant User
    participant Conv as ConversationService
    participant Planner as Intent Planner (AI #1)
    participant RAG as 6-Route Hybrid Retrieval
    participant Verifier as Claim & Price Verifier
    participant Quote as Quotations / Schedules / Renderer

    User->>Conv: Submit prompt (text / voice / attachments)
    Conv->>Conv: Atomic Idempotency Claim + Per-Thread Lock (Mutex + Redis)
    Conv->>RAG: Fetch cached Workspace Knowledge Profile (L1/L2 Singleflight)
    Conv->>Planner: Prompt + Thread Memory + Workspace Knowledge Profile
    Planner-->>Conv: Structured Plan (Intent, Product/Service Lines, Buyer/Billing/Shipping Info, Commercial Modifiers)
    alt Greeting / Clarifying Meta-Turn
        Conv-->>User: Natural direct response (0 catalog calls)
    else Catalog Q&A / Policy / Price Lookup
        Conv->>RAG: Execute parallel 6-route search per requirement
        RAG-->>Verifier: Rehydrated active entities, facts, prices, stock & evidence citations
        Verifier-->>Quote: Verified grounded claims + explicit gaps
        Quote-->>User: Streamed grounded answer + clickable cell/page citations
    else Quotation Creation or Revision
        Conv->>RAG: Resolve requested items (or apply edit to focused quote)
        Conv->>Quote: Create/Update Quote Review + Live Draft Preview (or ask only missing qty/item info)
        Quote-->>User: Clean Draft Preview Card (Open Live Editor / Confirm PDF)
    end
```

### Deep Semantic Prompt Understanding
1. **Entity & Role Separation**: Distinguishes **who the quote is for** (buyer company name, contact person, phone, email, GSTIN, billing address, separate delivery/shipping address) from **commercial modifiers** (percentage discounts, GST/tax rate, shipping/freight charges, payment terms) and **actual product/service demand** — preventing addresses, greetings, or instructions like *"Please give them a 10% discount"* from ever being treated as product names.
2. **Direct, Fuzzy & Indirect Discovery**:
   - **Exact & Typo-Resilient SKU Matching**: Recovers from human typos, Unicode dashes (`DAST0016–RG` → `DAST0016-RG`), spacing errors, or OCR character swaps.
   - **Indirect / Solution-Based Enquiries**: Understands problem statements such as *"We need touchless washroom hygiene equipment for 20 hotel rooms"* or *"housekeeping carts to carry towels and room supplies"* by matching workspace offering families and approved entity capabilities.
   - **Multilingual Fluency**: Supports English, Hindi, and Hinglish (e.g., transliterated queries and natural mixed-language sales instructions).
3. **The 6 Parallel Retrieval Routes**:
   - `exact` (normalized SKU / entity code lookup)
   - `typed_sql` (structured attribute & numeric measure predicates)
   - `capability` (functional role & problem-to-offering capability graph)
   - `lexical` (PostgreSQL full-text & core phrase search with synonym expansion)
   - `semantic` (`pgvector` cosine similarity with L1 LRU + L2 Redis cached embeddings; decoupled so lexical/exact routes still succeed even if an external embedding API is down)
   - `related` (family/variant relationship traversal)
   - Results are merged via **Entity-Level Weighted Reciprocal Rank Fusion (RRF)**, rehydrated strictly against live active evidence, and checked by a **Relevance Verifier** before presentation.
4. **Conversational Catalog Learning (Missing Item Intake)**:
   - If a user requests an item that genuinely does not exist in the workspace catalog, ProxiPilot saves all matched items and asks the user for the missing item's **unit price and short description/specs (plus optional SKU)** — or lets them reply `"quote only"` (use for this quote only) or `"skip"` (proceed with verified items).
   - Providing the price and description indexes the new product directly into the structured catalog and `pgvector` so future quotes recognize it automatically.

---

## 5. Bulk RFQ & Scanned Document (OCR) Processing Workflow

Sales teams frequently receive multi-page client inquiries as Excel sheets, PDFs, Word documents, or photographed/scanned purchase inquiries. ProxiPilot processes up to **20 attached files per RFQ** and up to **2,000 line items per batch**.

```mermaid
flowchart TD
    R1["Upload 1-20 RFQ Files (XLSX, CSV, PDF, DOCX, Scanned Images)"] --> R2["Document & OCR Intelligence (Table Extraction + Header/Buyer Parsing)"]
    R2 --> R3["Line-by-Line Requirement Normalization (Description, Code, Qty, Unit, Notes)"]
    R3 --> R4["Phase 1: High-Speed Bulk Catalog & pgvector Lookup"]
    R4 --> R5{"Line Match Decision"}
    R5 -->|"Exact / High-Confidence Match + Eligible Price"| V["Verified Line"]
    R5 -->|"Multiple Plausible Variants or Missing Qty/Tier"| C["Clarification Needed"]
    R5 -->|"Not in Workspace Catalog"| U["Unmatched (Needs Custom Price or Skip)"]
    V & C & U --> R6["Interactive RFQ Ledger UI"]
    R6 --> R7["Export Resolved CSV"]
    R6 --> R8["Convert Directly to Editable Quotation Draft"]
```

### Key RFQ Features
- **Resumable Checkpoint Execution**: Large RFQs process asynchronously with live progress tracking, per-line error isolation, cancellation support, and selective retry (`Retry Failed / Unmatched Lines`) without re-running already verified rows.
- **Interactive RFQ Ledger**: Sales reps can override quantities, pick an alternate variant, add line notes, or exclude specific rows before generating the quotation.
- **1-Click Resolved CSV Export**: Exports the complete matched bill of quantities—including matched SKUs, verified unit prices, stock statuses, and line totals—as a clean UTF-8 CSV.

---

## 6. Commercial Pricing, Tiered Rate Lists, Stock & Tax/GST Engine

Every price and stock check passes through a shared, deterministic commercial rules engine (`CommercialPricingService`) used identically across chat Q&A, RFQ batches, quote editing, and final PDF confirmation.

### Deterministic 6-Step Price Resolution
1. **Buyer Price-List Scope Protection**:
   - Supports public rates (`MRP`, `list`, `standard`, `retail`) alongside scoped B2B price lists (`dealer_net`, `partner`, `distributor`, `vip`, `wholesale`, `contract`, `enterprise`).
   - Unverified buyers never see restricted partner/dealer prices. When a registered buyer from the **Customer Directory (`CustomersModule`)** is matched, their authorized price scope automatically applies.
2. **Effective Date Windows**:
   - Enforces `valid_from` and `valid_to` timestamps—blocking future-dated price lists and flagging expired prices as `stale` for review before quoting.
3. **Currency & Billing Basis Matching**:
   - Supports multi-currency catalogs (`INR`, `USD`, `EUR`, `GBP`, `AED`) without unsafe guessed FX conversions, plus service billing bases (`per_unit`, `hourly`, `daily`, `monthly`, `per_visit`, `fixed_milestone`, `per_sq_ft`).
4. **MOQ / Quantity-Break Tier Pricing**:
   - Automatically selects the highest eligible volume tier (`min_quantity <= requested_qty`) and never applies a 100-unit wholesale rate to a 5-unit order.
5. **Cumulative Stock & Service Capacity Sufficiency**:
   - Evaluates `available_to_sell`, `physical_on_hand`, and `service_capacity` across warehouse locations—accounting for cumulative demand if the same SKU appears on multiple lines of an order—and prompts clearly on shortfalls (e.g., *"3 of 10 available. Should I quote 3 or check availability for the remaining 7?"*).
6. **Workspace Tax / GST, Discounts & Freight**:
   - Configurable workspace tax profile (`Tax & GST Center`): tax label (e.g., `GST`), default percentage (e.g., `18%`), **tax-inclusive vs tax-exclusive** math, line-level or order-wide discounts, and chargeable/included shipping freight.
   - **Clean Client Output Rule**: Optional rows such as Discount, Shipping Address, Freight, or Excluded Items are dynamically omitted from the client-facing document whenever not applicable or not requested.

---

## 7. Quotation Engine, Templates Studio, Live Editor & PDF Workflow

### A. Quotation Templates Gallery & Brand Customizer (`/w/[slug]/templates`)
- **Full-Screen Gallery with Category Locking**:
  - Offers **200 modern A4 quotation designs** (**100 Product-Based** + **100 Service-Based**) loaded in smooth infinite-scroll batches with instant single-fetch live company data rendering.
  - Automatically locks service templates for product companies (and vice-versa) to prevent format mismatches.
  - Clicking a card activates it immediately (pinning the active template first on return visits).
- **Brand & Template Settings Studio**:
  - **Color Palettes & Custom Hex Tokens**: 10 curated palettes (Obsidian, Indigo, Emerald, Oceanic, Amber, Rose, Violet, Navy, Gold Luxe, Crimson) plus custom primary, accent, surface, text, and border colors.
  - **Fixed-Box Brand Assets**: Company logo upload (with fixed aspect-safe bounding box, alignment, and size slider), **Authorized Signatory E-Sign upload** (rendered cleanly above the Authorized Signatory block), and **Background Watermark** (company logo or text watermark with adjustable opacity, angle, and size).
  - **Editable Document Defaults**: Header title/subtitle, default tax settings, customizable Terms & Conditions, and optional toggleable commercial sections (e.g., Product Warranty, Delivery & Dispatch, Bank Details) while protecting core structural tables so AI chat updates always work reliably.
  - **Local Draft Buffering**: Instant live A4 preview updates on the client with section highlight & smooth scroll-into-view; API writes happen only on asset upload or clicking **Save Changes**.

### B. End-to-End Quotation Creation, Live Editing & PDF Generation Workflow

```mermaid
stateDiagram-v2
    [*] --> PartialIntake: Missing quantities or unverified custom items
    [*] --> DraftPreviewReady: Complete items + quantities + verified prices
    PartialIntake --> DraftPreviewReady: User replies with missing quantities / price / "skip"
    DraftPreviewReady --> DraftPreviewReady: Live Click-to-Edit in Preview Modal (r1 -> r2)
    DraftPreviewReady --> DraftPreviewReady: Natural-Language Revision in Chat (r2 -> r3)
    DraftPreviewReady --> PendingApproval: User clicks Confirm & Total > Approval Threshold
    DraftPreviewReady --> PdfRendering: User clicks Confirm (Authorized / Within Threshold)
    PendingApproval --> PdfRendering: Authorized Reviewer Approves
    PendingApproval --> DraftPreviewReady: Reviewer Requests Revision
    PdfRendering --> PdfReady: Supervised Offline Headless Chromium Render
    PdfReady --> DraftPreviewReady: Further Edit / New Revision (V1 -> V2)
```

### Key Quotation Capabilities
1. **Multi-Quote Isolation Inside One Conversation**:
   - A user can generate **Quotation A** (e.g., 10 items for Buyer 1), then ask in the very same chat for **Quotation B** (1 item for Buyer 2). Quotation B gets its own independent review, revision history, and PDF while Quotation A remains downloadable in its exact original state further up in the thread.
2. **Microsoft Word-Style Live Document Preview Editor**:
   - Clicking **Open** on the clean in-chat Draft Preview Card opens a fitted modal with a fixed header, scrollable A4 live preview, and fixed footer (`Confirm & Generate PDF`).
   - Clicking **Edit** unlocks every field directly inside the live formatted document—buyer company, billing/shipping addresses, contact details, line descriptions, quantities, unit prices, discounts, tax, freight, custom extra sections, and terms—with real-time total recalculation.
3. **Natural-Language Chat Revisions**:
   - Even while a draft is in preview (or after V1 PDF is generated), the user can type *"apply 10% discount and 18% GST"*, *"change company name to Sunrise Pvt. Ltd."*, *"add shipping address Plot 45..."*, or *"remove item 2"* — ProxiPilot applies the exact delta, re-numbers lines cleanly (`1, 2, 3...`), increments the revision (`r1 → r2`), and updates the preview immediately.
4. **Fast Offline Chromium PDF Rendering & Download**:
   - Clicking **Confirm** closes the modal immediately, renders a print-accurate A4 PDF via a supervised headless Playwright Chromium pool (with bundled fonts, offline network isolation, and SHA-256 singleflight caching), and updates the chat card live to **Download Quotation PDF** without requiring a page refresh.
5. **Version Comparison, Notes & Linked Documents**:
   - Supports revision diff comparison (`compareVersions`), internal reviewer notes, and attaching linked client PO/reference documents.

---

## 8. Spend Governance, Approval Routing & Separation of Duties

For organizations requiring financial oversight before high-value quotes leave the company:
- **Automated Spend-Limit Routing**: In **Tax & GST / Commercial Governance**, Admins/Owners can enable `Require Manager Approval` or set an `Approval Threshold Amount` (e.g., `₹50,000`). Any quotation exceeding that value is automatically placed in `pending_approval`.
- **Separation of Duties (`enforceSeparationOfDuties`)**: When enabled, the user who generated or requested approval on a quotation draft is **mathematically blocked from approving their own quote**—another authorized Admin or Owner must review and record `approved`, `rejected`, or `revision_requested` with an audit note.

---

## 9. Smart Scheduling, Proactive PO/Chat Milestone Detection & Reminders

ProxiPilot includes a unified **Schedule Center (`/w/[slug]/schedule`)**, **Chat Scheduling Orchestrator**, and **Right-Panel Upcoming Reminders Inspector** synchronized across tabs, devices, and background workers.

### The 4 Scheduling Product Rules
1. **Act Immediately on Direct Instructions**: *"Remind me tomorrow at 11 AM to follow up on Sunrise quote"* saves a durable entry immediately in the user's local timezone (`Asia/Kolkata` default, configurable), shows the exact date/time receipt in chat, and offers **View**, **Edit**, or **Undo**.
2. **Propose Before Acting on Inferences**: If ProxiPilot detects a useful delivery deadline or dispatch commitment inside a conversation or an uploaded client PO/RFQ, it creates a **Pending Proposal Card** (*Accept / Edit / Dismiss*). Proposals never block calendar slots or fire alarms until accepted.
3. **Ask Only for the Smallest Missing Detail**: Retains all supplied context and asks a single focused question only if the date/time or target event is genuinely ambiguous.
4. **Truthful Scope & Privacy**: Supports both **Private (`private`)** personal reminders and **Workspace-Shared (`workspace_shared`)** team dispatch/sales schedules.

### Supported Event Kinds, Icons & Operations
- **Event Categories & Dedicated Visual Icons**: `Meeting` (Google Meet, Zoom, Microsoft Teams, Phone Call, In-Person), `Dispatch & Shipping`, `Warehouse Check`, `RFQ / Quote Review`, `Audit`, `Deadline`, `Follow-Up`, and `Reminder`.
- **Recurrence & Conflict Intelligence**: Full `RRULE` recurring series support with scoped edits (`single occurrence`, `this and future`, `entire series`), free-slot discovery (`find_free_time`), overlap conflict warnings, and in-app alarm notifications with **Snooze** and **Dismiss**.

---

## 10. Team Roles (RBAC), Chat Privacy, Security & Audit Compliance

ProxiPilot enforces **31 fine-grained capabilities** across three workspace roles:

| Capability Area | Member (Sales / Support Rep) | Admin | Owner |
| :--- | :--- | :--- | :--- |
| **AI Chat, RFQ Processing & Quote Drafting** | Yes (in own isolated threads) | Yes | Yes |
| **Personal Schedule & Reminders** | Yes (`schedules.manage_own`) | Yes + Shared Schedules | Yes + Shared Schedules |
| **View Teammates' Conversations** | **No** (strict member chat privacy) | **Read-Only Audit Mode** (`conversations.view_all`) | **Read-Only Audit Mode** |
| **Approve High-Value Quotations** | No | Yes (`quotes.approve`) | Yes (`quotes.approve`) |
| **Knowledge & Catalog Upload / Publish / Rollback** | Locked (Read/Query only) | Full Access | Full Access |
| **View Internal-Only Cost & Margin Sheets** | No (`buyer` projection only) | Yes (`internal` projection) | Yes (`internal` projection) |
| **Tax & GST, Integrations, Usage & Billing** | Locked | Full Access | Full Access |
| **Invite / Remove Members** | No | Invite/Remove `Member` role | Manage all roles + **Transfer Ownership** + **Delete Workspace** |

### Security & Audit Highlights
- **Read-Only Admin Supervision**: Admins and Owners can inspect a team member's conversation thread for quality and compliance auditing, but the server blocks sending messages into another user's thread (`thread_read_only`), preserving clear attribution.
- **Personal Security & 2FA**: Users manage password resets, Two-Factor Authentication (2FA), and active login sessions from **Settings → Security & Login**.
- **Immutable Audit Ledger**: Every critical action—file uploads, catalog publications, generation rollbacks, quote approvals, tax/governance edits, template saves, and membership/role mutations—is recorded with actor, timestamp, request ID, and redacted metadata.

---

## 11. Integrations Hub & External Ecosystem

From **Integrations (`/w/[slug]/integrations`)**, Admins and Owners can connect workspace workflows with external business tools across two groups plus custom endpoints:
- **Sales & Marketing Tools**: `HubSpot`, `Mailchimp`, `Klaviyo`
- **Communication & Collaboration Tools**: `Slack`, `Microsoft Teams`, `Google Workspace`, `Zoom`, `Notion`, `Trello`
- **Custom Connectors & Webhooks**: Custom outbound webhook URLs and enterprise ERP / CRM API adapters.

---

## 12. Enterprise High-Concurrency & Reliability Architecture

ProxiPilot's backend (`NestJS` + `Fastify` + `Drizzle ORM` + `PostgreSQL` + `pgvector` + `Redis` + `BullMQ` + `Playwright`) is engineered to sustain **10,000+ concurrent users** safely across horizontally scaled API and worker nodes:

1. **Concurrency & Race-Condition Elimination**:
   - **Database Idempotency Ledger**: Atomic `INSERT ... ON CONFLICT DO NOTHING` on `conversation_idempotency_keys` prevents duplicate thread/turn creation under rapid retries or network drops.
   - **Per-Thread Serialization**: Combines in-process `KeyedMutex` queues with distributed Redis `SET NX PX` locks (released via atomic Lua compare-and-delete) and automatic thread-state refresh on contention so simultaneous messages on the same thread never lose memory or overwrite quotation revisions.
   - **Atomic Storage & Multi-Replica Rate Limiting**: Atomic temp-write-and-rename storage operations and distributed `HybridRedisThrottlerStorage` (Lua `INCR + PEXPIRE` with automatic bounded-LRU fallback).
2. **Database & Storage Protection**:
   - Enforces PostgreSQL `statement_timeout (20s)`, `lock_timeout (6s)`, and `query_timeout (25s)` with automatic jittered retries on transient connection drops, deadlocks (`40P01`), serialization conflicts (`40001`), and lock timeouts (`55P03`).
   - **Thundering-Herd Coalescing (`SingleflightMap`)**: Concurrent requests for the same workspace knowledge profile or revision fingerprint coalesce into **1** database query and cache across L1 in-memory LRU and L2 Redis (with cross-replica invalidation on catalog updates).
   - **Adaptive Transactional Outbox Relay**: Exponentially backs off when idle (`250ms` active → `15s` idle) and dispatches BullMQ jobs in parallel with single bulk SQL `UPDATE` statements.
3. **Third-Party AI & Rendering Resilience**:
   - Isolated `AsyncSemaphore` bulkheads and `CircuitBreaker`s separate live chat completions (`32` concurrent) from background embedding workloads (`24` concurrent) and Playwright PDF rendering (`4` concurrent per node + SHA-256 HTML singleflight cache).
   - Honors OpenAI `Retry-After` / `retry-after-ms` headers with full-jitter exponential backoff and L1 + L2 Redis embedding caching to minimize latency and API spend.
4. **HTTP & Streaming Hardening**:
   - Fastify slow-loris protection (`requestTimeout: 90s`, `maxRequestsPerSocket: 1,000`), payload compression thresholding (`>= 1 KB`), and unlimited-listener resumable SSE event streaming (`conversation_turn_events` sequence log + `EventEmitter` bus).
