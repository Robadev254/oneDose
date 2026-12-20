import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import {
  activeAllergyIdsSql, assertPharmacyRevision, lockPharmacyPrescription, pharmacyDispensedTotal,
  pharmacyPrescriptionScope, pharmacyPrescriptionSource, recordPharmacyAudit, sameAllergyIds,
} from "./pharmacy-access.js";
import type {
  PharmacyAllergy, PharmacyPrescription, PharmacyReviewAction, PharmacyReviewEvent, PrescriptionFilter, PrescriptionStatus,
} from "./pharmacy-review.types.js";

const prescriptionRows = `
  SELECT r.rx_id AS id, o.order_id AS "orderId", v.visit_id AS "visitId", v.visit_no AS "visitNo",
    jsonb_build_object(
      'id',p.patient_id,'mrn',p.mrn,'firstName',p.first_name,'lastName',p.last_name,
      'dob',to_char(p.dob,'YYYY-MM-DD'),'identityStatus',p.identity_status
    ) AS patient,
    jsonb_build_object(
      'id',i.item_id,'code',coalesce(o.catalogue_snapshot->>'code',i.code),
      'name',coalesce(o.catalogue_snapshot->>'name',i.name),'unit',coalesce(o.catalogue_snapshot->>'unit',i.unit),
      'form',o.catalogue_snapshot->>'form','strength',o.catalogue_snapshot->>'strength'
    ) AS item,
    r.version, r.pharmacy_revision AS revision, r.status, o.priority, r.dose, r.route, r.frequency,
    r.duration_days AS "durationDays", r.qty::float8 AS quantity, supplied.quantity::float8 AS "dispensedQuantity",
    greatest(r.qty-supplied.quantity,0)::float8 AS "remainingQuantity",
    o.signed_at AS "signedAt", coalesce(s.display_name, prescriber.username::text) AS prescriber,
    r.pharmacy_verified_at AS "verifiedAt", verifier.username::text AS "verifiedBy",
    coalesce(r.status IN ('verified','partially_dispensed','dispensed') AND r.pharmacy_verified_at IS NOT NULL
      AND r.pharmacy_reviewed_allergy_ids = ${activeAllergyIdsSql}, false) AS "verificationCurrent"
  ${pharmacyPrescriptionSource}
  ${pharmacyDispensedTotal}
  LEFT JOIN staff s ON s.facility_id = o.facility_id AND s.staff_id = o.ordered_by
  JOIN app_user prescriber ON prescriber.facility_id = o.facility_id AND prescriber.user_id = o.ordered_by_user
  LEFT JOIN app_user verifier ON verifier.facility_id = r.facility_id AND verifier.user_id = r.pharmacy_verified_by`;

const pendingStatuses = ["ordered", "verified", "partially_dispensed"];

@Injectable()
export class PharmacyReviewService {
  constructor(private readonly db: Database) {}

