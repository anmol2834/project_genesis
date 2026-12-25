import type { paths } from "@/lib/api/generated/schema";

export type HealthLiveResponse =
  paths["/health"]["get"]["responses"][200]["content"]["application/json"];

export type WorkspaceRole = "owner" | "admin" | "member";
export type WorkspaceCapability =
  | "workspace.read"
  | "workspace.update"
  | "workspace.delete"
  | "members.read"
  | "members.manage"
  | "invitations.read"
  | "invitations.manage"
  | "ownership.transfer"
  | "audit.read"
  | "diagnostics.read"
  | "diagnostics.run"
  | "knowledge.read"
  | "knowledge.read_internal"
  | "knowledge.manage"
  | "knowledge.import"
  | "knowledge.publish"
  | "stock.verify"
  | "quotes.review"
  | "quotes.generate_draft"
  | "quotes.approve"
  | "tax.manage"
  | "integrations.manage"
  | "usage.read"
  | "billing.read"
  | "billing.manage"
  | "conversations.view_all"
  | "schedules.read"
  | "schedules.manage_own"
  | "schedules.manage_shared";

export interface SessionUser {
  id: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
}

export interface AuthSessionResponse {
  authenticated: boolean;
  oidcEnabled: boolean;
  user: SessionUser | null;
  csrfToken?: string;
  session?: { remember: boolean; idleExpiresAt: string; absoluteExpiresAt: string };
}

export interface AuthConfigResponse {
  oidcEnabled: boolean;
  googleEnabled: boolean;
  signupEnabled: boolean;
  /** Email + password on our own pages (Cognito user pool behind the API). */
  passwordEnabled: boolean;
  passwordMinLength: number;
  passwordResetUrl: string | null;
  rememberMe: { idleSeconds: number; absoluteSeconds: number };
}

/** How the organization sells; drives dashboard and knowledge content. */
export type BusinessType = "product" | "service" | "hybrid";

export interface WorkspaceSummary {
  id: string;
  slug: string;
  name: string;
  /** null only for workspaces created before business types existed. */
  businessType: BusinessType | null;
  role: WorkspaceRole;
  joinedAt: string;
}

export interface WorkspaceContext {
  workspace: {
    id: string;
    slug: string;
    name: string;
    businessType: BusinessType | null;
    createdAt: string | null;
  };
  membership: { role: WorkspaceRole; joinedAt: string | null };
  capabilities: WorkspaceCapability[];
  user: SessionUser;
}

export interface MemberView {
  userId: string;
  email: string | null;
  displayName: string | null;
  role: WorkspaceRole;
  joinedAt: string;
  isYou: boolean;
}

export type InvitationStatus = "pending" | "accepted" | "revoked" | "expired";

export interface InvitationView {
  id: string;
  email: string;
  role: "admin" | "member";
  status: InvitationStatus;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  lastSentAt: string;
  deliveryChannel: "email" | "dev_log";
}

export interface PendingInvitation {
  id: string;
  role: "admin" | "member";
  expiresAt: string;
  workspace: { name: string; slug: string };
}

export interface InvitationPreview {
  status: InvitationStatus;
  expiresAt: string;
  role: "admin" | "member" | null;
  invitedEmail: string | null;
  verifiedEmail: string | null;
  workspace: { name: string; slug: string } | null;
  callerSession: {
    signedIn: boolean;
    email: string | null;
    emailVerified: boolean;
    matchesInvitedEmail: boolean;
  };
}

export interface AuditEventView {
  id: string;
  action: string;
  actorUserId: string | null;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

export type EnqueueDiagnosticJobRequest =
  paths["/api/v1/workspaces/{workspaceId}/diagnostics/jobs"]["post"]["requestBody"]["content"]["application/json"];

export type DiagnosticJobResponse =
  paths["/api/v1/workspaces/{workspaceId}/diagnostics/jobs/{jobId}"]["get"]["responses"][200]["content"]["application/json"];

export type SealRealtimeFeedResponse =
  paths["/api/v1/workspaces/{workspaceId}/diagnostics/realtime/seal"]["post"]["responses"][200]["content"]["application/json"];

export class ApiClientError extends Error {
  readonly status: number;
  readonly payload: unknown;
  /** Stable server reason, e.g. `session_expired`, `capability_denied`. */
  readonly code: string | undefined;

