import { createHash } from "node:crypto";
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import { findVisit, lockVisit, recordEhrAudit, requireOpenVisit } from "./ehr-access.js";
import type {
  ClinicalOrder, OrderCatalogueItem, OrderKind, SignedImagingReport, SignOrder, VerifiedLabResult,
} from "./ehr-orders.types.js";

const orderRows = `
  SELECT o.order_id AS id, o.kind, o.status, o.priority, o.created_at AS "createdAt", o.signed_at AS "signedAt",
    o.service_id AS "serviceId", o.cancelled_at AS "cancelledAt", o.cancellation_reason AS "cancellationReason",
    coalesce(o.catalogue_snapshot->>'name', s.name, i.name, initcap(o.kind) || ' order') AS name,
    coalesce(st.display_name, u.username::text) AS author,
    CASE WHEN rx.rx_id IS NOT NULL THEN jsonb_build_object(
      'id', rx.rx_id, 'itemId', rx.item_id,
      'code', coalesce(product.snapshot->>'code', i.code),
      'name', coalesce(product.snapshot->>'name', i.name),
      'unit', coalesce(product.snapshot->>'unit', i.unit),
      'form', CASE WHEN product.snapshot IS NOT NULL THEN product.snapshot->>'form' ELSE i.form END,
      'strength', CASE WHEN product.snapshot IS NOT NULL THEN product.snapshot->>'strength' ELSE i.strength END,
      'dose', rx.dose, 'route', rx.route, 'frequency', rx.frequency,
      'durationDays', rx.duration_days, 'quantity', rx.qty, 'status', rx.status,
      'dispensedQuantity', supply.quantity, 'holdReason', hold.reason
    ) END AS prescription
  FROM order_item o
  LEFT JOIN service_catalogue s USING (facility_id, service_id)
  LEFT JOIN staff st ON st.facility_id = o.facility_id AND st.staff_id = o.ordered_by
  LEFT JOIN app_user u ON u.facility_id = o.facility_id AND u.user_id = coalesce(o.ordered_by_user, st.user_id)
  LEFT JOIN LATERAL (
    SELECT p.* FROM prescription p WHERE p.facility_id = o.facility_id AND p.order_id = o.order_id
    ORDER BY p.version DESC LIMIT 1
  ) rx ON true
  LEFT JOIN item i ON i.facility_id = rx.facility_id AND i.item_id = rx.item_id
  LEFT JOIN LATERAL (
    SELECT o.catalogue_snapshot AS snapshot WHERE o.catalogue_snapshot->>'id' = rx.item_id::text
  ) product ON true
  LEFT JOIN LATERAL (
    SELECT coalesce(sum(d.quantity), 0) AS quantity
    FROM dispense d WHERE d.facility_id = rx.facility_id AND d.rx_id = rx.rx_id
  ) supply ON true
  LEFT JOIN LATERAL (
    SELECT e.reason FROM pharmacy_review_event e
    WHERE rx.status = 'held' AND e.facility_id = rx.facility_id AND e.rx_id = rx.rx_id
      AND e.action = 'hold'
    ORDER BY e.happened_at DESC, e.event_id DESC LIMIT 1
  ) hold ON true`;

const serviceFields = `service_id AS id, code, name, kind, NULL::text AS unit, NULL::text AS form, NULL::text AS strength`;
const medicationFields = `item_id AS id, code, name, 'drug'::text AS kind, unit, form, strength`;

function requireDoctor(actor: SessionUser) {
  if (actor.role !== "doctor") throw new ForbiddenException("A doctor must sign or cancel a clinical order.");
}

@Injectable()
export class EhrOrdersService {
  constructor(private readonly db: Database) {}

  async catalogue(actor: SessionUser, kind: OrderKind, search: string, offset: number) {
    const { rows: [results] } = await this.db.query<{ items: OrderCatalogueItem[]; total: number }>(`
      WITH catalogue AS (
        SELECT ${serviceFields} FROM service_catalogue
        WHERE facility_id = $1 AND kind = $2 AND kind <> 'drug' AND active
        UNION ALL
        SELECT ${medicationFields} FROM item
        WHERE facility_id = $1 AND $2 = 'drug' AND category = 'drug' AND deleted_at IS NULL
      ), matching AS (
        SELECT * FROM catalogue WHERE strpos(lower(name), lower($3)) > 0 OR strpos(lower(code), lower($3)) > 0
      ), page AS (
        SELECT * FROM matching ORDER BY name, id LIMIT 25 OFFSET $4
      )
      SELECT coalesce((SELECT jsonb_agg(page ORDER BY name, id) FROM page), '[]'::jsonb) AS items,
        (SELECT count(*)::int FROM matching) AS total
    `, [actor.facility.id, kind, search, offset]);
    return results!;
  }

