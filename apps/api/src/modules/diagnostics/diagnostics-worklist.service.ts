import { Injectable, NotFoundException } from "@nestjs/common";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import { recordEhrAudit } from "../ehr/ehr-access.js";
import { requireDiagnosticRole } from "./diagnostics-access.js";
import type { DiagnosticKind } from "./diagnostics-access.js";

const orderRows = `
  SELECT o.order_id AS id, o.visit_id AS "visitId", v.visit_no AS "visitNumber",
    p.mrn, concat_ws(' ', p.first_name, p.last_name) AS "patientName", p.dob::text AS "dateOfBirth",
    coalesce(o.catalogue_snapshot->>'name', s.name, 'Diagnostic order') AS name,
    o.priority, o.status, o.signed_at AS "signedAt",
    coalesce(author.username::text, legacy.display_name) AS "orderedBy"
  FROM order_item o JOIN visit v USING (facility_id, visit_id) JOIN patient p USING (facility_id, patient_id)
  LEFT JOIN service_catalogue s ON s.facility_id=o.facility_id AND s.service_id=o.service_id
  LEFT JOIN app_user author ON author.facility_id=o.facility_id AND author.user_id=o.ordered_by_user
  LEFT JOIN staff legacy ON legacy.facility_id=o.facility_id AND legacy.staff_id=o.ordered_by
  WHERE o.facility_id=$1 AND o.kind=$2 AND o.signed_at IS NOT NULL AND o.status <> 'cancelled'
    AND v.status <> 'cancelled' AND p.deleted_at IS NULL AND p.status <> 'merged'
`;

@Injectable()
export class DiagnosticsWorklistService {
  constructor(private readonly db: Database) {}

  async list(actor: SessionUser, kind: DiagnosticKind, search: string, state: string, offset: number) {
    requireDiagnosticRole(actor, kind);
    const { rows: [result] } = await this.db.query<{
      orders: unknown[]; total: number;
    }>(`
      WITH matches AS (
        ${orderRows}
        AND ($3='' OR strpos(lower(concat_ws(' ',p.mrn,p.first_name,p.last_name,v.visit_no,
              o.catalogue_snapshot->>'name',s.name)), lower($3)) > 0)
        AND ($4='all' OR (o.status='verified')=($4='complete'))
      ), page AS (SELECT * FROM matches ORDER BY priority, "signedAt", id LIMIT 25 OFFSET $5)
      SELECT coalesce(jsonb_agg(to_jsonb(page) - 'dateOfBirth' - 'orderedBy' ORDER BY priority, "signedAt", id),'[]') AS orders,
          (SELECT count(*)::int FROM matches) AS total FROM page
    `, [actor.facility.id, kind, search, state, offset]);
    return result!;
  }

