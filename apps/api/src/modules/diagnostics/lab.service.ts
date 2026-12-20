import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { verifyPatient } from "../../common/patient-identifiers.js";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import {
  checkDraftLineage, checkDraftReason, checkRevision, diagnosticAudit, duplicateCode,
  lockDiagnosticOrder, orderParams, requireDiagnosticRole, requireNurseCollection,
} from "./diagnostics-access.js";
import type { OrderContext } from "./diagnostics-access.js";
import type { collectInput, custodyInput, labDraftInput } from "./diagnostics.validation.js";

interface LabVersion {
  id: string;
  analyteId: string;
  version: number;
  revision: number;
  enteredBy: string | null;
  verifiedBy: string | null;
  releasedAt: Date | null;
  unit: string | null;
  refLow: string | null;
  refHigh: string | null;
}

const labVersions = `
  SELECT l.result_id AS id, l.analyte_id AS "analyteId", l.version, l.draft_revision AS revision,
    coalesce(l.entered_by_user, legacy.user_id) AS "enteredBy",
    l.verified_by_user AS "verifiedBy", l.verified_at AS "releasedAt", l.unit,
    l.ref_low::text AS "refLow", l.ref_high::text AS "refHigh"
  FROM lab_result l LEFT JOIN staff legacy ON legacy.facility_id=l.facility_id AND legacy.staff_id=l.entered_by
  WHERE l.facility_id=$1 AND l.order_id=$2 AND l.specimen_id=$3
`;

@Injectable()
export class LabService {
  constructor(private readonly db: Database) {}

  async nursingCustody(actor: SessionUser, visitId: string, orderId: string) {
    requireNurseCollection(actor);
    return this.db.transaction(async (tx) => {
      const order = await lockDiagnosticOrder(tx, actor, orderId, "lab", { visitId });
      const { rows: specimens } = await tx.query(`
        SELECT specimen_id AS id,label_code AS label,type,status,replaces_specimen_id AS "replacesId",
          collected_at AS "collectedAt",rejection_reason AS "rejectionReason"
        FROM specimen WHERE facility_id=$1 AND order_id=$2 ORDER BY collected_at NULLS FIRST,specimen_id
      `, orderParams(order));
      await diagnosticAudit(tx, order, "specimen_custody_viewed", "order_item", orderId);
      return { specimens };
    });
  }

  collect(actor: SessionUser, orderId: string, input: ReturnType<typeof collectInput>, visitId?: string) {
    return this.mutate(actor, orderId, async (tx, order) => {
      await verifyPatient(tx, order, input);
      if (input.replacesId) {
        const rejected = await this.specimen(tx, order, input.replacesId);
        if (rejected.status !== "rejected") throw new ConflictException("Select a rejected specimen to recollect.");
        const replacement = await tx.query(`
          SELECT 1 FROM specimen WHERE facility_id=$1 AND order_id=$2 AND replaces_specimen_id=$3
        `, [...orderParams(order), input.replacesId]);
        if (replacement.rowCount) throw new ConflictException("This rejected specimen already has a replacement.");
      }
      const { rows: [label] } = await tx.query<{ id: string; orderId: string; status: string }>(`
        SELECT specimen_id AS id, order_id AS "orderId", status FROM specimen
        WHERE facility_id=$1 AND upper(label_code)=$2 ORDER BY (label_code=$2) DESC LIMIT 1
      `, [order.facilityId, input.label]);
      if (label && (label.orderId !== orderId || label.status !== "ordered" || input.replacesId)) {
        throw new ConflictException("This specimen label is already in use.");
      }
      const result = label ? await tx.query<{ id: string }>(`
        UPDATE specimen SET type=$4,status='collected',collected_at=clock_timestamp(),collected_by_user=$5
        WHERE facility_id=$1 AND order_id=$2 AND specimen_id=$3 AND status='ordered' RETURNING specimen_id AS id
      `, [...orderParams(order), label.id, input.type, actor.id]) : await tx.query<{ id: string }>(`
        INSERT INTO specimen (facility_id,order_id,label_code,type,status,collected_at,collected_by_user,replaces_specimen_id)
        VALUES ($1,$2,$3,$4,'collected',clock_timestamp(),$5,$6) RETURNING specimen_id AS id
      `, [...orderParams(order), input.label, input.type, actor.id, input.replacesId]);
      const id = result.rows[0]!.id;
      await diagnosticAudit(tx, order, input.replacesId ? "specimen_recollected" : "specimen_collected", "specimen", id);
      return { id };
    }, visitId).catch((error: unknown) => duplicateCode(error, "This specimen label or replacement is already in use."));
  }

