import { Body, Controller, Get, Module, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { DatabaseModule } from "../../common/database.module.js";
import { IdentityMutationGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import { IdentityModule } from "../identity/identity.module.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { pageOffset } from "../identity/identity.validation.js";
import { InpatientTaskService } from "../inpatient/inpatient-task.service.js";
import { choice, command, id, localDueTime, optional, text, version } from "../inpatient/inpatient.validation.js";

@ApiTags("Inpatient tasks")
@Controller("tasks")
@UseGuards(SessionGuard)
class TasksController {
  constructor(private readonly tasks: InpatientTaskService) {}

  @Get()
  list(@Req() req: IdentityRequest, @Query() filters: Record<string, unknown>) {
    return this.tasks.list(signedIn(req), filters.admissionId === undefined ? null : id(filters.admissionId, "Admission"),
      choice(filters.status ?? "active", "Status", ["active","ended","all"]), pageOffset(filters.page));
  }

  @Get(":taskId")
  detail(@Req() req: IdentityRequest, @Param("taskId") key: string, @Query("page") page: unknown) {
    return this.tasks.detail(signedIn(req), id(key, "Task"), pageOffset(page));
  }

  @Post("admissions/:admissionId")
  @UseGuards(IdentityMutationGuard)
  create(@Req() req: IdentityRequest, @Param("admissionId") key: string, @Body() value: unknown) {
    const { body, commandId } = command(value, ["title","assigneeId","priority","due"]);
    const priority = { routine: 1, priority: 2, urgent: 3 }[choice(body.priority, "Priority", ["routine","priority","urgent"])];
    return this.tasks.create(signedIn(req), id(key, "Admission"), {
      title: text(body.title, "Task", 160), assigneeId: id(body.assigneeId, "Task owner"),
      priority, due: localDueTime(body.due),
    }, commandId);
  }

  @Patch(":taskId")
  @UseGuards(IdentityMutationGuard)
  update(@Req() req: IdentityRequest, @Param("taskId") key: string, @Body() value: unknown) {
    const { body, commandId } = command(value, ["action","revision","note","assigneeId"]);
    const action = choice(body.action, "Action", ["start","complete","cancel","assign"]);
    return this.tasks.change(signedIn(req), id(key, "Task"), {
      action, revision: version(body.revision), reason: action === "cancel" ? text(body.note, "Cancellation reason", 1000)
        : optional(body.note, "Update", 1000), assigneeId: action === "assign" ? id(body.assigneeId, "New owner") : null,
    }, commandId);
  }
}

@Module({
  imports: [DatabaseModule, IdentityModule],
  controllers: [TasksController],
  providers: [InpatientTaskService],
})
export class TasksModule {}
