import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import { recordEhrAudit } from "../ehr/ehr-access.js";
import type { SessionUser } from "../identity/identity.types.js";
import { activeStay, inpatientAccess, inpatientCommand, lockAdmission, staffAccount } from "./inpatient-access.js";

const taskRows = `
  SELECT p.patient_id AS "patientId",t.task_id AS id,t.admission_id AS "admissionId",t.title,t.status,t.priority_score::int AS priority,t.revision,
    t.created_by_user AS "creatorId", c.username AS creator,t.assigned_to_user AS "assigneeId",u.username AS assignee,
    t.due_at AS "dueAt",t.created_at AS "createdAt",t.started_at AS "startedAt",t.completed_at AS "completedAt",
    concat_ws(' ',p.first_name,p.last_name) AS "patientName",p.mrn,v.visit_no AS "visitNumber"
  FROM task t JOIN admission a USING (facility_id,admission_id)
  JOIN visit v USING (facility_id,visit_id) JOIN patient p USING (facility_id,patient_id)
  JOIN app_user c ON c.facility_id=t.facility_id AND c.user_id=t.created_by_user
  JOIN app_user u ON u.facility_id=t.facility_id AND u.user_id=t.assigned_to_user
  WHERE t.facility_id=$1 AND p.deleted_at IS NULL AND p.status<>'merged'
`;

@Injectable()
export class InpatientTaskService {
  constructor(private readonly db: Database) {}

  async list(actor: SessionUser, admissionId: string | null, status: string, offset: number) {
    inpatientAccess(actor, ["doctor", "nurse"], "tasks");
    const { rows: [result] } = await this.db.query(`
      WITH matches AS (
        ${taskRows} AND ( ($2::uuid IS NULL AND t.assigned_to_user=$3) OR t.admission_id=$2 )
          AND ($4='all' OR (t.status IN ('assigned','in_progress'))=($4='active'))
      ), page AS (SELECT * FROM matches ORDER BY priority DESC,"dueAt" NULLS LAST,"createdAt",id LIMIT 25 OFFSET $5)
      SELECT coalesce(jsonb_agg(to_jsonb(page) ORDER BY priority DESC,"dueAt" NULLS LAST,"createdAt",id),'[]') AS items,
        (SELECT count(*)::int FROM matches) AS total FROM page
    `, [actor.facility.id, admissionId, actor.id, status, offset]);
    return result!;
  }

