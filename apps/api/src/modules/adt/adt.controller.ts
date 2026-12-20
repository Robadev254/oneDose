import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { IdentityMutationGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { pageOffset } from "../identity/identity.validation.js";
import { AdmissionService } from "../inpatient/admission.service.js";
import { CustodyService } from "../inpatient/custody.service.js";
import { DischargeService } from "../inpatient/discharge.service.js";
import { InpatientReadService } from "../inpatient/inpatient-read.service.js";
import { choice, command, id, identity, optional, patientFields, text, version } from "../inpatient/inpatient.validation.js";

@ApiTags("Inpatient ADT")
@Controller("adt")
@UseGuards(SessionGuard)
export class AdtController {
  constructor(private readonly reads: InpatientReadService, private readonly admissions: AdmissionService,
    private readonly custody: CustodyService, private readonly discharge: DischargeService) {}

  @Get("board")
  board(@Req() req: IdentityRequest) { return this.reads.board(signedIn(req)); }

  @Get("staff")
  staff(@Req() req: IdentityRequest) { return this.reads.staff(signedIn(req)); }

  @Get("handoffs")
  handoffs(@Req() req: IdentityRequest, @Query("page") page: unknown) {
    return this.reads.inbox(signedIn(req), pageOffset(page));
  }

  @Get("requests")
  requests(@Req() req: IdentityRequest, @Query() filters: Record<string, unknown>) {
    return this.list(req, filters, "requests");
  }

  @Get("admissions")
  stays(@Req() req: IdentityRequest, @Query() filters: Record<string, unknown>) {
    return this.list(req, filters, "admissions");
  }

  @Get("requests/:requestId")
  request(@Req() req: IdentityRequest, @Param("requestId") key: string) {
    return this.reads.request(signedIn(req), id(key, "Admission request"));
  }

  @Get("admissions/:admissionId")
  admission(@Req() req: IdentityRequest, @Param("admissionId") key: string, @Query("page") page: unknown) {
    return this.reads.admission(signedIn(req), id(key, "Admission"), pageOffset(page));
  }

  @Post("visits/:visitId/requests")
  @UseGuards(IdentityMutationGuard)
  requestAdmission(@Req() req: IdentityRequest, @Param("visitId") key: string, @Body() value: unknown) {
    const { body, commandId } = command(value, ["wardId","reason"]);
    return this.admissions.request(signedIn(req), id(key, "Visit"), {
      wardId: id(body.wardId, "Ward"), reason: text(body.reason, "Admission reason", 1000),
    }, commandId);
  }

  @Post("requests/:requestId/reserve")
  @UseGuards(IdentityMutationGuard)
  reserve(@Req() req: IdentityRequest, @Param("requestId") key: string, @Body() value: unknown) {
    const { body, commandId } = command(value, ["bedId","revision"]);
    return this.admissions.reserve(signedIn(req), id(key, "Admission request"), {
      bedId: id(body.bedId, "Bed"), revision: version(body.revision),
    }, commandId);
  }

  @Post("requests/:requestId/state")
  @UseGuards(IdentityMutationGuard)
  requestState(@Req() req: IdentityRequest, @Param("requestId") key: string, @Body() value: unknown) {
    const { body, commandId } = command(value, ["action","bedId","reason"]);
    const action = choice(body.action, "Action", ["release","cancel"]);
    return this.admissions.changeRequest(signedIn(req), id(key, "Admission request"), {
      action, bedId: body.bedId == null ? null : id(body.bedId, "Reserved bed"),
      reason: action === "cancel" ? text(body.reason, "Cancellation reason", 1000) : null,
    }, commandId);
  }

  @Post("requests/:requestId/admit")
  @UseGuards(IdentityMutationGuard)
  acceptAdmission(@Req() req: IdentityRequest, @Param("requestId") key: string, @Body() value: unknown) {
    const { body, commandId } = command(value, ["bedId", ...patientFields]);
    return this.admissions.admit(signedIn(req), id(key, "Admission request"), { bedId: id(body.bedId, "Bed"), ...identity(body) }, commandId);
  }

  @Post("beds/:bedId/clean")
  @UseGuards(IdentityMutationGuard)
  clean(@Req() req: IdentityRequest, @Param("bedId") key: string, @Body() value: unknown) {
    const { body, commandId } = command(value, ["revision"]);
    return this.admissions.clean(signedIn(req), id(key, "Bed"), version(body.revision), commandId);
  }

  @Post("admissions/:admissionId/transfers")
  @UseGuards(IdentityMutationGuard)
  transfer(@Req() req: IdentityRequest, @Param("admissionId") key: string, @Body() value: unknown) {
    const { body, commandId } = command(value, ["bedId","revision","receiverId","reason"]);
    return this.custody.offerTransfer(signedIn(req), id(key, "Admission"), {
      bedId: id(body.bedId, "Destination bed"), revision: version(body.revision),
      receiverId: id(body.receiverId, "Receiving nurse"), reason: text(body.reason, "Transfer reason", 1000),
    }, commandId);
  }

  @Post("admissions/:admissionId/handoffs")
  @UseGuards(IdentityMutationGuard)
  handoff(@Req() req: IdentityRequest, @Param("admissionId") key: string, @Body() value: unknown) {
    const { body, commandId } = command(value, ["receiverId","situation","nextActions"]);
    return this.custody.offerHandoff(signedIn(req), id(key, "Admission"), {
      receiverId: id(body.receiverId, "Receiving nurse"), situation: text(body.situation, "Current situation", 1500),
      nextActions: text(body.nextActions, "Next actions", 1500),
    }, commandId);
  }

  @Post("admissions/:admissionId/custody/:kind/:offerId")
  @UseGuards(IdentityMutationGuard)
  decide(@Req() req: IdentityRequest, @Param() params: Record<string, string>, @Body() value: unknown) {
    const { body, commandId } = command(value, ["action","reason",...patientFields]);
    const action = choice(body.action, "Decision", ["accept","decline","cancel"]);
    return this.custody.decide(signedIn(req), id(params.admissionId, "Admission"), choice(params.kind, "Request type", ["transfer","handoff"]),
      id(params.offerId, "Custody request"), action === "accept" ? { action, identity: identity(body) }
        : { action, reason: text(body.reason, "Decision reason", 1000) }, commandId);
  }

  @Post("admissions/:admissionId/claim")
  @UseGuards(IdentityMutationGuard)
  claim(@Req() req: IdentityRequest, @Param("admissionId") key: string, @Body() value: unknown) {
    const { body, commandId } = command(value, ["reason",...patientFields]);
    return this.custody.claim(signedIn(req), id(key, "Admission"), { ...identity(body), reason: text(body.reason, "Claim reason", 1000) }, commandId);
  }

  @Post("admissions/:admissionId/discharges")
  @UseGuards(IdentityMutationGuard)
  signDischarge(@Req() req: IdentityRequest, @Param("admissionId") key: string, @Body() value: unknown) {
    const { body, commandId } = command(value, ["summary","followUp"]);
    return this.discharge.sign(signedIn(req), id(key, "Admission"), {
      summary: text(body.summary, "Discharge summary", 4000), followUp: text(body.followUp, "Follow-up plan", 2000),
    }, commandId);
  }

  @Post("admissions/:admissionId/discharges/:planId/withdraw")
  @UseGuards(IdentityMutationGuard)
  withdraw(@Req() req: IdentityRequest, @Param() params: Record<string, string>, @Body() value: unknown) {
    const { body, commandId } = command(value, ["reason"]);
    return this.discharge.withdraw(signedIn(req), id(params.admissionId, "Admission"), id(params.planId, "Discharge plan"),
      text(body.reason, "Withdrawal reason", 1000), commandId);
  }

  @Post("admissions/:admissionId/discharges/:planId/depart")
  @UseGuards(IdentityMutationGuard)
  depart(@Req() req: IdentityRequest, @Param() params: Record<string, string>, @Body() value: unknown) {
    const { body, commandId } = command(value, ["note",...patientFields]);
    return this.discharge.depart(signedIn(req), id(params.admissionId, "Admission"), id(params.planId, "Discharge plan"),
      { ...identity(body), note: text(body.note, "Departure record", 1000) }, commandId);
  }

  private list(req: IdentityRequest, filters: Record<string, unknown>, kind: "requests" | "admissions") {
    return this.reads.list(signedIn(req), kind, choice(filters.status ?? "active", "Status", ["active","ended","all"]),
      optional(filters.query, "Search", 128) ?? "", pageOffset(filters.page));
  }
}
