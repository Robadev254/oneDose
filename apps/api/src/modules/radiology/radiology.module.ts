import { Module } from "@nestjs/common";
import { DatabaseModule } from "../../common/database.module.js";
import { DiagnosticsWorklistModule } from "../diagnostics/diagnostics-worklist.module.js";
import { ImagingService } from "../diagnostics/imaging.service.js";
import { IdentityModule } from "../identity/identity.module.js";
import { RadiologyController } from "./radiology.controller.js";

@Module({
  imports: [DatabaseModule, DiagnosticsWorklistModule, IdentityModule],
  controllers: [RadiologyController],
  providers: [ImagingService],
})
export class RadiologyModule {}