  async detail(actor: SessionUser, id: string, offset: number) {
    inpatientAccess(actor, ["doctor", "nurse"], "tasks");
    return this.db.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const params = [actor.facility.id, id];
      const { rows: [item] } = await tx.query<{ admissionId: string; patientId: string }>(`
        ${taskRows} AND t.task_id=$2
      `, params);
      if (!item) throw new NotFoundException("Inpatient task not found.");
      await recordEhrAudit(tx, actor, { action: "inpatient.task_viewed", entity: "task", entityId: id, patientId: item.patientId });
      const { rows: [slice] } = await tx.query(`
        WITH history AS (
          SELECT e.event_id AS id,e.action,e.note,e.recorded_at AS "recordedAt",u.username AS actor,
            previous.username AS "previousOwner",next.username AS "newOwner"
          FROM inpatient_task_event e JOIN app_user u ON u.facility_id=e.facility_id AND u.user_id=e.actor_id
          LEFT JOIN app_user previous ON previous.facility_id=e.facility_id AND previous.user_id=e.from_user_id
          LEFT JOIN app_user next ON next.facility_id=e.facility_id AND next.user_id=e.to_user_id
          WHERE e.facility_id=$1 AND e.task_id=$2
        ), page AS (SELECT * FROM history ORDER BY "recordedAt" DESC,id LIMIT 25 OFFSET $3)
        SELECT coalesce(jsonb_agg(to_jsonb(page) ORDER BY "recordedAt" DESC,id),'[]') AS events,
          (SELECT count(*)::int FROM history) AS total FROM page
      `, [...params, offset]);
      return { task: item, ...slice };
    });
  }

  create(actor: SessionUser, admissionId: string, input: { title: string; assigneeId: string; due: string | null; priority: number }, commandId: string) {
    inpatientAccess(actor, ["doctor", "nurse"], "tasks");
    return inpatientCommand(this.db, actor, commandId, `task-create:${admissionId}`, input, async (tx) => {
      const stay = await lockAdmission(tx, actor, admissionId);
      activeStay(stay);
      await staffAccount(tx, stay.facilityId, input.assigneeId, ["doctor", "nurse"], "tasks");
      const dueAt = input.due ? await this.dueTime(tx, input.due, actor.facility.timezone) : null;
      const { rows: [task] } = await tx.query<{ id: string }>(`
        INSERT INTO task (facility_id,admission_id,type,title,priority_score,created_by_user,assigned_to_user,due_at,status)
        VALUES ($1,$2,'inpatient_care',$3,$4,$5,$6,$7,'assigned') RETURNING task_id AS id
      `, [stay.facilityId, admissionId, input.title, input.priority, actor.id, input.assigneeId, dueAt]);
      await tx.query(`
        INSERT INTO inpatient_task_event (facility_id,task_id,actor_id,action,to_user_id) VALUES ($1,$2,$3,'created',$4)
      `, [stay.facilityId, task!.id, actor.id, input.assigneeId]);
      await recordEhrAudit(tx, actor, { action: "inpatient.task_created", entity: "task", entityId: task!.id, patientId: stay.patientId });
      return task!.id;
    });
  }

  change(actor: SessionUser, taskId: string, input: {
    action: "start" | "complete" | "cancel" | "assign"; revision: number; reason: string | null; assigneeId: string | null;
  }, commandId: string) {
    inpatientAccess(actor, ["doctor", "nurse"], "tasks");
    return inpatientCommand(this.db, actor, commandId, `task-state:${taskId}`, input, async (tx) => {
      const params = [actor.facility.id, taskId];
      const { rows: [source] } = await tx.query<{ admissionId: string }>(`
        SELECT admission_id AS "admissionId" FROM task WHERE facility_id=$1 AND task_id=$2 AND admission_id IS NOT NULL
      `, params);
      if (!source) throw new NotFoundException("Inpatient task not found.");
      const stay = await lockAdmission(tx, actor, source.admissionId);
      const { rows: [task] } = await tx.query<{ assigneeId: string; creatorId: string; revision: number; status: string }>(`
        SELECT assigned_to_user AS "assigneeId",created_by_user AS "creatorId",revision,status
        FROM task WHERE facility_id=$1 AND task_id=$2 FOR NO KEY UPDATE
      `, params);
      if (!task) throw new NotFoundException("Inpatient task not found.");
      const owner = task.assigneeId === actor.id;
      if (!owner && (!(["cancel","assign"].includes(input.action)) || task.creatorId !== actor.id)) {
        throw new ForbiddenException("Only the task owner can record work. The creator can reassign or cancel it.");
      }
      if (task.revision !== input.revision || !["assigned","in_progress"].includes(task.status)
          || (input.action === "start" && task.status !== "assigned")) {
        throw new ConflictException("The task changed. Refresh before continuing.");
      }
      const assignee = input.assigneeId ?? task.assigneeId;
      if (input.action === "assign") {
        if (assignee === task.assigneeId) throw new ConflictException("Choose a different task owner.");
        await staffAccount(tx, stay.facilityId, assignee, ["doctor", "nurse"], "tasks");
      }
      const status = { start: "in_progress", complete: "done", cancel: "cancelled", assign: task.status }[input.action];
      const action = { start: "started", complete: "completed", cancel: "cancelled", assign: "reassigned" }[input.action];
      await tx.query(`
        UPDATE task SET status=$3,revision=revision+1,assigned_to_user=$4,
          started_at=CASE WHEN $3='in_progress' THEN coalesce(started_at,clock_timestamp()) ELSE started_at END,
          completed_at=CASE WHEN $3='done' THEN clock_timestamp() ELSE completed_at END
        WHERE facility_id=$1 AND task_id=$2
      `, [...params, status, assignee]);
      await tx.query(`
        INSERT INTO inpatient_task_event (facility_id,task_id,actor_id,action,note,from_user_id,to_user_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
      `, [...params, actor.id, action, input.reason, input.action === "assign" ? task.assigneeId : null, input.assigneeId]);
      await recordEhrAudit(tx, actor, { action: `inpatient.task_${action}`, entity: "task", entityId: taskId, patientId: stay.patientId });
      return taskId;
    });
  }

  private async dueTime(tx: PoolClient, local: string, zone: string) {
    const normalized = new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
    const { rows: [time] } = await tx.query<{ instant: Date; valid: boolean }>(`
      SELECT instant,instant AT TIME ZONE $2=$1::timestamp AS valid
      FROM (SELECT $1::timestamp AT TIME ZONE $2 AS instant) scheduled
    `, [local, normalized]);
    if (!time?.valid) throw new BadRequestException("This due time does not exist in the facility time zone.");
    return time.instant;
  }
}
