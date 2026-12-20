import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { AdminService } from "./admin.service.js";
import { IdentityAdminGuard, IdentityMutationGuard, SessionGuard, signedIn } from "./auth.http.js";
import type { IdentityRequest } from "./identity.types.js";
import { bodyObject, newPassword, pageOffset, recoveryEmail, textField, uuid } from "./identity.validation.js";
import { normalizeUsername } from "./password.js";

@ApiTags("Administration")
@Controller("identity")
@UseGuards(SessionGuard, IdentityAdminGuard)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get("users")
  users(@Req() req: IdentityRequest, @Query("query") query: unknown, @Query("page") page: unknown) {
    return this.admin.users(signedIn(req), query === undefined ? "" : textField(query, "Search", 0, 128), pageOffset(page));
  }

  @Post("users")
  @UseGuards(IdentityMutationGuard)
  create(@Req() req: IdentityRequest, @Body() data: unknown) {
    const body = bodyObject(data, ["username", "role", "password", "recoveryEmail"]);
    const username = normalizeUsername(textField(body.username, "Username", 3, 64));
    if (!username) throw new BadRequestException("Enter a valid username using letters, numbers, dots, dashes, underscores or @.");
    return this.admin.addUser(signedIn(req), username, textField(body.role, "Role", 1, 64), newPassword(body.password),
      body.recoveryEmail === undefined ? null : recoveryEmail(body.recoveryEmail));
  }

  @Patch("users/:id")
  @UseGuards(IdentityMutationGuard)
  edit(@Req() req: IdentityRequest, @Param("id") id: string, @Body() data: unknown) {
    const body = bodyObject(data, ["role", "status", "password", "recoveryEmail"]);
    if (Object.keys(body).length === 0) throw new BadRequestException("Provide at least one change.");
    const { status } = body;
    if (status !== undefined && status !== "active" && status !== "locked" && status !== "disabled") {
      throw new BadRequestException("Status must be active, locked or disabled.");
    }
    return this.admin.editUser(signedIn(req), uuid(id, "Staff account"), {
      role: body.role === undefined ? undefined : textField(body.role, "Role", 1, 64),
      status,
      password: body.password === undefined ? undefined : newPassword(body.password),
      recoveryEmail: body.recoveryEmail === undefined || body.recoveryEmail === null
        ? body.recoveryEmail : recoveryEmail(body.recoveryEmail),
    });
  }

  @Delete("users/:id")
  @HttpCode(204)
  @UseGuards(IdentityMutationGuard)
  delete(@Req() req: IdentityRequest, @Param("id") id: string, @Body() data: unknown) {
    const body = bodyObject(data, ["reason"]);
    const reason = textField(typeof body.reason === "string" ? body.reason.trim() : body.reason, "Deletion reason", 1, 500);
    if (/[\u0000\uD800-\uDFFF]/u.test(reason)) throw new BadRequestException("Enter a valid deletion reason.");
    return this.admin.deleteUser(signedIn(req), uuid(id, "Staff account"), reason);
  }

  @Get("roles")
  roles() {
    return this.admin.roles();
  }

  @Get("facility")
  facility(@Req() req: IdentityRequest) {
    return signedIn(req).facility;
  }

  @Patch("facility")
  @UseGuards(IdentityMutationGuard)
  updateFacility(@Req() req: IdentityRequest, @Body() data: unknown) {
    const body = bodyObject(data, ["name", "timezone"]);
    const name = textField(body.name, "Facility name", 1, 150).trim();
    const timezone = textField(body.timezone, "Timezone", 1, 100).trim();
    if (!name) throw new BadRequestException("Enter a facility name.");
    try {
      if (!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(timezone)) throw new Error("Invalid timezone");
      new Intl.DateTimeFormat("en", { timeZone: timezone });
    } catch {
      throw new BadRequestException("Choose a valid timezone, such as Africa/Nairobi.");
    }
    return this.admin.updateFacility(signedIn(req), name, timezone);
  }

  @Get("audit")
  audit(@Req() req: IdentityRequest, @Query("page") page: unknown, @Query("userId") user: unknown, @Query("patientId") patient: unknown) {
    return this.admin.audit(
      signedIn(req), user === undefined ? null : uuid(user, "User"),
      patient === undefined ? null : uuid(patient, "Patient"), pageOffset(page),
    );
  }
}
