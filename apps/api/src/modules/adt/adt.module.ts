import { Module } from "@nestjs/common";
import { DatabaseModule } from "../../common/database.module.js";
import { IdentityModule } from "../identity/identity.module.js";
import { AdmissionService } from "../inpatient/admission.service.js";
import { CustodyService } from "../inpatient/custody.service.js";
import { DischargeService } from "../inpatient/discharge.service.js";
import { InpatientReadService } from "../inpatient/inpatient-read.service.js";
import { AdtController } from "./adt.controller.js";

@Module({
  imports: [DatabaseModule, IdentityModule],
  controllers: [AdtController],
  providers: [AdmissionService, CustodyService, DischargeService, InpatientReadService],
})
export class AdtModule {}
