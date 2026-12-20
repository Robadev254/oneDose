import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { IdentityMutationGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { pageOffset } from "../identity/identity.validation.js";
import { DiagnosticReviewService } from "../diagnostics/diagnostic-review.service.js";
import { choice, collectInput, diagnosticId, optionalText, reviewInput } from "../diagnostics/diagnostics.validation.js";
import { LabService } from "../diagnostics/lab.service.js";
import { EhrGuard } from "./ehr.http.js";

@ApiTags("Diagnostic result review")
@Controller("ehr")
@UseGuards(SessionGuard, EhrGuard)
export class EhrDiagnosticReviewController {
  constructor(private readonly results: DiagnosticReviewService, private readonly lab: LabService) {}

  @Get("visits/:visitId/orders/:orderId/specimens")
  specimens(@Req() req: IdentityRequest, @Param() params: Record<string, string>) {
    return this.lab.nursingCustody(signedIn(req), diagnosticId(params.visitId, "Visit"), diagnosticId(params.orderId, "Order"));
  }

  @Post("visits/:visitId/orders/:orderId/specimens")
  @UseGuards(IdentityMutationGuard)
  collect(@Req() req: IdentityRequest, @Param() params: Record<string, string>, @Body() body: unknown) {
    return this.lab.collect(signedIn(req), diagnosticId(params.orderId, "Order"), collectInput(body), diagnosticId(params.visitId, "Visit"));
  }

  @Get("result-inbox")
  inbox(@Req() req: IdentityRequest, @Query() filters: Record<string, unknown>) {
    return this.results.inbox(signedIn(req),
      choice(filters.status ?? "pending", "Review status", ["pending", "follow_up", "acknowledged", "closed", "all"]),
      optionalText(filters.query, "Search", 128) ?? "",
      choice(filters.critical ?? "false", "Critical filter", ["true", "false"]) === "true", pageOffset(filters.page));
  }

  @Patch("visits/:visitId/results/:kind/:resultId/review")
  @UseGuards(IdentityMutationGuard)
  review(@Req() req: IdentityRequest, @Param() params: Record<string, string>, @Body() body: unknown) {
    return this.results.review(signedIn(req), diagnosticId(params.visitId, "Visit"),
      choice(params.kind, "Result kind", ["lab", "imaging"]), diagnosticId(params.resultId, "Result"), reviewInput(body));
  }
}
