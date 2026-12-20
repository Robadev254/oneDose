import { Module } from "@nestjs/common";
import { DatabaseModule } from "../../common/database.module.js";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import { AdminController } from "./admin.controller.js";
import { AdminService } from "./admin.service.js";
import { IdentityAdminGuard, IdentityMutationGuard, SessionGuard } from "./auth.http.js";
import { IdentityRate } from "./identity-rate.js";
import { PasswordRecoveryService } from "./password-recovery.service.js";
import { RecoveryMailer } from "./recovery-mailer.js";

@Module({
  imports: [DatabaseModule],
  controllers: [AuthController, AdminController],
  providers: [AuthService, AdminService, SessionGuard, IdentityAdminGuard, IdentityMutationGuard,
    IdentityRate, PasswordRecoveryService, RecoveryMailer],
  exports: [AuthService, SessionGuard, IdentityMutationGuard],
})
export class IdentityModule {}
