export interface TestIdentity {
  sub: string;
  email: string;
  emailVerified?: boolean;
  name?: string;
}
export interface OidcTestIssuer {
  issuer: string;
  clientId: string;
  clientSecret: string;
  addIdentity(identity: TestIdentity): void;
  setNext(identity: TestIdentity): void;
  denyNext(): void;
  readonly lastAuthorize: Record<string, string> | null;
  readonly cognitoEndpoint: string;
  readonly revokedTokens: number;
  cognitoCode(email: string, kind?: 'confirm' | 'reset' | 'mfa'): string | null;
  setCognitoAliasPool(enabled?: boolean): void;
  setCognitoMfa(email: string, enabled?: boolean): void;
  close(): Promise<void>;
}
export function startOidcTestIssuer(options?: {
  port?: number;
  host?: string;
  clients?: Record<string, { secret?: string }>;
}): Promise<OidcTestIssuer>;
