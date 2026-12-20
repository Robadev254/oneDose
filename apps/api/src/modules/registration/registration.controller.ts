import {
  Body, Controller, ForbiddenException, Get, HttpCode, Injectable, Param, Patch, Post, Query, Req, UseGuards,
} from "@nestjs/common";
import type { CanActivate, ExecutionContext } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { IdentityMutationGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { bodyObject, pageOffset, textField, uuid } from "../identity/identity.validation.js";
import { RegistrationService } from "./registration.service.js";
import { candidateFields, candidateInput, profileFields, profileInput, profileVersion, requiredText } from "./registration.validation.js";

@Injectable()
export class RegistrationGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const user = signedIn(context.switchToHttp().getRequest<IdentityRequest>());
    if (user.mustChangePassword) throw new ForbiddenException("Change your temporary password to continue.");
    if (!["registrar", "admin"].includes(user.role) || !user.permissions.includes("registration")) {
      throw new ForbiddenException("Registration access is required.");
    }
    return true;
  }
}

@ApiTags("Patient Registration")
@Controller("patients")
@UseGuards(SessionGuard, RegistrationGuard)
export class RegistrationController {
  constructor(private readonly registration: RegistrationService) {}

  @Get()
  directory(@Req() req: IdentityRequest, @Query("query") query: unknown, @Query("page") page: unknown) {
    const search = query === undefined ? "" : textField(query, "Search", 0, 128).trim().replace(/ +/g, " ");
    return this.registration.directory(signedIn(req), search, pageOffset(page));
  }

  @Get("payers")
  payers(@Req() req: IdentityRequest) {
    return this.registration.payers(signedIn(req));
  }

  @Get(":id")
  detail(@Req() req: IdentityRequest, @Param("id") id: string) {
    return this.registration.detail(signedIn(req), uuid(id, "Patient record"));
  }

  @Post("duplicates")
  @HttpCode(200)
  @UseGuards(IdentityMutationGuard)
  duplicates(@Req() req: IdentityRequest, @Body() data: unknown) {
    const actor = signedIn(req);
    const body = bodyObject(data, [...candidateFields, "excludePatientId"]);
    return this.registration.duplicates(
      actor,
      candidateInput(body, actor.facility.timezone),
      body.excludePatientId === undefined ? null : uuid(body.excludePatientId, "Excluded patient record"),
    );
  }

  @Post()
  @UseGuards(IdentityMutationGuard)
  register(@Req() req: IdentityRequest, @Body() data: unknown) {
    const actor = signedIn(req);
    const body = bodyObject(data, profileFields);
    return this.registration.register(actor, profileInput(body, actor.facility.timezone));
  }

  @Patch(":id")
  @UseGuards(IdentityMutationGuard)
  update(@Req() req: IdentityRequest, @Param("id") id: string, @Body() data: unknown) {
    const actor = signedIn(req);
    const body = bodyObject(data, [...profileFields, "version"]);
    return this.registration.update(
      actor, uuid(id, "Patient record"), profileVersion(body.version), profileInput(body, actor.facility.timezone),
    );
  }

  @Post(":id/merge")
  @HttpCode(200)
  @UseGuards(IdentityMutationGuard)
  merge(@Req() req: IdentityRequest, @Param("id") id: string, @Body() data: unknown) {
    const body = bodyObject(data, ["targetId", "version", "reason"]);
    return this.registration.merge(
      signedIn(req), uuid(id, "Duplicate patient record").toLowerCase(), uuid(body.targetId, "Kept patient record").toLowerCase(),
      profileVersion(body.version), requiredText(body.reason, "Merge reason", 500),
    );
  }
}
