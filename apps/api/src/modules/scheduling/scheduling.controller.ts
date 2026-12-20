import {
  Body, Controller, ForbiddenException, Get, HttpCode, Injectable, Param, Patch, Post, Query, Req, UseGuards,
} from "@nestjs/common";
import type { CanActivate, ExecutionContext } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { IdentityMutationGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { bodyObject, pageOffset, uuid } from "../identity/identity.validation.js";
import { SchedulingService } from "./scheduling.service.js";
import { appointmentChange, appointmentSlot, queueChange, rowVersion, serviceDay, slotFields } from "./scheduling.validation.js";

const allowedRoles = ["admin", "registrar", "nurse", "doctor"];

@Injectable()
export class SchedulingGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const user = signedIn(context.switchToHttp().getRequest<IdentityRequest>());
    if (user.mustChangePassword) throw new ForbiddenException("Change your temporary password to continue.");
    if (!allowedRoles.includes(user.role) || !user.permissions.includes("scheduling")) {
      throw new ForbiddenException("Scheduling access is required.");
    }
    return true;
  }
}

@ApiTags("Scheduling and Queues")
@Controller("scheduling")
@UseGuards(SessionGuard, SchedulingGuard)
export class SchedulingController {
  constructor(private readonly scheduling: SchedulingService) {}

  @Get("options")
  options(@Req() req: IdentityRequest) {
    return this.scheduling.options(signedIn(req));
  }

  @Get("appointments")
  appointments(@Req() req: IdentityRequest, @Query("date") date: unknown, @Query("departmentId") department: unknown, @Query("page") page: unknown) {
    const actor = signedIn(req);
    return this.scheduling.appointments(
      actor, serviceDay(date, actor.facility.timezone), department === undefined ? null : uuid(department, "Department"), pageOffset(page),
    );
  }

  @Post("appointments")
  @UseGuards(IdentityMutationGuard)
  book(@Req() req: IdentityRequest, @Body() data: unknown) {
    const actor = signedIn(req);
    const body = bodyObject(data, ["patientId", ...slotFields]);
    return this.scheduling.book(actor, uuid(body.patientId, "Patient"), appointmentSlot(body, actor.facility.timezone));
  }

  @Patch("appointments/:id")
  @UseGuards(IdentityMutationGuard)
  changeAppointment(@Req() req: IdentityRequest, @Param("id") id: string, @Body() data: unknown) {
    const actor = signedIn(req);
    return this.scheduling.changeAppointment(actor, uuid(id, "Appointment"), appointmentChange(data, actor.facility.timezone));
  }

  @Post("appointments/:id/check-in")
  @HttpCode(200)
  @UseGuards(IdentityMutationGuard)
  checkIn(@Req() req: IdentityRequest, @Param("id") id: string, @Body() data: unknown) {
    const body = bodyObject(data, ["version"]);
    return this.scheduling.checkIn(signedIn(req), uuid(id, "Appointment"), rowVersion(body.version));
  }

  @Post("walk-ins")
  @UseGuards(IdentityMutationGuard)
  walkIn(@Req() req: IdentityRequest, @Body() data: unknown) {
    const body = bodyObject(data, ["patientId", "departmentId"]);
    return this.scheduling.walkIn(signedIn(req), uuid(body.patientId, "Patient"), uuid(body.departmentId, "Department"));
  }

  @Get("queue")
  queue(@Req() req: IdentityRequest, @Query("date") date: unknown, @Query("departmentId") department: unknown, @Query("page") page: unknown) {
    const actor = signedIn(req);
    return this.scheduling.queue(
      actor, serviceDay(date, actor.facility.timezone), department === undefined ? null : uuid(department, "Department"), pageOffset(page),
    );
  }

  @Post("queue/call-next")
  @HttpCode(200)
  @UseGuards(IdentityMutationGuard)
  callNext(@Req() req: IdentityRequest, @Body() data: unknown) {
    const body = bodyObject(data, ["departmentId"]);
    return this.scheduling.callNext(signedIn(req), uuid(body.departmentId, "Department"));
  }

  @Patch("queue/:id")
  @UseGuards(IdentityMutationGuard)
  changeTicket(@Req() req: IdentityRequest, @Param("id") id: string, @Body() data: unknown) {
    return this.scheduling.changeTicket(signedIn(req), uuid(id, "Queue ticket"), queueChange(data));
  }
}
