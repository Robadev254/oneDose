import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { verifyPatient } from "../../common/patient-identifiers.js";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import {
  checkDraftLineage, checkDraftReason, checkRevision, diagnosticAudit, duplicateCode,
  lockDiagnosticOrder, orderParams, requireDiagnosticRole,
} from "./diagnostics-access.js";
import type { OrderContext } from "./diagnostics-access.js";
import type { imagingDraftInput, performInput, rescheduleInput, scheduleInput } from "./diagnostics.validation.js";

interface Study {
  id: string;
  status: string;
  accession: string;
  scheduledAt: Date | null;
}
interface ReportVersion {
  id: string;
  version: number;
  revision: number;
  authoredBy: string | null;
  signedBy: string | null;
  releasedAt: Date | null;
}
const studyRows = `SELECT study_id AS id,status,accession_no AS accession,scheduled_at AS "scheduledAt"
  FROM imaging_study WHERE facility_id=$1 AND order_id=$2`;
const reportRows = `SELECT report_id AS id,version,draft_revision AS revision,authored_by_user AS "authoredBy",
  signed_by_user AS "signedBy",signed_at AS "releasedAt" FROM imaging_report WHERE facility_id=$1 AND study_id=$2`;

@Injectable()
export class ImagingService {
  constructor(private readonly db: Database) {}

  schedule(actor: SessionUser, orderId: string, input: ReturnType<typeof scheduleInput>) {
    return this.mutate(actor, orderId, async (tx, order) => {
      const params = orderParams(order);
      const { rows: existing } = await tx.query<Study>(studyRows, params);
      const [study] = existing;
      if (existing.length > 1 || (study && (study.status !== "requested" || study.accession.toUpperCase() !== input.accession))) {
        throw new ConflictException("This order already has an imaging study.");
      }
      if (!study) {
        const matching = await tx.query("SELECT 1 FROM imaging_study WHERE facility_id=$1 AND upper(accession_no)=$2", [order.facilityId, input.accession]);
        if (matching.rowCount) throw new ConflictException("This accession is already in use.");
      }
      const scheduledAt = await this.scheduledInstant(tx, actor, input.scheduledAt);
      const saved = study ? await tx.query<{ id: string }>(`
        UPDATE imaging_study SET status='scheduled',modality=$4,scheduled_at=$5,scheduled_by_user=$6
        WHERE facility_id=$1 AND order_id=$2 AND study_id=$3 RETURNING study_id AS id
      `, [...params, study.id, input.modality, scheduledAt, actor.id]) : await tx.query<{ id: string }>(`
        INSERT INTO imaging_study (facility_id,order_id,accession_no,modality,scheduled_at,scheduled_by_user,status)
        VALUES ($1,$2,$3,$4,$5,$6,'scheduled') RETURNING study_id AS id
      `, [...params, input.accession, input.modality, scheduledAt, actor.id]);
      const id = saved.rows[0]!.id;
      await diagnosticAudit(tx, order, "study_scheduled", "imaging_study", id);
      return { id };
    }).catch((error: unknown) => duplicateCode(error, "This accession is already in use."));
  }

  reschedule(actor: SessionUser, orderId: string, studyId: string, input: ReturnType<typeof rescheduleInput>) {
    return this.mutate(actor, orderId, async (tx, order) => {
      const study = await this.study(tx, order, studyId);
      if (study.status !== "scheduled" || study.scheduledAt?.toISOString() !== input.expectedScheduledAt) {
        throw new ConflictException("This schedule changed. Refresh before rescheduling.");
      }
      const scheduledAt = await this.scheduledInstant(tx, actor, input.scheduledAt);
      await tx.query(`
        UPDATE imaging_study SET scheduled_at=$4,scheduled_by_user=$5 WHERE facility_id=$1 AND order_id=$2 AND study_id=$3
      `, [...orderParams(order), studyId, scheduledAt, actor.id]);
      await diagnosticAudit(tx, order, "study_rescheduled", "imaging_study", studyId);
      return { id: studyId };
    });
  }

  perform(actor: SessionUser, orderId: string, studyId: string, input: ReturnType<typeof performInput>) {
    return this.mutate(actor, orderId, async (tx, order) => {
      const study = await this.study(tx, order, studyId);
      if (study.status !== "scheduled") throw new ConflictException("Schedule the study before recording performance.");
      if (study.accession.toUpperCase() !== input.accession) throw new ConflictException("The accession does not match this study.");
      await verifyPatient(tx, order, input);
      await tx.query(`
        UPDATE imaging_study SET status='performed',study_uid=$4,performed_at=clock_timestamp(),performed_by_user=$5
        WHERE facility_id=$1 AND order_id=$2 AND study_id=$3
      `, [...orderParams(order), studyId, input.studyReference, actor.id]);
      await diagnosticAudit(tx, order, "study_performed", "imaging_study", studyId);
      return { id: studyId };
    });
  }

