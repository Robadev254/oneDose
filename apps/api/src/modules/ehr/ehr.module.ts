import { Module } from "@nestjs/common";
import { DatabaseModule } from "../../common/database.module.js";
import { IdentityModule } from "../identity/identity.module.js";
import { EhrCoreController } from "./ehr-core.controller.js";
import { EhrCoreService } from "./ehr-core.service.js";
import { EhrOrdersController } from "./ehr-orders.controller.js";
import { EhrOrdersService } from "./ehr-orders.service.js";
import { LabModule } from "../lab/lab.module.js";
import { DiagnosticReviewService } from "../diagnostics/diagnostic-review.service.js";
import { EhrDiagnosticReviewController } from "./ehr-diagnostic-review.controller.js";
import { EhrGuard } from "./ehr.http.js";

@Module({
  imports: [DatabaseModule, IdentityModule, LabModule],
  controllers: [EhrCoreController, EhrOrdersController, EhrDiagnosticReviewController],
  providers: [EhrCoreService, EhrOrdersService, EhrGuard, DiagnosticReviewService],
})
export class EhrModule {}