  async detail(actor: SessionUser, kind: DiagnosticKind, orderId: string) {
    requireDiagnosticRole(actor, kind);
    const facilityId = actor.facility.id;
    return this.db.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const { rows: [order] } = await tx.query<{ visitId: string; patientId: string }>(`
        SELECT found.*, v.patient_id AS "patientId" FROM (${orderRows} AND o.order_id=$3) found
        JOIN visit v ON v.facility_id=$1 AND v.visit_id=found."visitId"
      `, [facilityId, kind, orderId]);
      if (!order) throw new NotFoundException("Diagnostic order not found.");
      await recordEhrAudit(tx, actor, {
        action: "diagnostics.order_viewed", entity: "order_item", entityId: orderId, patientId: order.patientId,
      });
      const params = [facilityId, orderId];
      if (kind === "lab") {
        const { rows: specimens } = await tx.query(`
          SELECT s.specimen_id AS id, s.label_code AS label, s.type, s.status, s.replaces_specimen_id AS "replacesId",
            s.collected_at AS "collectedAt", coalesce(collector.username::text, legacy.display_name) AS "collectedBy",
            s.received_at AS "receivedAt", receiver.username::text AS "receivedBy",
            s.rejected_at AS "rejectedAt", rejector.username::text AS "rejectedBy", s.rejection_reason AS "rejectionReason"
          FROM specimen s
          LEFT JOIN app_user collector ON collector.facility_id=s.facility_id AND collector.user_id=s.collected_by_user
          LEFT JOIN staff legacy ON legacy.facility_id=s.facility_id AND legacy.staff_id=s.collected_by
          LEFT JOIN app_user receiver ON receiver.facility_id=s.facility_id AND receiver.user_id=s.received_by_user
          LEFT JOIN app_user rejector ON rejector.facility_id=s.facility_id AND rejector.user_id=s.rejected_by_user
          WHERE s.facility_id=$1 AND s.order_id=$2 ORDER BY s.collected_at NULLS FIRST,s.specimen_id
        `, params);
        const { rows: results } = await tx.query(`
          SELECT l.result_id AS id, l.specimen_id AS "specimenId", l.analyte_id AS "analyteId", a.name AS analyte,
            l.value, l.unit, l.ref_low::text AS "refLow", l.ref_high::text AS "refHigh", l.flag, l.version,
            l.amendment_reason AS reason, l.draft_revision AS revision, l.entered_at AS "enteredAt",
            coalesce(author.username::text, source.display_name) AS "enteredBy",
            coalesce(l.entered_by_user,source.user_id) AS "enteredById",
            l.verified_at AS "verifiedAt", coalesce(verifier.username::text, legacy.display_name) AS "verifiedBy"
          FROM lab_result l JOIN lab_analyte a USING (facility_id, analyte_id)
          LEFT JOIN app_user author ON author.facility_id=l.facility_id AND author.user_id=l.entered_by_user
          LEFT JOIN staff source ON source.facility_id=l.facility_id AND source.staff_id=l.entered_by
          LEFT JOIN app_user verifier ON verifier.facility_id=l.facility_id AND verifier.user_id=l.verified_by_user
          LEFT JOIN staff legacy ON legacy.facility_id=l.facility_id AND legacy.staff_id=l.verified_by
          WHERE l.facility_id=$1 AND l.order_id=$2 ORDER BY a.name,l.analyte_id,l.version DESC,l.result_id
        `, params);
        return { order, specimens, results };
      }
      const { rows: studies } = await tx.query(`
        SELECT i.study_id AS id, i.accession_no AS accession, i.study_uid AS "studyReference",
          i.modality, i.scheduled_at AS "scheduledAt", scheduler.username::text AS "scheduledBy", i.status,
          i.performed_at AS "performedAt", performer.username::text AS "performedBy"
        FROM imaging_study i
        LEFT JOIN app_user scheduler ON scheduler.facility_id=i.facility_id AND scheduler.user_id=i.scheduled_by_user
        LEFT JOIN app_user performer ON performer.facility_id=i.facility_id AND performer.user_id=i.performed_by_user
        WHERE i.facility_id=$1 AND i.order_id=$2 ORDER BY i.scheduled_at NULLS FIRST,i.study_id
      `, params);
      const { rows: reports } = await tx.query(`
        SELECT r.report_id AS id, r.study_id AS "studyId", r.version, r.critical,r.findings,r.impression,
          r.amendment_reason AS reason, r.draft_revision AS revision, r.authored_by_user AS "authoredById",
          author.username::text AS "authoredBy", r.signed_at AS "signedAt",
          coalesce(signer.username::text,legacy.display_name) AS "signedBy"
        FROM imaging_report r JOIN imaging_study i USING (facility_id,study_id)
        LEFT JOIN app_user author ON author.facility_id=r.facility_id AND author.user_id=r.authored_by_user
        LEFT JOIN app_user signer ON signer.facility_id=r.facility_id AND signer.user_id=r.signed_by_user
        LEFT JOIN staff legacy ON legacy.facility_id=r.facility_id AND legacy.staff_id=r.signed_by
        WHERE i.facility_id=$1 AND i.order_id=$2 ORDER BY r.version DESC,r.report_id
      `, params);
      return { order, studies, reports };
    });
  }

  async analytes(actor: SessionUser, search: string, offset: number) {
    requireDiagnosticRole(actor, "lab");
    const { rows: [result] } = await this.db.query<{ analytes: unknown[]; total: number }>(`
      WITH matches AS (
        SELECT analyte_id AS id, code, name, unit, ref_low::text AS "refLow", ref_high::text AS "refHigh"
        FROM lab_analyte WHERE facility_id=$1 AND ($2='' OR strpos(lower(code || ' ' || name),lower($2)) > 0)
      ), page AS (SELECT * FROM matches ORDER BY name,id LIMIT 25 OFFSET $3)
      SELECT coalesce(jsonb_agg(to_jsonb(page) ORDER BY name,id),'[]') AS analytes,
        (SELECT count(*)::int FROM matches) AS total FROM page
    `, [actor.facility.id, search, offset]);
    return result!;
  }
}
