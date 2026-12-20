import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import { diagnosticAudit, lockDiagnosticOrder, requireDiagnosticRole } from "./diagnostics-access.js";
import type { DiagnosticKind } from "./diagnostics-access.js";
import type { reviewInput } from "./diagnostics.validation.js";

@Injectable()
export class DiagnosticReviewService {
  constructor(private readonly db: Database) {}

  async inbox(actor: SessionUser, state: string, search: string, critical: boolean, offset: number) {
    requireDiagnosticRole(actor, "ehr");
    const { rows: [result] } = await this.db.query<{ results: unknown[]; total: number }>(`
      WITH matches AS (
        SELECT d.id,d.kind,d.version,d.critical,d.review_status AS "reviewStatus",
          d.released_at AS "releasedAt",d.latest,o.visit_id AS "visitId", v.visit_no AS "visitNumber",
          coalesce(o.catalogue_snapshot->>'name',s.name,'Diagnostic order') AS "orderName",
          coalesce(a.name, i.accession_no) AS source,
          concat_ws(' ', p.first_name, p.last_name) AS "patientName", p.mrn
        FROM released_diagnostic_version d
        JOIN order_item o USING (facility_id,order_id)
        JOIN visit v USING (facility_id,visit_id) JOIN patient p USING (facility_id,patient_id)
        LEFT JOIN service_catalogue s ON s.facility_id=o.facility_id AND s.service_id=o.service_id
        LEFT JOIN lab_result l ON d.kind='lab' AND l.facility_id=d.facility_id AND l.result_id=d.id
        LEFT JOIN lab_analyte a ON a.facility_id=l.facility_id AND a.analyte_id=l.analyte_id
        LEFT JOIN imaging_report r ON d.kind='imaging' AND r.facility_id=d.facility_id AND r.report_id=d.id
        LEFT JOIN imaging_study i ON i.facility_id=r.facility_id AND i.study_id=r.study_id
        WHERE d.facility_id=$1 AND (d.latest OR (d.review_status='follow_up' AND $2 IN ('follow_up','all')))
          AND o.status<>'cancelled' AND v.status<>'cancelled'
          AND p.deleted_at IS NULL AND p.status<>'merged'
          AND ($2='all' OR d.review_status=$2) AND (NOT $4 OR d.critical)
          AND ($3='' OR strpos(lower(concat_ws(' ',p.mrn,p.first_name,p.last_name,v.visit_no,
            o.catalogue_snapshot->>'name',s.name,a.name,i.accession_no)),lower($3)) > 0)
      ), page AS (SELECT * FROM matches ORDER BY critical DESC, "releasedAt" DESC,id LIMIT 25 OFFSET $5)
      SELECT coalesce(jsonb_agg(to_jsonb(page) ORDER BY critical DESC, "releasedAt" DESC,id),'[]') AS results,
          (SELECT count(*)::int FROM matches) AS total FROM page
    `, [actor.facility.id, state, search, critical, offset]);
    return result!;
  }

  review(actor: SessionUser, visitId: string, kind: DiagnosticKind, resultId: string, input: ReturnType<typeof reviewInput>) {
    requireDiagnosticRole(actor, "ehr");
    const facilityId = actor.facility.id;
    return this.db.transaction(async (tx) => {
      const { rows: [release] } = await tx.query<{ orderId: string }>(`
        SELECT d.order_id AS "orderId" FROM released_diagnostic_version d JOIN order_item o USING (facility_id,order_id)
        WHERE d.facility_id=$1 AND o.visit_id=$2 AND d.kind=$3 AND d.id=$4
      `, [facilityId, visitId, kind, resultId]);
      if (!release) throw new NotFoundException("Released diagnostic result not found.");
      const order = await lockDiagnosticOrder(tx, actor, release.orderId, kind, { allowLegacy: true, visitId });
      const { rows: [current] } = await tx.query<{ latest: boolean; status: string }>(`
        SELECT latest,review_status AS status FROM released_diagnostic_version WHERE facility_id=$1 AND kind=$2 AND id=$3
      `, [facilityId, kind, resultId]);
      if (!current) throw new NotFoundException("Released diagnostic result not found.");
      if (input.action === "acknowledge" && !current.latest) {
        throw new ConflictException("A newer version is available. Acknowledge the latest release.");
      }
      // The identifier is selected from the two supported diagnostic kinds.
      const column = kind === "lab" ? "lab_result_id" : "imaging_report_id";
      if (input.action === "acknowledge") {
        if (current.status !== "pending") throw new ConflictException("This version has already been acknowledged.");
        await tx.query(`
          INSERT INTO diagnostic_result_review (facility_id, ${column}, acknowledged_at, acknowledged_by_user, follow_up_plan)
          VALUES ($1,$2,clock_timestamp(),$3,$4)
        `, [facilityId, resultId, actor.id, input.plan]);
      } else {
        if (current.status !== "follow_up") throw new ConflictException("There is no open follow-up for this version.");
        await tx.query(`
          UPDATE diagnostic_result_review SET closed_at=clock_timestamp(),closed_by_user=$3,outcome=$4
          WHERE facility_id=$1 AND ${column}=$2
        `, [facilityId, resultId, actor.id, input.outcome]);
      }
      await diagnosticAudit(tx, order, input.action === "acknowledge" ? "result_acknowledged" : "follow_up_closed",
        kind === "lab" ? "lab_result" : "imaging_report", resultId);
      return { id: resultId };
    });
  }
}
