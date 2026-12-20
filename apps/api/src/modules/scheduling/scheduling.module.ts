import { Module } from "@nestjs/common";
import { DatabaseModule } from "../../common/database.module.js";
import { IdentityModule } from "../identity/identity.module.js";
import { SchedulingController, SchedulingGuard } from "./scheduling.controller.js";
import { SchedulingService } from "./scheduling.service.js";

@Module({
  imports: [DatabaseModule, IdentityModule],
  controllers: [SchedulingController],
  providers: [SchedulingService, SchedulingGuard],
})
export class SchedulingModule {}