  list(actor: SessionUser, visitId: string) {
    return this.db.transaction(async (tx) => {
      const { patientId } = await findVisit(tx, actor, visitId);
      const { rows: orders } = await tx.query<ClinicalOrder>(`
        ${orderRows}
        WHERE o.facility_id = $1 AND o.visit_id = $2
        ORDER BY o.created_at DESC, o.order_id
      `, [actor.facility.id, visitId]);
      await recordEhrAudit(tx, actor, {
        action: "ehr.orders_viewed", entity: "visit", entityId: visitId, patientId,
      });
      return { orders };
    });
  }

  sign(actor: SessionUser, visitId: string, request: SignOrder) {
    requireDoctor(actor);
    const facilityId = actor.facility.id;
    const fingerprint = request.requestId
      ? createHash("sha256").update(JSON.stringify([visitId, request])).digest("hex")
      : null;

    return this.db.transaction(async (tx) => {
      const visit = await lockVisit(tx, actor, visitId);
      const existing = await this.replayedOrder(tx, actor, visitId, request.requestId, fingerprint);
      if (existing) return existing;
      requireOpenVisit(visit);
      const catalogue = await this.catalogueItem(tx, facilityId, request);
      if (request.kind === "drug") {
        const { rows: activeAllergies } = await tx.query<{ id: string }>(`
          SELECT allergy_id AS id FROM allergy
          WHERE facility_id = $1 AND patient_id = $2 AND status = 'active'
          ORDER BY allergy_id
        `, [facilityId, visit.patientId]);
        if (activeAllergies.length !== request.reviewedAllergyIds.length ||
            activeAllergies.some(({ id }, index) => id !== request.reviewedAllergyIds[index])) {
          throw new ConflictException("The chart allergy list changed. Refresh the chart and review the allergies again.");
        }
      }

      const { rows: [inserted] } = await tx.query<{ id: string }>(`
        INSERT INTO order_item (facility_id, visit_id, ordered_by, ordered_by_user, service_id, kind, priority,
          signed_at, catalogue_snapshot, reviewed_allergy_ids, request_id, request_fingerprint)
        VALUES ($1, $2, (SELECT staff_id FROM staff WHERE facility_id = $1 AND user_id = $3), $3, $4, $5, $6,
          now(), $7, $8, $9, $10)
        ON CONFLICT (facility_id, ordered_by_user, request_id) WHERE request_id IS NOT NULL DO NOTHING
        RETURNING order_id AS id
      `, [
        facilityId, visitId, actor.id, request.kind === "drug" ? null : catalogue.id, request.kind, request.priority,
        catalogue, request.kind === "drug" ? request.reviewedAllergyIds : null, request.requestId, fingerprint,
      ]);
      if (!inserted) {
        const replay = await this.replayedOrder(tx, actor, visitId, request.requestId, fingerprint);
        if (!replay) throw new ConflictException("This signing request could not be completed. Try again.");
        return replay;
      }

      if (request.kind === "drug") {
        await tx.query(`
          INSERT INTO prescription (facility_id, order_id, item_id, dose, route, frequency, duration_days, qty)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        `, [
          facilityId, inserted.id, catalogue.id, request.dose, request.route,
          request.frequency, request.durationDays, request.quantity,
        ]);
      }
      await recordEhrAudit(tx, actor, {
        action: "ehr.order_signed", entity: "order_item", entityId: inserted.id,
        patientId: visit.patientId, details: { kind: request.kind },
      });
      return this.order(tx, facilityId, visitId, inserted.id);
    });
  }

