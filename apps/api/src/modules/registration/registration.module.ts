import { Module } from "@nestjs/common";
import { DatabaseModule } from "../../common/database.module.js";
import { IdentityModule } from "../identity/identity.module.js";
import { RegistrationController, RegistrationGuard } from "./registration.controller.js";
import { RegistrationService } from "./registration.service.js";

@Module({
  imports: [DatabaseModule, IdentityModule],
  controllers: [RegistrationController],
  providers: [RegistrationService, RegistrationGuard],
})
export class RegistrationModule {}