  constructor(status: number, message: string, payload?: unknown) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.payload = payload;
    this.code =
      typeof payload === "object" &&
      payload !== null &&
      "code" in payload &&
      typeof (payload as { code: unknown }).code === "string"
        ? (payload as { code: string }).code
        : undefined;
  }
}

/* ---------------------------------------------------------------------------
 * CSRF: the per-session token lives only in memory (never in storage). It is
 * read from /auth/session and attached to every state-changing request.
 * ------------------------------------------------------------------------- */
let csrfTokenPromise: Promise<string | undefined> | null = null;

export function resetCsrfToken(): void {
  csrfTokenPromise = null;
}

export function primeCsrfToken(token: string | undefined): void {
  csrfTokenPromise = Promise.resolve(token);
}

async function getCsrfToken(): Promise<string | undefined> {
  if (!csrfTokenPromise) {
    csrfTokenPromise = fetchSessionStatus()
      .then((s) => s.csrfToken)
      .catch(() => {
        csrfTokenPromise = null;
        return undefined;
      });
  }
  return csrfTokenPromise;
}

const listeners = new Set<(error: ApiClientError) => void>();
/** Lets the app react globally to expired sessions or revoked access. */
export function onApiAuthError(listener: (error: ApiClientError) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getApiBasePath(): string {
  const configured = process.env.NEXT_PUBLIC_API_BASE_PATH?.trim() || "/api/v1";
  return configured.replace(/\/$/, "");
}

export function buildProxyUrl(apiPath: string): string {
  const base = getApiBasePath();
  const normalized = apiPath.startsWith("/") ? apiPath : `/${apiPath}`;
  if (normalized.startsWith("/api/v1/")) {
    return `${base}${normalized.slice("/api/v1".length)}`;
  }
  return `${base}${normalized}`;
}

async function requestJson<T>(
  apiPath: string,
  init?: RequestInit,
  retried = false,
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const method = (init?.method ?? "GET").toUpperCase();
  const mutating = !["GET", "HEAD", "OPTIONS"].includes(method);
  if (mutating) {
    const csrf = await getCsrfToken();
    if (csrf) headers.set("x-csrf-token", csrf);
  }

  const response = await fetch(buildProxyUrl(apiPath), {
    ...init,
    headers,
    credentials: "include",
    cache: "no-store",
  });

  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");
  const payload = isJson ? await response.json() : await response.text();

  if (!response.ok) {
    const message =
      typeof payload === "object" &&
      payload !== null &&
      "message" in payload &&
      typeof payload.message === "string"
        ? payload.message
        : `Request failed with status ${response.status}`;
    const error = new ApiClientError(response.status, message, payload);
    // The session rotated (e.g. re-login in another tab): refresh once.
    if (mutating && !retried && error.code === "csrf_invalid") {
      resetCsrfToken();
      return requestJson<T>(apiPath, init, true);
    }
    if (response.status === 401 || error.code === "workspace_not_found") {
      for (const listener of listeners) listener(error);
    }
    throw error;
  }

  return payload as T;
}

/**
 * Authenticated JSON/binary request for feature modules (e.g. the knowledge
 * adapter): same cookie session, in-memory CSRF token and error handling as
 * every other call. Pass a Blob body with an explicit Content-Type for raw
 * uploads.
 */
export function apiRequest<T>(apiPath: string, init?: RequestInit): Promise<T> {
  return requestJson<T>(apiPath, init);
}

/** Keep each HTTP request <= 2 MiB so managed edge proxies (4.5 MB limits) never return 413. */
const DEFAULT_UPLOAD_CHUNK_BYTES = 2 * 1024 * 1024;
const TRANSIENT_UPLOAD_STATUSES = new Set([0, 429, 502, 503, 504]);

/**
 * Binary upload using XMLHttpRequest when available so large workbooks and
 * PDFs report true byte-level progress, with automatic 2 MiB chunking,
 * transient retry, CSRF refresh, and cookie credentials.
 */
export async function apiUploadBinary(
  apiPath: string,
  body: Blob,
  options: {
    contentType?: string;
    chunkBytes?: number;
    onProgress?: (progress: { pct: number; loadedBytes: number; totalBytes: number }) => void;
  } = {},
): Promise<void> {
  const chunkBytes = Math.max(256 * 1024, options.chunkBytes ?? DEFAULT_UPLOAD_CHUNK_BYTES);
  const contentType = options.contentType || "application/octet-stream";

  const sendSlice = async (
    slice: Blob,
    extraHeaders: Record<string, string>,
    onSliceProgress: (loadedInSlice: number) => void,
    csrfRetried = false,
    transientAttempt = 0,
  ): Promise<void> => {
    if (typeof XMLHttpRequest === "undefined") {
      try {
        await requestJson(apiPath, {
          method: "PUT",
          body: slice,
          headers: { "Content-Type": contentType, ...extraHeaders },
        });
        onSliceProgress(slice.size);
        return;
      } catch (error) {
        if (
          transientAttempt < 2 &&
          ((error instanceof ApiClientError && TRANSIENT_UPLOAD_STATUSES.has(error.status)) ||
            error instanceof TypeError)
        ) {
          await new Promise((r) => setTimeout(r, 750 * (transientAttempt + 1)));
          return sendSlice(slice, extraHeaders, onSliceProgress, csrfRetried, transientAttempt + 1);
        }
        throw error;
      }
    }

    const csrf = await getCsrfToken();
    const url = buildProxyUrl(apiPath);

    let res: { status: number; bodyText: string; contentType: string };
    try {
      res = await new Promise<{ status: number; bodyText: string; contentType: string }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", url, true);
        xhr.withCredentials = true;
        xhr.setRequestHeader("Content-Type", contentType);
        for (const [key, val] of Object.entries(extraHeaders)) {
          xhr.setRequestHeader(key, val);
        }
        if (csrf) xhr.setRequestHeader("x-csrf-token", csrf);

        xhr.upload.onprogress = (event) => {
          if (!event.lengthComputable || event.total <= 0) return;
          onSliceProgress(Math.min(slice.size, Math.round((event.loaded / event.total) * slice.size)));
        };
        xhr.onload = () => {
          resolve({
            status: xhr.status,
            bodyText: xhr.responseText ?? "",
            contentType: xhr.getResponseHeader("content-type") ?? "",
          });
        };
        xhr.onerror = () => reject(new ApiClientError(0, "Network error while uploading file."));
        xhr.onabort = () => reject(new ApiClientError(0, "Upload was cancelled."));
        xhr.send(slice);
      });
    } catch (error) {
      if (transientAttempt < 2 && error instanceof ApiClientError && error.status === 0) {
        await new Promise((r) => setTimeout(r, 750 * (transientAttempt + 1)));
        return sendSlice(slice, extraHeaders, onSliceProgress, csrfRetried, transientAttempt + 1);
      }
      throw error;
    }

    if (res.status >= 200 && res.status < 300) {
      onSliceProgress(slice.size);
      return;
    }

    let payload: unknown = res.bodyText;
    if (res.contentType.includes("application/json")) {
      try {
        payload = JSON.parse(res.bodyText);
      } catch {
        /* keep raw text */
      }
    }
    const message =
      typeof payload === "object" &&
      payload !== null &&
      "message" in payload &&
      typeof (payload as { message?: unknown }).message === "string"
        ? (payload as { message: string }).message
        : `Upload failed with status ${res.status}`;
    const error = new ApiClientError(res.status, message, payload);
    if (!csrfRetried && error.code === "csrf_invalid") {
      resetCsrfToken();
      return sendSlice(slice, extraHeaders, onSliceProgress, true, transientAttempt);
    }
    if (transientAttempt < 2 && TRANSIENT_UPLOAD_STATUSES.has(res.status)) {
      await new Promise((r) => setTimeout(r, 750 * (transientAttempt + 1)));
      return sendSlice(slice, extraHeaders, onSliceProgress, csrfRetried, transientAttempt + 1);
    }
    if (res.status === 401 || error.code === "workspace_not_found") {
      for (const listener of listeners) listener(error);
    }
    throw error;
  };

  if (body.size <= chunkBytes) {
    await sendSlice(body, {}, (loaded) => {
      const total = Math.max(1, body.size);
      const pct = Math.min(100, Math.max(0, Math.round((loaded / total) * 100)));
      options.onProgress?.({ pct, loadedBytes: loaded, totalBytes: body.size });
    });
    options.onProgress?.({ pct: 100, loadedBytes: body.size, totalBytes: body.size });
    return;
  }

  const totalChunks = Math.ceil(body.size / chunkBytes);
  for (let i = 0; i < totalChunks; i += 1) {
    const start = i * chunkBytes;
    const end = Math.min(body.size, start + chunkBytes);
    const chunkBlob = body.slice(start, end);
    await sendSlice(
      chunkBlob,
      {
        "X-Upload-Chunk-Index": String(i),
        "X-Upload-Chunk-Total": String(totalChunks),
        "X-Upload-Total-Bytes": String(body.size),
      },
      (loadedInSlice) => {
        const loadedBytes = Math.min(body.size, start + loadedInSlice);
        const pct = Math.min(100, Math.max(0, Math.round((loadedBytes / body.size) * 100)));
        options.onProgress?.({ pct, loadedBytes, totalBytes: body.size });
      },
    );
  }
  options.onProgress?.({ pct: 100, loadedBytes: body.size, totalBytes: body.size });
}