  cancel(actor: SessionUser, visitId: string, orderId: string, reason: string) {
    requireDoctor(actor);
    const facilityId = actor.facility.id;
    return this.db.transaction(async (tx) => {
      const visit = await lockVisit(tx, actor, visitId);
      const { rows: [current] } = await tx.query<{
        kind: OrderKind; status: ClinicalOrder["status"]; cancellationReason: string | null;
      }>(`
        SELECT kind, status, cancellation_reason AS "cancellationReason" FROM order_item
        WHERE facility_id = $1 AND visit_id = $2 AND order_id = $3 FOR UPDATE
      `, [facilityId, visitId, orderId]);
      if (!current) throw new NotFoundException("Clinical order not found.");
      if (current.status === "cancelled" && current.cancellationReason === reason) {
        return this.order(tx, facilityId, visitId, orderId);
      }
      if (visit.status === "cancelled" || current.status !== "ordered") {
        throw new ConflictException("Only an unstarted order can be cancelled.");
      }
      await this.requireUnstarted(tx, facilityId, orderId, current.kind);
      await tx.query(`
        UPDATE order_item SET status = 'cancelled', cancelled_at = now(), cancelled_by_user = $4, cancellation_reason = $5
        WHERE facility_id = $1 AND visit_id = $2 AND order_id = $3
      `, [facilityId, visitId, orderId, actor.id, reason]);
      if (current.kind === "drug") {
        await tx.query(`
          UPDATE prescription SET status = 'stopped'
          WHERE facility_id = $1 AND order_id = $2 AND status IN ('ordered', 'held')
        `, [facilityId, orderId]);
      }
      await recordEhrAudit(tx, actor, {
        action: "ehr.order_cancelled", entity: "order_item", entityId: orderId,
        patientId: visit.patientId, details: { kind: current.kind },
      });
      return this.order(tx, facilityId, visitId, orderId);
    });
  }