  prescriptions(actor: SessionUser, status: PrescriptionFilter, search: string, offset: number) {
    return this.db.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const where = `WHERE r.facility_id = $1 AND ${pharmacyPrescriptionScope}
        AND ($2 = 'all' OR ($2 = 'open' AND r.status IN ('ordered','verified','held','partially_dispensed')) OR r.status = $2)
        AND ($3 = '' OR strpos(lower(p.first_name || ' ' || p.last_name),lower($3)) > 0
          OR strpos(lower(p.mrn),lower($3)) > 0 OR strpos(lower(v.visit_no),lower($3)) > 0
          OR strpos(lower(coalesce(o.catalogue_snapshot->>'name',i.name)),lower($3)) > 0)`;
      const params = [actor.facility.id, status, search];
      const { rows: prescriptions } = await tx.query<PharmacyPrescription>(`
        ${prescriptionRows}
        ${where}
        ORDER BY o.priority, o.signed_at DESC, r.rx_id LIMIT 25 OFFSET $4
      `, [...params, offset]);
      const { rows: [count] } = await tx.query<{ total: number }>(`
        SELECT count(*)::int AS total ${pharmacyPrescriptionSource} ${where}
      `, params);
      await recordPharmacyAudit(tx, actor, {
        action: "pharmacy.worklist_viewed", entity: "prescription", entityId: null, details: { status },
      });
      return { prescriptions, total: count?.total ?? 0 };
    });
  }

  detail(actor: SessionUser, rxId: string) {
    return this.db.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const detail = await this.prescriptionDetail(tx, actor.facility.id, rxId);
      await recordPharmacyAudit(tx, actor, {
        action: "pharmacy.prescription_viewed", entity: "prescription", entityId: rxId, patientId: detail.patient.id,
      });
      return detail;
    });
  }

  review(actor: SessionUser, rxId: string, action: PharmacyReviewAction) {
    return this.db.transaction(async (tx) => {
      const current = await lockPharmacyPrescription(tx, actor, rxId);
      assertPharmacyRevision(current, action.revision);
      if (current.remainingQuantity <= 0) throw new ConflictException("This prescription has no quantity remaining.");

      let nextStatus: PrescriptionStatus;
      const partiallyDispensed = current.dispensedQuantity > 0;
      if (action.action === "resume") {
        if (current.status !== "held") throw new ConflictException("Only a held prescription can be resumed.");
        nextStatus = partiallyDispensed ? "partially_dispensed" : "ordered";
      } else {
        if (!pendingStatuses.includes(current.status)) {
          throw new ConflictException("This prescription cannot be reviewed in its current status.");
        }
        if (action.action === "verify" && !sameAllergyIds(action.reviewedAllergyIds, current.activeAllergyIds)) {
          throw new ConflictException("The chart allergy list changed. Refresh it and review the current allergies.");
        }
        nextStatus = action.action === "hold" ? "held" : partiallyDispensed ? "partially_dispensed" : "verified";
      }

      const facilityId = actor.facility.id;
      const allergyReview = action.action === "verify" ? action.reviewedAllergyIds : null;
      await tx.query(`
        UPDATE prescription SET status = $3, pharmacy_revision = pharmacy_revision + 1,
          pharmacy_verified_at = CASE WHEN $4::uuid[] IS NOT NULL THEN clock_timestamp() END,
          pharmacy_verified_by = CASE WHEN $4::uuid[] IS NOT NULL THEN $5::uuid END,
          pharmacy_reviewed_allergy_ids = $4::uuid[]
        WHERE facility_id = $1 AND rx_id = $2
      `, [facilityId, rxId, nextStatus, allergyReview, actor.id]);
      await tx.query(`
        INSERT INTO pharmacy_review_event (facility_id, rx_id, actor_user_id, action, reason, reviewed_allergy_ids)
        VALUES ($1,$2,$3,$4,$5,$6)
      `, [facilityId, rxId, actor.id, action.action, action.action === "verify" ? null : action.reason, allergyReview]);

      const auditActions = { verify: "pharmacy.prescription_verified", hold: "pharmacy.prescription_held", resume: "pharmacy.prescription_resumed" };
      await recordPharmacyAudit(tx, actor, {
        action: auditActions[action.action], entity: "prescription", entityId: rxId, patientId: current.patientId,
        details: { previousStatus: current.status, status: nextStatus },
      });
      return this.prescriptionDetail(tx, facilityId, rxId);
    });
  }

  private async prescriptionDetail(tx: PoolClient, facilityId: string, rxId: string) {
    const { rows: [prescription] } = await tx.query<PharmacyPrescription>(`
      ${prescriptionRows}
      WHERE r.facility_id = $1 AND r.rx_id = $2 AND ${pharmacyPrescriptionScope}
    `, [facilityId, rxId]);
    if (!prescription) throw new NotFoundException("Prescription not found.");
    const { rows: allergies } = await tx.query<PharmacyAllergy>(`
      SELECT allergy_id AS id, substance, reaction, severity
      FROM allergy WHERE facility_id = $1 AND patient_id = $2 AND status = 'active' ORDER BY lower(substance), allergy_id
    `, [facilityId, prescription.patient.id]);
    const { rows: reviewHistory } = await tx.query<PharmacyReviewEvent>(`
      SELECT e.event_id AS id, e.action, e.happened_at AS at, a.username::text AS actor, e.reason
      FROM pharmacy_review_event e
      JOIN app_user a ON a.facility_id = e.facility_id AND a.user_id = e.actor_user_id
      WHERE e.facility_id = $1 AND e.rx_id = $2
      ORDER BY e.happened_at DESC, e.event_id DESC
    `, [facilityId, rxId]);
    return { ...prescription, allergies, reviewHistory };
  }
}