export function fetchHealthStatus(): Promise<HealthLiveResponse> {
  return requestJson<HealthLiveResponse>("/health", { method: "GET" });
}

export function fetchSessionStatus(): Promise<AuthSessionResponse> {
  return requestJson<AuthSessionResponse>("/api/v1/auth/session", {
    method: "GET",
  });
}

export function fetchAuthConfig(): Promise<AuthConfigResponse> {
  const signal =
    typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(5_000)
      : undefined;
  return requestJson<AuthConfigResponse>("/api/v1/auth/config", { method: "GET", signal });
}

export async function logout(): Promise<{ providerLogoutUrl: string | null }> {
  try {
    return await requestJson<{ providerLogoutUrl: string | null }>("/api/v1/auth/logout", {
      method: "POST",
    });
  } finally {
    resetCsrfToken();
  }
}

/** Server-side login start (top-level navigation; the API redirects to the IdP). */
export function buildLoginUrl(options: {
  returnTo?: string;
  intent?: "login" | "signup";
  remember?: boolean;
  provider?: "google";
  loginHint?: string;
}): string {
  const params = new URLSearchParams();
  if (options.returnTo) params.set("returnTo", options.returnTo);
  if (options.intent === "signup") params.set("intent", "signup");
  if (options.remember) params.set("remember", "1");
  if (options.provider) params.set("provider", options.provider);
  if (options.loginHint) params.set("loginHint", options.loginHint);
  return `${buildProxyUrl("/api/v1/auth/login")}?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Email + password (proxied to the Cognito user pool; passwords are never stored
// by ProxiPilot and never kept beyond the in-flight request in the browser).
// ---------------------------------------------------------------------------

export type MfaChallenge = "totp" | "sms" | "email" | "new_password";

export type PasswordSignInResult =
  | { status: "signed_in"; redirectTo: string }
  | { status: "challenge"; challenge: MfaChallenge; delivery: string | null }
  | { status: "hosted_required" };

const passwordPath = (step: string) => `/api/v1/auth/password/${step}`;

async function postPassword<T>(step: string, body: unknown): Promise<T> {
  return requestJson<T>(passwordPath(step), { method: "POST", body: JSON.stringify(body) });
}

/** A new session was issued: drop the anonymous/previous CSRF token. */
function afterSignIn<T extends { status: string }>(result: T): T {
  if (result.status === "signed_in") resetCsrfToken();
  return result;
}

export function passwordSignUp(body: { email: string; password: string; name?: string }) {
  return postPassword<{ status: "confirmation_required"; delivery: string | null } | { status: "confirmed" }>(
    "signup",
    body,
  );
}

export function confirmSignUp(body: { email: string; code: string }) {
  return postPassword<{ status: "confirmed" }>("confirm", body);
}

export function resendSignUpCode(email: string) {
  return postPassword<{ status: "code_sent" }>("resend", { email });
}

export async function passwordSignIn(body: {
  email: string;
  password: string;
  remember?: boolean;
  returnTo?: string;
  revokeOtherSessions?: boolean;
}): Promise<PasswordSignInResult> {
  return afterSignIn(await postPassword<PasswordSignInResult>("login", body));
}

export async function answerSignInChallenge(
  body: { code: string } | { newPassword: string },
): Promise<PasswordSignInResult> {
  return afterSignIn(await postPassword<PasswordSignInResult>("challenge", body));
}

export function requestPasswordReset(email: string) {
  return postPassword<{ status: "code_sent" }>("forgot", { email });
}

export function resetPassword(body: { email: string; code: string; password: string }) {
  return postPassword<{ status: "password_reset" }>("reset", body);
}

export type MfaStartResponse =
  | {
      status: "enabled" | "already_enabled";
      mfaEnabled: true;
      methods: string[];
      preferredMethod: string | null;
    }
  | {
      status: "disabled" | "already_disabled";
      mfaEnabled: false;
      methods: string[];
    }
  | {
      status: "totp_setup";
      mfaEnabled: false;
      secretCode: string;
      otpauthUri: string;
    }
  | {
      status: "challenge_required";
      mfaEnabled: true;
      method: MfaChallenge;
      delivery: string | null;
    }
  | {
      status: "hosted_required";
      mfaEnabled: true;
    };

export type MfaConfirmResponse =
  | {
      status: "enabled";
      mfaEnabled: true;
      methods: string[];
      preferredMethod: string | null;
    }
  | {
      status: "disabled";
      mfaEnabled: false;
      methods: string[];
      preferredMethod: null;
    };

export function startMfaAction(body: {
  password: string;
  intent: "check" | "enable" | "disable";
}): Promise<MfaStartResponse> {
  return postPassword<MfaStartResponse>("mfa/start", body);
}

export function confirmMfaAction(body: { code: string }): Promise<MfaConfirmResponse> {
  return postPassword<MfaConfirmResponse>("mfa/confirm", body);
}

export function fetchMyWorkspaces(): Promise<{
  workspaces: WorkspaceSummary[];
  lastWorkspaceId: string | null;
}> {
  return requestJson("/api/v1/me/workspaces", { method: "GET" });
}

export function fetchMyInvitations(): Promise<PendingInvitation[]> {
  return requestJson("/api/v1/me/invitations", { method: "GET" });
}

export function createWorkspace(body: {
  name: string;
  slug?: string;
  idempotencyKey: string;
  businessType: BusinessType;
  displayName?: string;
}): Promise<{ workspace: WorkspaceSummary; created: boolean }> {
  return requestJson("/api/v1/workspaces", { method: "POST", body: JSON.stringify(body) });
}

export function updateWorkspace(
  workspaceId: string,
  body: { name?: string; businessType?: BusinessType },
): Promise<{ id: string; slug: string; name: string; businessType: BusinessType | null }> {
  return requestJson(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

const ws = (workspaceId: string) => `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`;

export function fetchWorkspaceMembers(workspaceId: string): Promise<MemberView[]> {
  return requestJson(`${ws(workspaceId)}/members`, { method: "GET" });
}

export function changeMemberRole(
  workspaceId: string,
  userId: string,
  role: WorkspaceRole,
): Promise<MemberView[]> {
  return requestJson(`${ws(workspaceId)}/members/${encodeURIComponent(userId)}`, {
    method: "PATCH",
    body: JSON.stringify({ role }),
  });
}

export function removeMember(workspaceId: string, userId: string): Promise<{ left: boolean }> {
  return requestJson(`${ws(workspaceId)}/members/${encodeURIComponent(userId)}`, {
    method: "DELETE",
  });
}

export function transferOwnership(workspaceId: string, userId: string): Promise<MemberView[]> {
  return requestJson(`${ws(workspaceId)}/ownership-transfer`, {
    method: "POST",
    body: JSON.stringify({ userId }),
  });
}

export interface DeleteWorkspaceResponse {
  deleted: true;
  workspaceId: string;
  slug: string;
  name: string;
  storageCleanup: {
    deletedCount: number;
    failedKeys: string[];
  };
}

export function deleteWorkspaceOrganization(
  workspaceId: string,
  confirm: string,
): Promise<DeleteWorkspaceResponse> {
  return requestJson<DeleteWorkspaceResponse>(ws(workspaceId), {
    method: "DELETE",
    body: JSON.stringify({ confirm }),
  });
}

/** The latest 100 audit events of this workspace (`audit.read`: owners and admins). */
export function fetchAuditEvents(workspaceId: string): Promise<AuditEventView[]> {
  return requestJson(`${ws(workspaceId)}/audit-events`, { method: "GET" });
}

export function fetchWorkspaceInvitations(workspaceId: string): Promise<InvitationView[]> {
  return requestJson(`${ws(workspaceId)}/invitations`, { method: "GET" });
}

export function createInvitation(
  workspaceId: string,
  body: { email: string; role: "admin" | "member" },
): Promise<{ invitation: InvitationView; delivery: "email" | "dev_log" }> {
  return requestJson(`${ws(workspaceId)}/invitations`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function resendInvitation(
  workspaceId: string,
  invitationId: string,
): Promise<{ invitation: InvitationView; delivery: "email" | "dev_log" }> {
  return requestJson(`${ws(workspaceId)}/invitations/${encodeURIComponent(invitationId)}/resend`, {
    method: "POST",
  });
}

export function revokeInvitation(workspaceId: string, invitationId: string): Promise<InvitationView> {
  return requestJson(`${ws(workspaceId)}/invitations/${encodeURIComponent(invitationId)}`, {
    method: "DELETE",
  });
}

export function previewInvitation(token: string): Promise<InvitationPreview> {
  return requestJson("/api/v1/invitations/preview", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export function acceptInvitation(
  body: { token: string } | { invitationId: string },
): Promise<{
  workspace: { id: string; slug: string; name: string };
  role: WorkspaceRole;
  alreadyAccepted: boolean;
}> {
  return requestJson("/api/v1/invitations/accept", { method: "POST", body: JSON.stringify(body) });
}

export function enqueueDiagnosticJob(
  workspaceId: string,
  body: EnqueueDiagnosticJobRequest,
): Promise<DiagnosticJobResponse> {
  return requestJson<DiagnosticJobResponse>(
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/diagnostics/jobs`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function fetchDiagnosticJobStatus(
  workspaceId: string,
  jobId: string,
): Promise<DiagnosticJobResponse> {
  return requestJson<DiagnosticJobResponse>(
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/diagnostics/jobs/${encodeURIComponent(jobId)}`,
    { method: "GET" },
  );
}

export function sealWorkspaceRealtimeFeed(
  workspaceId: string,
): Promise<SealRealtimeFeedResponse> {
  return requestJson<SealRealtimeFeedResponse>(
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/diagnostics/realtime/seal`,
    { method: "POST" },
  );
}

export function buildDiagnosticJobEventsUrl(
  workspaceId: string,
  jobId: string,
): string {
  return buildProxyUrl(
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/diagnostics/jobs/${encodeURIComponent(jobId)}/events`,
  );
}
