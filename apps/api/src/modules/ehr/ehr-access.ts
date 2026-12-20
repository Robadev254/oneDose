import { ConflictException, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import type { SessionUser } from "../identity/identity.types.js";

export interface ClinicalVisit {
  id: string;
  patientId: string;
  status: "open" | "closed" | "cancelled";
  clinicalCompletedAt: Date | null;
}

export async function findVisit(tx: PoolClient, actor: SessionUser, visitId: string): Promise<ClinicalVisit> {
  const { rows: [visit] } = await tx.query<ClinicalVisit>(`
    SELECT v.visit_id AS id, v.patient_id AS "patientId", v.status, v.clinical_completed_at AS "clinicalCompletedAt"
    FROM visit v JOIN patient p USING (facility_id, patient_id)
    WHERE v.facility_id=$1 AND v.visit_id=$2 AND p.deleted_at IS NULL AND p.status <> 'merged'
  `, [actor.facility.id, visitId]);
  if (!visit) throw new NotFoundException("Visit not found.");
  return visit;
}

export async function lockVisit(tx: PoolClient, actor: SessionUser, visitId: string): Promise<ClinicalVisit> {
  // Queue routing and registration also lock the patient ahead of dependent rows.
  const patient = await tx.query(`
    SELECT p.patient_id FROM visit v JOIN patient p USING (facility_id, patient_id)
    WHERE v.facility_id=$1 AND v.visit_id=$2 AND p.deleted_at IS NULL AND p.status <> 'merged'
    FOR NO KEY UPDATE OF p
  `, [actor.facility.id, visitId]);
  if (patient.rowCount !== 1) throw new NotFoundException("Visit not found.");
  const { rows: [visit] } = await tx.query<ClinicalVisit>(`
    SELECT visit_id AS id, patient_id AS "patientId", status, clinical_completed_at AS "clinicalCompletedAt"
    FROM visit WHERE facility_id=$1 AND visit_id=$2 FOR NO KEY UPDATE
  `, [actor.facility.id, visitId]);
  if (!visit) throw new NotFoundException("Visit not found.");
  return visit;
}

export function requireOpenVisit(visit: ClinicalVisit): void {
  if (visit.status !== "open" || visit.clinicalCompletedAt) {
    throw new ConflictException("This visit is no longer open for new clinical entries.");
  }
}

export async function recordEhrAudit(tx: PoolClient, actor: SessionUser, entry: {
  action: string;
  entity: string;
  entityId: string | null;
  patientId: string | null;
  details?: Record<string, string>;
}): Promise<void> {
  await tx.query(`
    INSERT INTO audit_log (facility_id, user_id, patient_id, action, entity, entity_id, details)
    VALUES ($1,$2,$3,$4,$5,$6,$7)
  `, [actor.facility.id, actor.id, entry.patientId, entry.action, entry.entity, entry.entityId, entry.details ?? {}]);
}
