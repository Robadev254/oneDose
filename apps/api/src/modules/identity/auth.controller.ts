import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { ServerResponse } from "node:http";
import { AuthService } from "./auth.service.js";
import { PasswordRecoveryService } from "./password-recovery.service.js";
import type { IdentityRequest } from "./identity.types.js";
import { IdentityMutationGuard, readSessionCookie, SessionGuard, setSessionCookie, signedIn } from "./auth.http.js";
import { bodyObject, existingPassword, newPassword, recoveryEmail, textField } from "./identity.validation.js";

const clientAddress = (request: IdentityRequest) => request.ip ?? request.socket.remoteAddress ?? "unknown";

@ApiTags("Authentication")
@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly recovery: PasswordRecoveryService) {}

  @Post("login")
  @HttpCode(200)
  @UseGuards(IdentityMutationGuard)
  async login(@Body() data: unknown, @Req() req: IdentityRequest, @Res({ passthrough: true }) res: ServerResponse) {
    const body = bodyObject(data, ["username", "password"]);
    const result = await this.auth.login(
      textField(body.username, "Username", 1, 128),
      existingPassword(body.password),
      clientAddress(req),
    );
    setSessionCookie(res, result.token);
    return result.user;
  }

  @Post("password/reset-request")
  @HttpCode(204)
  @UseGuards(IdentityMutationGuard)
  async requestReset(@Body() data: unknown, @Req() req: IdentityRequest) {
    const { email } = bodyObject(data, ["email"]);
    await this.recovery.request(recoveryEmail(email), clientAddress(req));
  }

  @Post("password/reset")
  @HttpCode(204)
  @UseGuards(IdentityMutationGuard)
  async reset(@Body() data: unknown, @Req() req: IdentityRequest, @Res({ passthrough: true }) res: ServerResponse) {
    const body = bodyObject(data, ["token", "newPassword"]);
    await this.recovery.reset(textField(body.token, "Reset link", 1, 128), newPassword(body.newPassword), clientAddress(req));
    setSessionCookie(res);
  }

  @Get("me")
  @UseGuards(SessionGuard)
  me(@Req() req: IdentityRequest) {
    return signedIn(req);
  }

  @Post("logout")
  @HttpCode(204)
  @UseGuards(IdentityMutationGuard)
  async logout(@Req() req: IdentityRequest, @Res({ passthrough: true }) res: ServerResponse) {
    await this.auth.logout(readSessionCookie(req));
    setSessionCookie(res);
  }

  @Post("password")
  @HttpCode(204)
  @UseGuards(IdentityMutationGuard, SessionGuard)
  async changePassword(@Body() data: unknown, @Req() req: IdentityRequest, @Res({ passthrough: true }) res: ServerResponse) {
    const body = bodyObject(data, ["currentPassword", "newPassword"]);
    await this.auth.changePassword(
      signedIn(req), existingPassword(body.currentPassword), newPassword(body.newPassword),
      readSessionCookie(req) ?? "",
    );
    setSessionCookie(res);
  }
}
