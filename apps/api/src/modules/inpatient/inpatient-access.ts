import { createHash } from "node:crypto";
import { ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import type { Database } from "../../common/database.js";
import { lockVisit } from "../ehr/ehr-access.js";
import type { ClinicalVisit } from "../ehr/ehr-access.js";
import type { SessionUser } from "../identity/identity.types.js";

export function inpatientAccess(actor: SessionUser, roles: string[] = ["doctor", "nurse", "registrar"], permission = "adt") {
  if (actor.mustChangePassword || !roles.includes(actor.role) || !actor.permissions.includes(permission)) {
    throw new ForbiddenException("Your role cannot perform this inpatient action.");
  }
}

export type AdmissionContext = {
  facilityId: string;
  visit: ClinicalVisit;
  patientId: string;
  admissionId: string;
  bedId: string;
  ownerId: string | null;
  dischargedAt: Date | null;
};

export async function lockAdmission(tx: PoolClient, actor: SessionUser, admissionId: string): Promise<AdmissionContext> {
  const facilityId = actor.facility.id;
  const params = [facilityId, admissionId];
  const { rows: [source] } = await tx.query<{ visitId: string }>(
    'SELECT visit_id AS "visitId" FROM admission WHERE facility_id=$1 AND admission_id=$2', params,
  );
  if (!source) throw new NotFoundException("Admission not found.");
  const visit = await lockVisit(tx, actor, source.visitId);
  const { rows: [stay] } = await tx.query<Pick<AdmissionContext, "bedId" | "ownerId" | "dischargedAt">>(`
    SELECT bed_id AS "bedId",responsible_user_id AS "ownerId",discharged_at AS "dischargedAt"
    FROM admission WHERE facility_id=$1 AND admission_id=$2 FOR NO KEY UPDATE
  `, params);
  if (!stay) throw new NotFoundException("Admission not found.");
  return { ...stay, facilityId, admissionId, visit, patientId: visit.patientId };
}

export function activeStay(stay: AdmissionContext) {
  if (stay.dischargedAt || stay.visit.status === "cancelled") throw new ConflictException("This admission is no longer active.");
}

export function responsibleNurse(stay: AdmissionContext, actor: SessionUser) {
  if (stay.ownerId !== actor.id) throw new ForbiddenException("The responsible nurse must perform this action.");
}

export async function staffAccount(tx: PoolClient, facilityId: string, userId: string, roles: string[], permission: string) {
  const available = await tx.query(`
    SELECT u.user_id FROM app_user u JOIN role r USING (role_id)
    WHERE u.facility_id=$1 AND u.user_id=$2 AND u.status='active' AND u.deleted_at IS NULL
      AND NOT u.must_change_password AND NOT u.password_reset_required
      AND r.code=ANY($3::text[]) AND r.permissions ? $4 FOR SHARE OF u
  `, [facilityId, userId, roles, permission]);
  if (!available.rowCount) throw new NotFoundException("An eligible staff account was not found in this facility.");
}

export type Bed = { id: string; wardId: string; status: string; revision: number };
export async function lockBeds(tx: PoolClient, facilityId: string, bedIds: string[]) {
  const { rows } = await tx.query<Bed>(`
    SELECT bed_id AS id,ward_id AS "wardId",status,revision FROM bed
    WHERE facility_id=$1 AND bed_id=ANY($2::uuid[]) ORDER BY bed_id FOR NO KEY UPDATE
  `, [facilityId, bedIds]);
  if (rows.length !== bedIds.length) throw new NotFoundException("Bed not found.");
  return new Map(rows.map((bed) => [bed.id, bed]));
}

export async function changeBed(tx: PoolClient, facilityId: string, bedId: string, expected: string, next: string) {
  const result = await tx.query(`
    UPDATE bed SET status=$4,revision=revision+1 WHERE facility_id=$1 AND bed_id=$2 AND status=$3
  `, [facilityId, bedId, expected, next]);
  if (result.rowCount !== 1) throw new ConflictException("Bed availability changed. Refresh the ward board.");
}

export async function ensureNoPendingCustody(tx: PoolClient, stay: AdmissionContext) {
  const { rows: [row] } = await tx.query<{ pending: boolean }>(`
    SELECT EXISTS (SELECT 1 FROM inpatient_transfer WHERE facility_id=$1 AND admission_id=$2 AND status='pending')
        OR EXISTS (SELECT 1 FROM inpatient_handoff WHERE facility_id=$1 AND admission_id=$2 AND status='pending') AS pending
  `, [stay.facilityId, stay.admissionId]);
  if (row?.pending) throw new ConflictException("Resolve the pending transfer or handoff first.");
}

export function inpatientCommand(db: Database, actor: SessionUser, commandId: string, key: string, input: object,
  operation: (tx: PoolClient) => Promise<string>) {
  const fingerprint = createHash("sha256").update(JSON.stringify([key, input])).digest("hex");
  const values = [actor.facility.id, actor.id, commandId];
  return db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 187630))", [values.join("/")]);
    const { rows: [previous] } = await tx.query<{ id: string; fingerprint: string }>(`
      SELECT result_id AS id,fingerprint FROM inpatient_command WHERE facility_id=$1 AND actor_id=$2 AND command_id=$3
    `, values);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new ConflictException("This command was already used for a different action.");
      return { id: previous.id };
    }
    const id = await operation(tx);
    await tx.query(`
      INSERT INTO inpatient_command (facility_id,actor_id,command_id,fingerprint,result_id) VALUES ($1,$2,$3,$4,$5)
    `, [...values, fingerprint, id]);
    return { id };
  });
}

export function moveNursingTasks(tx: PoolClient, stay: AdmissionContext, from: string, to: string, actor: SessionUser) {
  return tx.query(`
    WITH moved AS (
      UPDATE task SET assigned_to_user=$4,revision=revision+1
      WHERE facility_id=$1 AND admission_id=$2 AND assigned_to_user=$3
        AND status IN ('open','assigned','in_progress','escalated') RETURNING task_id
    )
    INSERT INTO inpatient_task_event (facility_id,task_id,actor_id,action,from_user_id,to_user_id)
    SELECT $1,task_id,$5,'reassigned',$3,$4 FROM moved
  `, [stay.facilityId, stay.admissionId, from, to, actor.id]);
}
