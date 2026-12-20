import { canReportTechnicalIssue, modules, roles } from "@onedose/shared";
import type { Module } from "@onedose/shared";
import { useQuery } from "@tanstack/react-query";
import { ApiError, requestApi } from "./api";

export interface Facility {
  id: string;
  name: string;
  timezone: string;
}

export interface SessionUser {
  id: string;
  username: string;
  role: string;
  permissions: string[];
  facility: Facility;
  mustChangePassword: boolean;
}

export interface StaffAccount {
  id: string;
  username: string;
  role: string;
  status: "active" | "locked" | "disabled";
  mustChangePassword: boolean;
  recoveryEmail: string | null;
  passwordResetRequired: boolean;
}

export interface StaffRole {
  code: string;
  name: string;
  permissions: string[];
}

export interface AuditEntry {
  id: string;
  at: string;
  action: string;
  entity: string;
  entityId: string | null;
  userId?: string | null;
  patientId?: string | null;
  username: string | null;
  deletionReason: string | null;
  deletionUsername: string | null;
}

export const sessionKey = ["auth", "session"] as const;
export const identityKey = ["identity"] as const;
export const pageSize = 25;

export const roleTitle = (code: string) => Object.hasOwn(roles, code) ? roles[code as keyof typeof roles] : code;

export async function getSession(signal: AbortSignal): Promise<SessionUser | null> {
  try {
    return await requestApi<SessionUser>("auth/me", { signal });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

export function visibleModules(user: SessionUser): readonly Module[] {
  return modules.filter((module) => module.id === "tech-services" ? canReportTechnicalIssue(user.role)
    : user.permissions.includes(module.id)
    && (module.id !== "admin" || user.role === "admin")
    && (module.id !== "tasks" || ["doctor","nurse"].includes(user.role)));
}

export function useRoles(scope: string[]) {
  return useQuery({
    queryKey: [...scope, "roles"],
    queryFn: ({ signal }) => requestApi<StaffRole[]>("identity/roles", { signal }),
  });
}
