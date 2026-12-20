import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { IdentityMutationGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { pageOffset } from "../identity/identity.validation.js";
import { DiagnosticsWorklistService } from "../diagnostics/diagnostics-worklist.service.js";
import { LabService } from "../diagnostics/lab.service.js";
import {
  choice, collectInput, custodyInput, diagnosticId, labDraftInput, optionalText, releaseInput,
} from "../diagnostics/diagnostics.validation.js";

@ApiTags("Laboratory")
@Controller("lab")
@UseGuards(SessionGuard)
export class LabController {
  constructor(private readonly worklist: DiagnosticsWorklistService, private readonly lab: LabService) {}

  @Get("orders")
  orders(@Req() req: IdentityRequest, @Query("query") query: unknown, @Query("state") state: unknown, @Query("page") page: unknown) {
    return this.worklist.list(signedIn(req), "lab", optionalText(query, "Search", 128) ?? "",
      choice(state ?? "active", "Order state", ["active", "complete", "all"]), pageOffset(page));
  }

  @Get("orders/:orderId")
  detail(@Req() req: IdentityRequest, @Param("orderId") id: string) {
    return this.worklist.detail(signedIn(req), "lab", diagnosticId(id, "Order"));
  }

  @Get("analytes")
  analytes(@Req() req: IdentityRequest, @Query("query") query: unknown, @Query("page") page: unknown) {
    return this.worklist.analytes(signedIn(req), optionalText(query, "Search", 128) ?? "", pageOffset(page));
  }

  @Post("orders/:orderId/specimens")
  @UseGuards(IdentityMutationGuard)
  collect(@Req() req: IdentityRequest, @Param("orderId") id: string, @Body() body: unknown) {
    return this.lab.collect(signedIn(req), diagnosticId(id, "Order"), collectInput(body));
  }

  @Patch("orders/:orderId/specimens/:specimenId")
  @UseGuards(IdentityMutationGuard)
  custody(@Req() req: IdentityRequest, @Param() params: Record<string, string>, @Body() body: unknown) {
    return this.lab.custody(signedIn(req), diagnosticId(params.orderId, "Order"), diagnosticId(params.specimenId, "Specimen"), custodyInput(body));
  }

  @Post("orders/:orderId/specimens/:specimenId/results")
  @UseGuards(IdentityMutationGuard)
  draft(@Req() req: IdentityRequest, @Param() params: Record<string, string>, @Body() body: unknown) {
    return this.lab.saveDraft(signedIn(req), diagnosticId(params.orderId, "Order"), diagnosticId(params.specimenId, "Specimen"),
      null, labDraftInput(body, false));
  }

  @Patch("orders/:orderId/specimens/:specimenId/results/:resultId")
  @UseGuards(IdentityMutationGuard)
  edit(@Req() req: IdentityRequest, @Param() params: Record<string, string>, @Body() body: unknown) {
    return this.lab.saveDraft(signedIn(req), diagnosticId(params.orderId, "Order"), diagnosticId(params.specimenId, "Specimen"),
      diagnosticId(params.resultId, "Result"), labDraftInput(body, true));
  }

  @Post("orders/:orderId/specimens/:specimenId/results/:resultId/verify")
  @UseGuards(IdentityMutationGuard)
  verify(@Req() req: IdentityRequest, @Param() params: Record<string, string>, @Body() body: unknown) {
    return this.lab.verify(signedIn(req), diagnosticId(params.orderId, "Order"), diagnosticId(params.specimenId, "Specimen"),
      diagnosticId(params.resultId, "Result"), releaseInput(body));
  }
}
