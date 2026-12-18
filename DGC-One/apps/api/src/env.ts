import type { Permission } from '@dgc/shared';

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  COLLAB: DurableObjectNamespace;
  ASSETS?: Fetcher;
  APP_NAME: string;
  APP_ENV: string;
  SESSION_IDLE_MINUTES: string;
  SESSION_ABSOLUTE_HOURS: string;
  ALLOWED_ORIGINS: string;
  /** Max sign-in attempts per IP per 15 minutes (default 30). */
  LOGIN_IP_LIMIT?: string;
  ENCRYPTION_KEY?: string;
  ENTRA_TENANT_ID?: string;
  ENTRA_CLIENT_ID?: string;
  ENTRA_CLIENT_SECRET?: string;
  AI_PROVIDER_API_KEY?: string;
  /** Email / text providers (Worker secrets; never stored in the database). */
  RESEND_API_KEY?: string;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  NOTIFY_WEBHOOK_SECRET?: string;
  /** Optional external malware scanner (see docs/SECURITY.md). */
  MALWARE_SCAN_WEBHOOK?: string;
  MALWARE_SCAN_SECRET?: string;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  title: string | null;
  department: string | null;
  roleId: string;
  roleKey: string;
  roleName: string;
  isSubcontractor: boolean;
  subcontractorId: string | null;
  mfaEnabled: boolean;
  photoKey: string | null;
  permissions: Set<Permission>;
}

export interface SessionInfo {
  id: string;
  mfaVerified: boolean;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    user: AuthUser;
    session: SessionInfo;
    requestId: string;
  };
};
