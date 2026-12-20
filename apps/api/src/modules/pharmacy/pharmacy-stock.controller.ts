import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { IdentityMutationGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { pageOffset, textField, uuid } from "../identity/identity.validation.js";
import { PharmacyStockService } from "./pharmacy-stock.service.js";
import { dispenseInput, stockReceiptInput } from "./pharmacy-stock.validation.js";
import { PharmacyGuard } from "./pharmacy.http.js";

function stockSearch(value: unknown): string {
  return value === undefined ? "" : textField(value, "Stock search", 0, 128).trim();
}

@ApiTags("Pharmacy stock and dispensing")
@Controller("pharmacy")
@UseGuards(SessionGuard, PharmacyGuard)
export class PharmacyStockController {
  constructor(private readonly pharmacy: PharmacyStockService) {}

  @Get("stock")
  stock(@Req() req: IdentityRequest, @Query("query") query: unknown, @Query("page") page: unknown) {
    return this.pharmacy.stock(signedIn(req), stockSearch(query), pageOffset(page));
  }

  @Get("stock/items")
  items(@Req() req: IdentityRequest, @Query("query") query: unknown, @Query("page") page: unknown) {
    return this.pharmacy.items(signedIn(req), stockSearch(query), pageOffset(page));
  }

  @Post("stock/receipts")
  @UseGuards(IdentityMutationGuard)
  receive(@Req() req: IdentityRequest, @Body() body: unknown) {
    return this.pharmacy.receive(signedIn(req), stockReceiptInput(body));
  }

  @Get("stock/batches/:id/movements")
  movements(@Req() req: IdentityRequest, @Param("id") id: string, @Query("page") page: unknown) {
    return this.pharmacy.movements(signedIn(req), uuid(id, "Batch").toLowerCase(), pageOffset(page));
  }

  @Get("prescriptions/:id/batches")
  eligibleBatches(@Req() req: IdentityRequest, @Param("id") id: string) {
    return this.pharmacy.eligibleBatches(signedIn(req), uuid(id, "Prescription").toLowerCase());
  }

  @Get("prescriptions/:id/dispenses")
  dispenses(@Req() req: IdentityRequest, @Param("id") id: string) {
    return this.pharmacy.dispenses(signedIn(req), uuid(id, "Prescription").toLowerCase());
  }

  @Post("prescriptions/:id/dispenses")
  @UseGuards(IdentityMutationGuard)
  dispense(@Req() req: IdentityRequest, @Param("id") id: string, @Body() body: unknown) {
    return this.pharmacy.dispense(signedIn(req), uuid(id, "Prescription").toLowerCase(), dispenseInput(body));
  }
}