  custody(actor: SessionUser, orderId: string, specimenId: string, input: ReturnType<typeof custodyInput>) {
    return this.mutate(actor, orderId, async (tx, order) => {
      const specimen = await this.specimen(tx, order, specimenId);
      if (specimen.label.toUpperCase() !== input.label) throw new ConflictException("The label does not match this specimen.");
      if (specimen.status !== "collected") throw new ConflictException("Only a collected specimen can be received or rejected.");
      const params = [...orderParams(order), specimenId, actor.id];
      if (input.action === "receive") {
        await tx.query(`
          UPDATE specimen SET status='received',received_at=clock_timestamp(),received_by_user=$4
          WHERE facility_id=$1 AND order_id=$2 AND specimen_id=$3
        `, params);
      } else {
        await tx.query(`
          UPDATE specimen SET status='rejected',rejected_at=clock_timestamp(),rejected_by_user=$4,rejection_reason=$5
          WHERE facility_id=$1 AND order_id=$2 AND specimen_id=$3
        `, [...params, input.reason]);
      }
      await diagnosticAudit(tx, order, input.action === "receive" ? "specimen_received" : "specimen_rejected", "specimen", specimenId);
      return { id: specimenId };
    });
  }

  saveDraft(actor: SessionUser, orderId: string, specimenId: string, draftId: string | null, input: ReturnType<typeof labDraftInput>) {
    return this.mutate(actor, orderId, async (tx, order) => {
      if ((await this.specimen(tx, order, specimenId)).status !== "received") {
        throw new ConflictException("Receive the specimen before entering results.");
      }
      const params = [...orderParams(order), specimenId];
      if (draftId) {
        const draft = await this.version(tx, params, draftId);
        if (draft.releasedAt) throw new ConflictException("Create an amendment to change a verified result.");
        if (draft.enteredBy !== actor.id) throw new ForbiddenException("Only the draft author can edit this result.");
        checkRevision(draft.revision, input.revision);
        checkDraftReason(draft.version > 1, input.reason);
        await tx.query(`
          UPDATE lab_result SET value=$5,flag=$6,amendment_reason=$7,draft_revision=draft_revision+1
          WHERE facility_id=$1 AND order_id=$2 AND specimen_id=$3 AND result_id=$4
        `, [...params, draftId, input.value, input.flag, input.reason]);
        await diagnosticAudit(tx, order, "lab_draft_edited", "lab_result", draftId);
        return { id: draftId };
      }
      const { rows: [latest] } = await tx.query<LabVersion>(`
        ${labVersions} AND l.analyte_id=$4 ORDER BY l.version DESC LIMIT 1
      `, [...params, input.analyteId]);
      checkDraftLineage(latest, input.previousId, input.reason);
      const { rows: [analyte] } = await tx.query<Pick<LabVersion, "unit" | "refLow" | "refHigh">>(`
        SELECT unit,ref_low::text AS "refLow",ref_high::text AS "refHigh"
        FROM lab_analyte WHERE facility_id=$1 AND analyte_id=$2
      `, [order.facilityId, input.analyteId]);
      if (!analyte) throw new NotFoundException("Analyte not found.");
      const { unit, refLow, refHigh } = latest ?? analyte;
      const { rows: [draft] } = await tx.query<{ id: string }>(`
        INSERT INTO lab_result (
          facility_id,order_id,specimen_id,analyte_id,value,flag,unit,ref_low,ref_high,version,
          entered_by_user,entered_at,amendment_reason
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,clock_timestamp(),$12) RETURNING result_id AS id
      `, [...params, input.analyteId, input.value, input.flag, unit, refLow, refHigh, (latest?.version ?? 0) + 1, actor.id, input.reason]);
      await diagnosticAudit(tx, order, latest ? "lab_amendment_drafted" : "lab_result_drafted", "lab_result", draft!.id);
      return draft!;
    });
  }

