import { ForbiddenException, Injectable } from "@nestjs/common";
import type { CanActivate, ExecutionContext } from "@nestjs/common";
import { signedIn } from "../identity/auth.http.js";
import type { IdentityRequest } from "../identity/identity.types.js";

@Injectable()
export class EhrGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const actor = signedIn(context.switchToHttp().getRequest<IdentityRequest>());
    if (actor.mustChangePassword) throw new ForbiddenException("Change your temporary password to continue.");
    if (!["doctor", "nurse"].includes(actor.role) || !actor.permissions.includes("ehr")) {
      throw new ForbiddenException("Clinical EHR access is required.");
    }
    return true;
  }
}