  saveDraft(actor: SessionUser, orderId: string, studyId: string, reportId: string | null, input: ReturnType<typeof imagingDraftInput>) {
    return this.mutate(actor, orderId, async (tx, order) => {
      await this.requirePerformed(tx, order, studyId);
      const params = [order.facilityId, studyId];
      if (reportId) {
        const draft = await this.report(tx, params, reportId);
        if (draft.releasedAt) throw new ConflictException("Create an addendum to change a signed report.");
        if (draft.authoredBy && draft.authoredBy !== actor.id) throw new ForbiddenException("Only the draft author can edit this report.");
        checkRevision(draft.revision, input.revision);
        checkDraftReason(draft.version > 1, input.reason);
        await tx.query(`
          UPDATE imaging_report SET findings=$4,impression=$5,critical=$6,amendment_reason=$7,
            draft_revision=draft_revision+1,authored_by_user=$8 WHERE facility_id=$1 AND study_id=$2 AND report_id=$3
        `, [...params, reportId, input.findings, input.impression, input.critical, input.reason, actor.id]);
        await diagnosticAudit(tx, order, "imaging_draft_edited", "imaging_report", reportId);
        return { id: reportId };
      }
      const { rows: [latest] } = await tx.query<ReportVersion>(`${reportRows} ORDER BY version DESC LIMIT 1`, params);
      checkDraftLineage(latest, input.previousId, input.reason);
      const { rows: [draft] } = await tx.query<{ id: string }>(`
        INSERT INTO imaging_report (facility_id,study_id,version,findings,impression,critical,amendment_reason,authored_by_user)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING report_id AS id
      `, [...params, (latest?.version ?? 0) + 1, input.findings, input.impression, input.critical, input.reason, actor.id]);
      await diagnosticAudit(tx, order, latest ? "imaging_addendum_drafted" : "imaging_report_drafted", "imaging_report", draft!.id);
      return draft!;
    });
  }

  sign(actor: SessionUser, orderId: string, studyId: string, reportId: string, revision: number) {
    return this.mutate(actor, orderId, async (tx, order) => {
      await this.requirePerformed(tx, order, studyId);
      const params = [order.facilityId, studyId];
      const draft = await this.report(tx, params, reportId);
      checkRevision(draft.revision, revision);
      if (draft.releasedAt) {
        if (draft.signedBy === actor.id) return { id: reportId };
        throw new ConflictException("This report version is already signed.");
      }
      const newer = await tx.query(`${reportRows} AND version>$3 LIMIT 1`, [...params, draft.version]);
      if (newer.rowCount) throw new ConflictException("Only the current draft can be signed.");
      await tx.query(`
        UPDATE imaging_report SET signed_at=clock_timestamp(),signed_by_user=$4
        WHERE facility_id=$1 AND study_id=$2 AND report_id=$3
      `, [...params, reportId, actor.id]);
      await tx.query(`
        UPDATE imaging_study SET status='reported' WHERE facility_id=$1 AND order_id=$2 AND study_id=$3
      `, [...orderParams(order), studyId]);
      await diagnosticAudit(tx, order, "imaging_report_signed", "imaging_report", reportId);
      return { id: reportId };
    });
  }

  private mutate<T>(actor: SessionUser, id: string, apply: (tx: PoolClient, order: OrderContext) => Promise<T>) {
    requireDiagnosticRole(actor, "imaging");
    return this.db.transaction(async (tx) => {
      const order = await lockDiagnosticOrder(tx, actor, id, "imaging");
      const result = await apply(tx, order);
      await tx.query(`
        WITH progress AS (
          SELECT bool_and(i.status='reported') AS complete,
            bool_or(latest.is_draft) AS drafted
          FROM imaging_study i LEFT JOIN LATERAL (
            SELECT signed_at IS NULL AS is_draft FROM imaging_report
            WHERE facility_id=i.facility_id AND study_id=i.study_id ORDER BY version DESC LIMIT 1
          ) latest ON true
          WHERE i.facility_id=$1 AND i.order_id=$2 AND i.status <> 'cancelled'
        )
        UPDATE order_item o SET status=CASE WHEN progress.drafted THEN 'resulted'
          WHEN progress.complete THEN 'verified' ELSE 'in_progress' END
        FROM progress WHERE o.facility_id=$1 AND o.order_id=$2
      `, orderParams(order));
      return result;
    });
  }

  private async scheduledInstant(tx: PoolClient, actor: SessionUser, value: string) {
    if (value.endsWith("Z")) return value;
    const timezone = new Intl.DateTimeFormat("en", { timeZone: actor.facility.timezone }).resolvedOptions().timeZone;
    const { rows: [time] } = await tx.query<{ instant: Date; valid: boolean }>(`
      SELECT instant,instant AT TIME ZONE $2=$1::timestamp AS valid
      FROM (SELECT $1::timestamp AT TIME ZONE $2 AS instant) scheduled
    `, [value, timezone]);
    if (!time?.valid) throw new BadRequestException("This time does not exist in the facility time zone.");
    return time.instant;
  }

  private async study(tx: PoolClient, order: OrderContext, id: string) {
    const { rows: [study] } = await tx.query<Study>(`${studyRows} AND study_id=$3`, [...orderParams(order), id]);
    if (!study) throw new NotFoundException("Imaging study not found.");
    return study;
  }

  private async requirePerformed(tx: PoolClient, order: OrderContext, id: string) {
    const study = await this.study(tx, order, id);
    if (!["performed", "reported"].includes(study.status)) throw new ConflictException("Record study performance before reporting.");
  }

  private async report(tx: PoolClient, params: string[], id: string) {
    const { rows: [report] } = await tx.query<ReportVersion>(`${reportRows} AND report_id=$3`, [...params, id]);
    if (!report) throw new NotFoundException("Imaging report not found.");
    return report;
  }
}
