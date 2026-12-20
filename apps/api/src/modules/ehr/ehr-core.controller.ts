import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { IdentityMutationGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { bodyObject, pageOffset, uuid } from "../identity/identity.validation.js";
import { EhrCoreService } from "./ehr-core.service.js";
import { allergyInput, allergyStatusInput, clinicalText, positiveRevision, soapInput, vitalsInput, worklistStatus } from "./ehr-core.validation.js";
import { EhrGuard } from "./ehr.http.js";

@ApiTags("Clinical EHR")
@Controller("ehr/visits")
@UseGuards(SessionGuard, EhrGuard)
export class EhrCoreController {
  constructor(private readonly ehr: EhrCoreService) {}

  @Get()
  visits(@Req() request: IdentityRequest, @Query("query") query: unknown, @Query("status") status: unknown, @Query("page") page: unknown) {
    const search = query === undefined ? "" : clinicalText(query, "Search", 128, false).replace(/\s+/g, " ");
    return this.ehr.visits(signedIn(request), search, worklistStatus(status), pageOffset(page));
  }

  @Get(":id")
  chart(@Req() request: IdentityRequest, @Param("id") id: string,
    @Query("notePage") notePage: unknown, @Query("vitalPage") vitalPage: unknown, @Query("historyPage") historyPage: unknown) {
    return this.ehr.chart(signedIn(request), uuid(id, "Visit"), pageOffset(notePage), pageOffset(vitalPage), pageOffset(historyPage));
  }

  @Post(":id/vitals")
  @UseGuards(IdentityMutationGuard)
  vitals(@Req() request: IdentityRequest, @Param("id") id: string, @Body() data: unknown) {
    return this.ehr.addVitals(signedIn(request), uuid(id, "Visit"), vitalsInput(data));
  }

  @Post(":id/allergies")
  @UseGuards(IdentityMutationGuard)
  addAllergy(@Req() request: IdentityRequest, @Param("id") id: string, @Body() data: unknown) {
    return this.ehr.addAllergy(signedIn(request), uuid(id, "Visit"), allergyInput(data));
  }

  @Patch(":id/allergies/:allergyId")
  @UseGuards(IdentityMutationGuard)
  changeAllergy(@Req() request: IdentityRequest, @Param("id") id: string, @Param("allergyId") allergyId: string, @Body() data: unknown) {
    const { status, reason } = allergyStatusInput(data);
    return this.ehr.changeAllergy(signedIn(request), uuid(id, "Visit"), uuid(allergyId, "Allergy"), status, reason);
  }

  @Post(":id/notes")
  @UseGuards(IdentityMutationGuard)
  createNote(@Req() request: IdentityRequest, @Param("id") id: string, @Body() data: unknown) {
    const body = bodyObject(data, ["soap"]);
    return this.ehr.createNote(signedIn(request), uuid(id, "Visit"), soapInput(body.soap));
  }

  @Patch(":id/notes/:noteId")
  @UseGuards(IdentityMutationGuard)
  editNote(@Req() request: IdentityRequest, @Param("id") id: string, @Param("noteId") noteId: string, @Body() data: unknown) {
    const body = bodyObject(data, ["soap", "revision"]);
    return this.ehr.editNote(signedIn(request), uuid(id, "Visit"), uuid(noteId, "Note"), positiveRevision(body.revision), soapInput(body.soap));
  }

  @Delete(":id/notes/:noteId")
  @HttpCode(204)
  @UseGuards(IdentityMutationGuard)
  deleteNote(@Req() request: IdentityRequest, @Param("id") id: string, @Param("noteId") noteId: string, @Body() data: unknown) {
    const body = bodyObject(data, ["revision"]);
    return this.ehr.discardNote(signedIn(request), uuid(id, "Visit"), uuid(noteId, "Note"), positiveRevision(body.revision));
  }

  @Post(":id/notes/:noteId/sign")
  @HttpCode(200)
  @UseGuards(IdentityMutationGuard)
  signNote(@Req() request: IdentityRequest, @Param("id") id: string, @Param("noteId") noteId: string, @Body() data: unknown) {
    const body = bodyObject(data, ["revision"]);
    return this.ehr.signNote(signedIn(request), uuid(id, "Visit"), uuid(noteId, "Note"), positiveRevision(body.revision));
  }

  @Post(":id/notes/:noteId/amend")
  @UseGuards(IdentityMutationGuard)
  amendNote(@Req() request: IdentityRequest, @Param("id") id: string, @Param("noteId") noteId: string, @Body() data: unknown) {
    const body = bodyObject(data, ["reason", "addendum"]);
    return this.ehr.amendNote(signedIn(request), uuid(id, "Visit"), uuid(noteId, "Note"),
      clinicalText(body.reason, "Amendment reason", 500), clinicalText(body.addendum, "Addendum", 8000));
  }

  @Post(":id/complete")
  @HttpCode(200)
  @UseGuards(IdentityMutationGuard)
  complete(@Req() request: IdentityRequest, @Param("id") id: string) {
    return this.ehr.complete(signedIn(request), uuid(id, "Visit"));
  }
}
