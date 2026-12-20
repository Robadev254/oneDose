import { Module } from "@nestjs/common";
import { DatabaseModule } from "../../common/database.module.js";
import { IdentityModule } from "../identity/identity.module.js";
import { PharmacyGuard } from "./pharmacy.http.js";
import { PharmacyReviewController } from "./pharmacy-review.controller.js";
import { PharmacyReviewService } from "./pharmacy-review.service.js";
import { PharmacyStockController } from "./pharmacy-stock.controller.js";
import { PharmacyStockService } from "./pharmacy-stock.service.js";

@Module({
  imports: [DatabaseModule, IdentityModule],
  controllers: [PharmacyReviewController, PharmacyStockController],
  providers: [PharmacyGuard, PharmacyReviewService, PharmacyStockService],
})
export class PharmacyModule {}
