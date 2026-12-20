import type { IncomingMessage } from "node:http";

export type UserStatus = "active" | "locked" | "disabled";

export interface Facility {
  id: string;
  name: string;
  timezone: string;
}

export interface ManagedUser {
  id: string;
  username: string;
  role: string;
  status: UserStatus;
  mustChangePassword: boolean;
  recoveryEmail: string | null;
  passwordResetRequired: boolean;
}

export interface SessionUser {
  id: string;
  username: string;
  role: string;
  permissions: string[];
  facility: Facility;
  mustChangePassword: boolean;
}

export interface IdentityRequest extends IncomingMessage {
  ip?: string;
  identity?: SessionUser;
}
