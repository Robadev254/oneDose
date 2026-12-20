import { Module } from "@nestjs/common";
import { DatabaseModule } from "../../common/database.module.js";
import { IdentityModule } from "../identity/identity.module.js";
import { BillingGuard } from "./billing-access.js";
import { BillingController } from "./billing.controller.js";
import { BillingInvoicesService } from "./billing-invoices.service.js";
import { BillingLedgerService } from "./billing-ledger.service.js";

@Module({
  imports: [DatabaseModule, IdentityModule],
  controllers: [BillingController],
  providers: [BillingGuard, BillingInvoicesService, BillingLedgerService],
})
export class BillingModule {}