  verify(actor: SessionUser, orderId: string, specimenId: string, resultId: string, revision: number) {
    return this.mutate(actor, orderId, async (tx, order) => {
      if ((await this.specimen(tx, order, specimenId)).status !== "received") throw new ConflictException("The specimen has not been received.");
      const params = [...orderParams(order), specimenId];
      const draft = await this.version(tx, params, resultId);
      checkRevision(draft.revision, revision);
      if (draft.releasedAt) {
        if (draft.verifiedBy === actor.id) return { id: resultId };
        throw new ConflictException("This result version is already verified.");
      }
      if (draft.enteredBy === actor.id) throw new ForbiddenException("A different lab user must verify the result.");
      const latest = await tx.query(`
        SELECT 1 FROM lab_result WHERE facility_id=$1 AND order_id=$2 AND specimen_id=$3
          AND analyte_id=$4 AND version>$5
      `, [...params, draft.analyteId, draft.version]);
      if (latest.rowCount) throw new ConflictException("Only the current draft can be verified.");
      await tx.query(`
        UPDATE lab_result SET verified_at=clock_timestamp(),verified_by_user=$5
        WHERE facility_id=$1 AND order_id=$2 AND specimen_id=$3 AND result_id=$4
      `, [...params, resultId, actor.id]);
      await diagnosticAudit(tx, order, "lab_result_verified", "lab_result", resultId);
      return { id: resultId };
    });
  }

  private mutate<T>(actor: SessionUser, id: string, apply: (tx: PoolClient, order: OrderContext) => Promise<T>, visitId?: string) {
    if (visitId) requireNurseCollection(actor);
    else requireDiagnosticRole(actor, "lab");
    return this.db.transaction(async (tx) => {
      const order = await lockDiagnosticOrder(tx, actor, id, "lab", { visitId });
      const result = await apply(tx, order);
      await tx.query(`
        WITH custody AS (
          SELECT bool_or(s.status='collected') AS collected,bool_or(s.status='received') AS received,
            bool_and((s.status='received' AND EXISTS (
              SELECT 1 FROM lab_result l WHERE l.facility_id=s.facility_id AND l.order_id=s.order_id
                 AND l.specimen_id=s.specimen_id AND l.verified_at IS NOT NULL
            )) OR (s.status='rejected' AND EXISTS (
              SELECT 1 FROM specimen replacement WHERE replacement.facility_id=s.facility_id
                AND replacement.order_id=s.order_id AND replacement.replaces_specimen_id=s.specimen_id
            ))) AS complete
          FROM specimen s WHERE s.facility_id=$1 AND s.order_id=$2
        )
        UPDATE order_item o SET status=CASE
          WHEN EXISTS (SELECT 1 FROM lab_result l WHERE l.facility_id=$1 AND l.order_id=$2 AND l.verified_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM lab_result newer WHERE newer.facility_id=l.facility_id AND newer.order_id=l.order_id
              AND newer.specimen_id=l.specimen_id AND newer.analyte_id=l.analyte_id AND newer.version>l.version))
          THEN 'resulted'
          WHEN custody.complete THEN 'verified'
          WHEN custody.received THEN 'in_progress'
          WHEN custody.collected THEN 'collected'
          ELSE 'in_progress' END
        FROM custody WHERE o.facility_id=$1 AND o.order_id=$2
      `, orderParams(order));
      return result;
    });
  }

  private async specimen(tx: PoolClient, order: OrderContext, id: string) {
    const { rows: [specimen] } = await tx.query<{ status: string; label: string }>(`
      SELECT status,label_code AS label FROM specimen WHERE facility_id=$1 AND order_id=$2 AND specimen_id=$3
    `, [...orderParams(order), id]);
    if (!specimen) throw new NotFoundException("Specimen not found.");
    return specimen;
  }

  private async version(tx: PoolClient, params: string[], id: string) {
    const { rows: [version] } = await tx.query<LabVersion>(`${labVersions} AND l.result_id=$4`, [...params, id]);
    if (!version) throw new NotFoundException("Laboratory result not found.");
    return version;
  }
}
