import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { IdentityMutationGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { pageOffset } from "../identity/identity.validation.js";
import { DiagnosticsWorklistService } from "../diagnostics/diagnostics-worklist.service.js";
import { ImagingService } from "../diagnostics/imaging.service.js";
import {
  choice, diagnosticId, imagingDraftInput, optionalText, performInput, releaseInput, rescheduleInput, scheduleInput,
} from "../diagnostics/diagnostics.validation.js";

@ApiTags("Radiology")
@Controller("radiology")
@UseGuards(SessionGuard)
export class RadiologyController {
  constructor(private readonly worklist: DiagnosticsWorklistService, private readonly imaging: ImagingService) {}

  @Get("orders")
  orders(@Req() req: IdentityRequest, @Query("query") query: unknown, @Query("state") state: unknown, @Query("page") page: unknown) {
    return this.worklist.list(signedIn(req), "imaging", optionalText(query, "Search", 128) ?? "",
      choice(state ?? "active", "Order state", ["active", "complete", "all"]), pageOffset(page));
  }

  @Get("orders/:orderId")
  detail(@Req() req: IdentityRequest, @Param("orderId") id: string) {
    return this.worklist.detail(signedIn(req), "imaging", diagnosticId(id, "Order"));
  }

  @Post("orders/:orderId/studies")
  @UseGuards(IdentityMutationGuard)
  schedule(@Req() req: IdentityRequest, @Param("orderId") id: string, @Body() body: unknown) {
    return this.imaging.schedule(signedIn(req), diagnosticId(id, "Order"), scheduleInput(body));
  }

  @Patch("orders/:orderId/studies/:studyId")
  @UseGuards(IdentityMutationGuard)
  reschedule(@Req() req: IdentityRequest, @Param() params: Record<string, string>, @Body() body: unknown) {
    return this.imaging.reschedule(signedIn(req), diagnosticId(params.orderId, "Order"), diagnosticId(params.studyId, "Study"),
      rescheduleInput(body));
  }

  @Post("orders/:orderId/studies/:studyId/perform")
  @UseGuards(IdentityMutationGuard)
  perform(@Req() req: IdentityRequest, @Param() params: Record<string, string>, @Body() body: unknown) {
    return this.imaging.perform(signedIn(req), diagnosticId(params.orderId, "Order"), diagnosticId(params.studyId, "Study"),
      performInput(body));
  }

  @Post("orders/:orderId/studies/:studyId/reports")
  @UseGuards(IdentityMutationGuard)
  draft(@Req() req: IdentityRequest, @Param() params: Record<string, string>, @Body() body: unknown) {
    return this.imaging.saveDraft(signedIn(req), diagnosticId(params.orderId, "Order"), diagnosticId(params.studyId, "Study"),
      null, imagingDraftInput(body, false));
  }

  @Patch("orders/:orderId/studies/:studyId/reports/:reportId")
  @UseGuards(IdentityMutationGuard)
  edit(@Req() req: IdentityRequest, @Param() params: Record<string, string>, @Body() body: unknown) {
    return this.imaging.saveDraft(signedIn(req), diagnosticId(params.orderId, "Order"), diagnosticId(params.studyId, "Study"),
      diagnosticId(params.reportId, "Report"), imagingDraftInput(body, true));
  }

  @Post("orders/:orderId/studies/:studyId/reports/:reportId/sign")
  @UseGuards(IdentityMutationGuard)
  sign(@Req() req: IdentityRequest, @Param() params: Record<string, string>, @Body() body: unknown) {
    return this.imaging.sign(signedIn(req), diagnosticId(params.orderId, "Order"), diagnosticId(params.studyId, "Study"),
      diagnosticId(params.reportId, "Report"), releaseInput(body));
  }
}
