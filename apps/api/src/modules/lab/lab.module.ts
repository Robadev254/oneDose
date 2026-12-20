import { Module } from "@nestjs/common";
import { DatabaseModule } from "../../common/database.module.js";
import { DiagnosticsWorklistModule } from "../diagnostics/diagnostics-worklist.module.js";
import { LabService } from "../diagnostics/lab.service.js";
import { IdentityModule } from "../identity/identity.module.js";
import { LabController } from "./lab.controller.js";

@Module({
  imports: [DatabaseModule, DiagnosticsWorklistModule, IdentityModule],
  controllers: [LabController],
  providers: [LabService],
  exports: [LabService],
})
export class LabModule {}
