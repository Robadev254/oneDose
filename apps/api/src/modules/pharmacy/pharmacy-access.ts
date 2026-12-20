import { ConflictException, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import type { SessionUser } from "../identity/identity.types.js";
import type { PrescriptionStatus } from "./pharmacy-review.types.js";

export const pharmacyPrescriptionSource = `
  FROM prescription r
  JOIN order_item o USING (facility_id, order_id)
  JOIN visit v USING (facility_id, visit_id)
  JOIN patient p USING (facility_id, patient_id)
  JOIN item i USING (facility_id, item_id)`;

export const pharmacyPrescriptionScope = `
  o.kind = 'drug' AND o.signed_at IS NOT NULL AND o.status <> 'cancelled' AND v.status <> 'cancelled'
  AND o.catalogue_snapshot->>'id' = r.item_id::text
  AND p.deleted_at IS NULL AND p.status <> 'merged'
  AND NOT EXISTS (
    SELECT 1 FROM prescription latest
    WHERE latest.facility_id = r.facility_id AND latest.order_id = r.order_id AND latest.version > r.version
  )`;

export const pharmacyDispensedTotal = `
  LEFT JOIN LATERAL (
    SELECT coalesce(sum(d.quantity), 0) AS quantity
    FROM dispense d WHERE d.facility_id = r.facility_id AND d.rx_id = r.rx_id
  ) supplied ON true`;

export const activeAllergyIdsSql = `ARRAY(
  SELECT a.allergy_id FROM allergy a
  WHERE a.facility_id = p.facility_id AND a.patient_id = p.patient_id AND a.status = 'active'
  ORDER BY a.allergy_id
)`;

export interface PharmacyPrescriptionContext {
  id: string;
  orderId: string;
  visitId: string;
  patientId: string;
  patientFirstName: string;
  patientLastName: string;
  patientMrn: string;
  patientStatus: "active" | "merged" | "deceased";
  itemId: string;
  quantity: number;
  dispensedQuantity: number;
  remainingQuantity: number;
  status: PrescriptionStatus;
  revision: number;
  verifiedAt: Date | null;
  reviewedAllergyIds: string[] | null;
  activeAllergyIds: string[];
}

async function readPrescription(tx: PoolClient, actor: SessionUser, rxId: string, lock: boolean) {
  const { rows: [prescription] } = await tx.query<PharmacyPrescriptionContext>(`
    SELECT r.rx_id AS id, o.order_id AS "orderId", v.visit_id AS "visitId", p.patient_id AS "patientId",
      p.first_name AS "patientFirstName", p.last_name AS "patientLastName", p.mrn AS "patientMrn",
      p.status AS "patientStatus", r.item_id AS "itemId", r.qty::float8 AS quantity,
      supplied.quantity::float8 AS "dispensedQuantity", greatest(r.qty - supplied.quantity, 0)::float8 AS "remainingQuantity",
      r.status, r.pharmacy_revision AS revision, r.pharmacy_verified_at AS "verifiedAt",
      r.pharmacy_reviewed_allergy_ids AS "reviewedAllergyIds", ${activeAllergyIdsSql} AS "activeAllergyIds"
    ${pharmacyPrescriptionSource}
    ${pharmacyDispensedTotal}
    WHERE r.facility_id = $1 AND r.rx_id = $2 AND ${pharmacyPrescriptionScope}
    ${lock ? "FOR NO KEY UPDATE OF r" : ""}
  `, [actor.facility.id, rxId]);
  if (!prescription) throw new NotFoundException("Prescription not found.");
  return prescription;
}

export function findPharmacyPrescription(tx: PoolClient, actor: SessionUser, rxId: string) {
  return readPrescription(tx, actor, rxId, false);
}

export async function lockPharmacyPrescription(tx: PoolClient, actor: SessionUser, rxId: string) {
  const { rows: [context] } = await tx.query<{ visitId: string; orderId: string }>(`
    SELECT v.visit_id AS "visitId", o.order_id AS "orderId"
    ${pharmacyPrescriptionSource}
    WHERE r.facility_id = $1 AND r.rx_id = $2 AND ${pharmacyPrescriptionScope}
    FOR NO KEY UPDATE OF p
  `, [actor.facility.id, rxId]);
  if (!context) throw new NotFoundException("Prescription not found.");

  // Match the patient and visit locking order used by clinical writes and order cancellation.
  await tx.query("SELECT 1 FROM visit WHERE facility_id = $1 AND visit_id = $2 FOR NO KEY UPDATE", [actor.facility.id, context.visitId]);
  await tx.query("SELECT 1 FROM order_item WHERE facility_id = $1 AND order_id = $2 FOR NO KEY UPDATE", [actor.facility.id, context.orderId]);
  const prescription = await readPrescription(tx, actor, rxId, true);
  if (prescription.patientStatus !== "active") throw new ConflictException("This patient record is not active.");
  return prescription;
}

export function assertPharmacyRevision(prescription: PharmacyPrescriptionContext, expected: number): void {
  if (prescription.revision !== expected) {
    throw new ConflictException("This prescription changed. Refresh it before trying again.");
  }
}

export function sameAllergyIds(first: readonly string[], second: readonly string[]): boolean {
  return first.length === second.length && first.every((id, index) => id === second[index]);
}

export function assertCurrentVerification(prescription: PharmacyPrescriptionContext): void {
  if ((prescription.status !== "verified" && prescription.status !== "partially_dispensed")
      || !prescription.verifiedAt || !prescription.reviewedAllergyIds) {
    throw new ConflictException("Verify the prescription before dispensing.");
  }
  if (!sameAllergyIds(prescription.reviewedAllergyIds, prescription.activeAllergyIds)) {
    throw new ConflictException("The chart allergy list changed. Verify the prescription again.");
  }
}

export async function recordPharmacyAudit(tx: PoolClient, actor: SessionUser, entry: {
  action: string;
  entity: string;
  entityId: string | null;
  patientId?: string;
  details?: Record<string, string>;
}): Promise<void> {
  await tx.query(`
    INSERT INTO audit_log (facility_id, user_id, patient_id, action, entity, entity_id, details)
    VALUES ($1,$2,$3,$4,$5,$6,$7)
  `, [actor.facility.id, actor.id, entry.patientId ?? null, entry.action, entry.entity, entry.entityId, entry.details ?? {}]);
}
