import { Module } from "@nestjs/common";
import { DatabaseModule } from "../../common/database.module.js";
import { DiagnosticsWorklistService } from "./diagnostics-worklist.service.js";

@Module({
  imports: [DatabaseModule],
  providers: [DiagnosticsWorklistService],
  exports: [DiagnosticsWorklistService],
})
export class DiagnosticsWorklistModule {}