  results(actor: SessionUser, visitId: string) {
    return this.db.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const { patientId } = await findVisit(tx, actor, visitId);
      const params = [actor.facility.id, visitId];
      const { rows: lab } = await tx.query<VerifiedLabResult>(`
        SELECT l.result_id AS id, l.order_id AS "orderId",
          coalesce(o.catalogue_snapshot->>'name', s.name, 'Laboratory order') AS "orderName",
          l.specimen_id AS "specimenId", p.label_code AS "specimenLabel",
          a.name AS analyte,l.value,l.unit,l.ref_low::text AS "refLow",l.ref_high::text AS "refHigh",l.flag,
          l.version,l.verified_at AS "verifiedAt",coalesce(verifier.username::text,legacy.display_name) AS "verifiedBy",
          d.latest,d.critical,d.review_status AS "reviewStatus",d.review,l.amendment_reason AS "amendmentReason"
        FROM order_item o JOIN lab_result l USING (facility_id,order_id)
        JOIN released_diagnostic_version d ON d.facility_id=l.facility_id AND d.kind='lab' AND d.id=l.result_id
        JOIN specimen p ON p.facility_id=l.facility_id AND p.order_id=l.order_id AND p.specimen_id=l.specimen_id
        JOIN lab_analyte a ON a.facility_id=l.facility_id AND a.analyte_id=l.analyte_id
        LEFT JOIN app_user verifier ON verifier.facility_id=l.facility_id AND verifier.user_id=l.verified_by_user
        LEFT JOIN staff legacy ON legacy.facility_id=l.facility_id AND legacy.staff_id=l.verified_by
        LEFT JOIN service_catalogue s ON s.facility_id=o.facility_id AND s.service_id=o.service_id
        WHERE o.facility_id=$1 AND o.visit_id=$2 AND o.status<>'cancelled'
        ORDER BY l.verified_at DESC,l.result_id
      `, params);
      const { rows: imaging } = await tx.query<SignedImagingReport>(`
        SELECT r.report_id AS id,o.order_id AS "orderId",
          coalesce(o.catalogue_snapshot->>'name', s.name, 'Imaging order') AS "orderName",
          i.accession_no AS "accessionNo",i.modality,i.study_uid AS "studyReference",r.findings,r.impression,
          r.version,r.signed_at AS "signedAt",coalesce(signer.username::text,legacy.display_name) AS "signedBy",
          d.latest,d.critical,d.review_status AS "reviewStatus",d.review,r.amendment_reason AS "amendmentReason"
        FROM order_item o JOIN imaging_study i USING (facility_id,order_id)
        JOIN imaging_report r ON r.facility_id=i.facility_id AND r.study_id=i.study_id
        JOIN released_diagnostic_version d ON d.facility_id=r.facility_id AND d.kind='imaging' AND d.id=r.report_id
        LEFT JOIN app_user signer ON signer.facility_id=r.facility_id AND signer.user_id=r.signed_by_user
        LEFT JOIN staff legacy ON legacy.facility_id=r.facility_id AND legacy.staff_id=r.signed_by
        LEFT JOIN service_catalogue s ON s.facility_id=o.facility_id AND s.service_id=o.service_id
        WHERE o.facility_id=$1 AND o.visit_id=$2 AND o.status<>'cancelled'
        ORDER BY r.signed_at DESC,r.report_id
      `, params);
      await recordEhrAudit(tx, actor, {
        action: "ehr.results_viewed", entity: "visit", entityId: visitId, patientId,
      });
      return {
        lab: lab.filter(({ latest }) => latest), imaging: imaging.filter(({ latest }) => latest),
        history: { lab: lab.filter(({ latest }) => !latest), imaging: imaging.filter(({ latest }) => !latest) },
      };
    });
  }

  private async order(tx: PoolClient, facilityId: string, visitId: string, orderId: string) {
    const { rows: [order] } = await tx.query<ClinicalOrder>(`
      ${orderRows} WHERE o.facility_id = $1 AND o.visit_id = $2 AND o.order_id = $3
    `, [facilityId, visitId, orderId]);
    if (!order) throw new NotFoundException("Clinical order not found.");
    return order;
  }

  private async replayedOrder(tx: PoolClient, actor: SessionUser, visitId: string, requestId: string | null, fingerprint: string | null) {
    if (!requestId) return null;
    const { rows: [stored] } = await tx.query<{ id: string; visitId: string; fingerprint: string }>(`
      SELECT order_id AS id, visit_id AS "visitId", request_fingerprint AS fingerprint FROM order_item
      WHERE facility_id = $1 AND ordered_by_user = $2 AND request_id = $3
    `, [actor.facility.id, actor.id, requestId]);
    if (!stored) return null;
    if (stored.visitId !== visitId || stored.fingerprint !== fingerprint) {
      throw new ConflictException("This signing request was already used for another order.");
    }
    return this.order(tx, actor.facility.id, visitId, stored.id);
  }

  private async catalogueItem(tx: PoolClient, facilityId: string, request: SignOrder) {
    const lookup = request.kind === "drug"
      ? await tx.query<OrderCatalogueItem>(`
          SELECT ${medicationFields} FROM item
          WHERE facility_id = $1 AND item_id = $2 AND category = 'drug' AND deleted_at IS NULL FOR SHARE
        `, [facilityId, request.itemId])
      : await tx.query<OrderCatalogueItem>(`
          SELECT ${serviceFields} FROM service_catalogue WHERE facility_id = $1 AND service_id = $2 AND kind = $3 AND active FOR SHARE
        `, [facilityId, request.serviceId, request.kind]);
    const [item] = lookup.rows;
    if (!item) throw new NotFoundException("Active catalogue entry not found for this order kind.");
    return item;
  }

  private async requireUnstarted(tx: PoolClient, facilityId: string, orderId: string, kind: OrderKind) {
    const params = [facilityId, orderId];
    const started = () => new ConflictException("Fulfillment has already started for this order.");
    if (kind === "drug") {
      const { rows: revisions } = await tx.query<{ id: string; status: string }>(`
        SELECT rx_id AS id, status FROM prescription WHERE facility_id = $1 AND order_id = $2 ORDER BY version DESC FOR UPDATE
      `, params);
      const [latest, ...earlier] = revisions;
      if (latest && (!["ordered", "held"].includes(latest.status) ||
          earlier.some(({ status }) => status !== "ordered" && status !== "stopped"))) throw started();
      const { rows: [activity] } = await tx.query<{ present: boolean }>(`
        SELECT EXISTS (
          SELECT 1 FROM prescription p WHERE p.facility_id = $1 AND p.order_id = $2
            AND (EXISTS (SELECT 1 FROM dispense d WHERE d.facility_id = p.facility_id AND d.rx_id = p.rx_id)
              OR EXISTS (SELECT 1 FROM medication_administration m WHERE m.facility_id = p.facility_id AND m.rx_id = p.rx_id))
        ) AS present
      `, params);
      if (activity?.present) throw started();
    }
    if (kind === "lab") {
      const { rows: specimens } = await tx.query<{ status: string }>(`
        SELECT status FROM specimen WHERE facility_id = $1 AND order_id = $2 FOR UPDATE
      `, params);
      if (specimens.some(({ status }) => status !== "ordered")) throw started();
      const { rowCount } = await tx.query("SELECT 1 FROM lab_result WHERE facility_id = $1 AND order_id = $2 LIMIT 1", params);
      if (rowCount) throw started();
    }
    if (kind === "imaging") {
      const { rows: studies } = await tx.query<{ status: string }>(`
        SELECT status FROM imaging_study WHERE facility_id = $1 AND order_id = $2 FOR UPDATE
      `, params);
      if (studies.some(({ status }) => status !== "requested")) throw started();
      const { rowCount } = await tx.query(`
        SELECT 1 FROM imaging_study i JOIN imaging_report r USING (facility_id, study_id)
        WHERE i.facility_id = $1 AND i.order_id = $2 LIMIT 1
      `, params);
      if (rowCount) throw started();
    }
  }
}
