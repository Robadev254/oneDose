import type { IncomingMessage, ServerResponse } from "node:http";
import { Injectable, ForbiddenException, UnauthorizedException } from "@nestjs/common";
import type { CanActivate, ExecutionContext } from "@nestjs/common";
import { AuthService } from "./auth.service.js";
import type { IdentityRequest } from "./identity.types.js";
import { allowedWebOrigins } from "../../common/api-config.js";

const isProduction = () => process.env.NODE_ENV === "production";
const sessionCookieName = () => isProduction() ? "__Host-onedose_session" : "onedose_session";

export function readSessionCookie(request: IncomingMessage): string | undefined {
  const cookieName = sessionCookieName();
  const parts = request.headers.cookie?.split(";").map((part) => part.trim()) ?? [];
  const sessions = parts.filter((part) => part.startsWith(`${cookieName}=`));
  if (sessions.length !== 1) return undefined;
  const token = sessions[0]?.slice(cookieName.length + 1);
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined;
}

export function setSessionCookie(response: ServerResponse, token = ""): void {
  const scope = isProduction() ? "Path=/; Secure" : "Path=/api/v1";
  response.setHeader("Set-Cookie",
    `${sessionCookieName()}=${token}; ${scope}; HttpOnly; SameSite=Strict; Max-Age=${token ? 28800 : 0}`,
  );
}

export function signedIn(request: IdentityRequest) {
  if (!request.identity) throw new UnauthorizedException("Sign in to continue.");
  return request.identity;
}

@Injectable()
export class IdentityMutationGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const request = http.getRequest<IncomingMessage>();
    http.getResponse<ServerResponse>().setHeader("Cache-Control", "no-store");
    const origin = request.headers.origin;
    if (request.headers["x-onedose-request"] !== "1"
      || (!origin && isProduction()) || (origin && !allowedWebOrigins().includes(origin))) {
      throw new ForbiddenException("This request is not allowed from this site.");
    }
    return true;
  }
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    http.getResponse<ServerResponse>().setHeader("Cache-Control", "no-store");
    const request = http.getRequest<IdentityRequest>();
    request.identity = await this.auth.session(readSessionCookie(request));
    return true;
  }
}

@Injectable()
export class IdentityAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const user = signedIn(context.switchToHttp().getRequest<IdentityRequest>());
    if (user.mustChangePassword) throw new ForbiddenException("Change your temporary password to continue.");
    if (user.role !== "admin" || !user.permissions.includes("admin")) {
      throw new ForbiddenException("Administrator access is required.");
    }
    return true;
  }
}
