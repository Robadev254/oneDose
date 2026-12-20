import { Body, Controller, Get, Param, Patch, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { IdentityMutationGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { pageOffset, textField, uuid } from "../identity/identity.validation.js";
import { PharmacyGuard } from "./pharmacy.http.js";
import { PharmacyReviewService } from "./pharmacy-review.service.js";
import { pharmacyFilter, pharmacyReviewInput } from "./pharmacy-review.validation.js";

@ApiTags("Pharmacy")
@Controller("pharmacy/prescriptions")
@UseGuards(SessionGuard, PharmacyGuard)
export class PharmacyReviewController {
  constructor(private readonly pharmacy: PharmacyReviewService) {}

  @Get()
  prescriptions(@Req() req: IdentityRequest, @Query("status") status: unknown, @Query("query") query: unknown, @Query("page") page: unknown) {
    const search = query === undefined ? "" : textField(query, "Search", 0, 128).trim();
    return this.pharmacy.prescriptions(signedIn(req), pharmacyFilter(status), search, pageOffset(page));
  }

  @Get(":id")
  detail(@Req() req: IdentityRequest, @Param("id") id: string) {
    return this.pharmacy.detail(signedIn(req), uuid(id, "Prescription"));
  }

  @Patch(":id")
  @UseGuards(IdentityMutationGuard)
  review(@Req() req: IdentityRequest, @Param("id") id: string, @Body() body: unknown) {
    return this.pharmacy.review(signedIn(req), uuid(id, "Prescription"), pharmacyReviewInput(body));
  }
}
