/** The authenticated principal for one request. Never contains secrets. */
export interface AuthContext {
  sessionId: string;
  userId: string;
  issuer: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  remember: boolean;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
}
