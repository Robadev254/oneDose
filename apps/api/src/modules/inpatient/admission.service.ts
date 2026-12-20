import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import { verifyPatient } from "../../common/patient-identifiers.js";
import { lockVisit, recordEhrAudit, requireOpenVisit } from "../ehr/ehr-access.js";
import type { SessionUser } from "../identity/identity.types.js";
import { changeBed, inpatientAccess, inpatientCommand, lockBeds } from "./inpatient-access.js";

type Request = { wardId: string; bedId: string | null; status: string };

@Injectable()
export class AdmissionService {
  constructor(private readonly db: Database) {}

  request(actor: SessionUser, visitId: string, input: { wardId: string; reason: string }, commandId: string) {
    inpatientAccess(actor, ["doctor"]);
    return inpatientCommand(this.db, actor, commandId, `request:${visitId}`, input, async (tx) => {
      const facilityId = actor.facility.id;
      const visit = await lockVisit(tx, actor, visitId);
      requireOpenVisit(visit);
      await this.requireActivePatient(tx, facilityId, visit.patientId);
      await this.requireNoAdmission(tx, facilityId, visit.patientId);
      const pending = await tx.query(`
        SELECT 1 FROM inpatient_request r JOIN visit v USING (facility_id,visit_id)
        WHERE r.facility_id=$1 AND v.patient_id=$2 AND r.status IN ('requested','reserved') LIMIT 1
      `, [facilityId, visit.patientId]);
      if (pending.rowCount) throw new ConflictException("This patient already has a pending admission request.");
      const { rows: [created] } = await tx.query<{ id: string }>(`
        INSERT INTO inpatient_request (facility_id,visit_id,requested_ward_id,requested_by_user,reason)
        SELECT facility_id,$2,ward_id,$4,$5 FROM ward WHERE facility_id=$1 AND ward_id=$3 RETURNING request_id AS id
      `, [facilityId, visitId, input.wardId, actor.id, input.reason]);
      if (!created) throw new NotFoundException("Ward not found.");
      await recordEhrAudit(tx, actor, {
        action: "inpatient.admission_requested", entity: "inpatient_request", entityId: created.id, patientId: visit.patientId,
      });
      return created.id;
    });
  }

  reserve(actor: SessionUser, requestId: string, input: { bedId: string; revision: number }, commandId: string) {
    inpatientAccess(actor, ["registrar", "nurse"]);
    return inpatientCommand(this.db, actor, commandId, `reserve:${requestId}`, input, async (tx) => {
      const { request, visit, facilityId } = await this.lockRequest(tx, actor, requestId);
      requireOpenVisit(visit);
      if (request.status !== "requested") throw new ConflictException("This request is no longer waiting for a bed.");
      const bed = (await lockBeds(tx, facilityId, [input.bedId])).get(input.bedId)!;
      if (bed.wardId !== request.wardId) throw new ConflictException("Choose a bed in the requested ward.");
      if (bed.revision !== input.revision) throw new ConflictException("Bed availability changed. Refresh the ward board.");
      await changeBed(tx, facilityId, input.bedId, "free", "reserved");
      await tx.query(`
        UPDATE inpatient_request SET status='reserved',bed_id=$3,reserved_by_user=$4,reserved_at=clock_timestamp()
        WHERE facility_id=$1 AND request_id=$2
      `, [facilityId, requestId, input.bedId, actor.id]);
      await recordEhrAudit(tx, actor, {
        action: "inpatient.bed_reserved", entity: "inpatient_request", entityId: requestId, patientId: visit.patientId,
        details: { bedId: input.bedId },
      });
      return requestId;
    });
  }

  changeRequest(actor: SessionUser, requestId: string, input: { action: "release" | "cancel"; bedId: string | null; reason: string | null },
    commandId: string) {
    inpatientAccess(actor, input.action === "release" ? ["registrar", "nurse"] : ["doctor"]);
    return inpatientCommand(this.db, actor, commandId, `request-state:${requestId}`, input, async (tx) => {
      const { request, visit, facilityId } = await this.lockRequest(tx, actor, requestId);
      if (request.bedId !== input.bedId || !["requested","reserved"].includes(request.status)
          || (input.action === "release" && request.status !== "reserved")) {
        throw new ConflictException("The request or reservation changed. Refresh before continuing.");
      }
      if (request.bedId) await changeBed(tx, facilityId, request.bedId, "reserved", "free");
      if (input.action === "cancel") {
        await tx.query(`
          UPDATE inpatient_request SET status='cancelled',bed_id=NULL,reserved_by_user=NULL,reserved_at=NULL,
            cancelled_by_user=$3,cancelled_at=clock_timestamp(),cancellation_reason=$4 WHERE facility_id=$1 AND request_id=$2
        `, [facilityId, requestId, actor.id, input.reason]);
      } else {
        await tx.query(`
          UPDATE inpatient_request SET status='requested',bed_id=NULL,reserved_by_user=NULL,reserved_at=NULL
          WHERE facility_id=$1 AND request_id=$2
        `, [facilityId, requestId]);
      }
      await recordEhrAudit(tx, actor, {
        action: input.action === "cancel" ? "inpatient.request_cancelled" : "inpatient.reservation_released",
        entity: "inpatient_request", entityId: requestId, patientId: visit.patientId,
        details: request.bedId ? { bedId: request.bedId } : {},
      });
      return requestId;
    });
  }

  admit(actor: SessionUser, requestId: string, input: { bedId: string; mrn: string; identityCheck: string }, commandId: string) {
    inpatientAccess(actor, ["nurse"]);
    return inpatientCommand(this.db, actor, commandId, `admit:${requestId}`, input, async (tx) => {
      const { request, visit, facilityId } = await this.lockRequest(tx, actor, requestId);
      requireOpenVisit(visit);
      if (request.status !== "reserved" || request.bedId !== input.bedId) {
        throw new ConflictException("Confirm the current bed reservation before accepting the patient.");
      }
      await this.requireActivePatient(tx, facilityId, visit.patientId);
      await verifyPatient(tx, { facilityId, patientId: visit.patientId }, input);
      await this.requireNoAdmission(tx, facilityId, visit.patientId);
      await changeBed(tx, facilityId, input.bedId, "reserved", "occupied");
      const { rows: [stay] } = await tx.query<{ id: string }>(`
        INSERT INTO admission (facility_id,visit_id,bed_id,request_id,admitted_at,admitted_by_user,responsible_user_id)
        VALUES ($1,$2,$3,$4,clock_timestamp(),$5,$5) RETURNING admission_id AS id
      `, [facilityId, visit.id, input.bedId, requestId, actor.id]);
      await tx.query("UPDATE visit SET type='ipd' WHERE facility_id=$1 AND visit_id=$2", [facilityId, visit.id]);
      await tx.query("UPDATE inpatient_request SET status='admitted' WHERE facility_id=$1 AND request_id=$2", [facilityId, requestId]);
      await tx.query(`
        UPDATE queue_ticket SET status=CASE WHEN status='in_service' THEN 'done' ELSE 'cancelled' END,
          updated_at=clock_timestamp(),version=version+1
        WHERE facility_id=$1 AND visit_id=$2 AND status IN ('waiting','called','in_service','skipped')
      `, [facilityId, visit.id]);
      await recordEhrAudit(tx, actor, {
        action: "inpatient.admission_received", entity: "admission", entityId: stay!.id, patientId: visit.patientId,
        details: { bedId: input.bedId, requestId },
      });
      return stay!.id;
    });
  }

  clean(actor: SessionUser, bedId: string, revision: number, commandId: string) {
    inpatientAccess(actor, ["nurse"]);
    return inpatientCommand(this.db, actor, commandId, `clean:${bedId}`, { revision }, async (tx) => {
      const facilityId = actor.facility.id;
      const bed = (await lockBeds(tx, facilityId, [bedId])).get(bedId)!;
      if (bed.revision !== revision) throw new ConflictException("Bed availability changed. Refresh the ward board.");
      await changeBed(tx, facilityId, bedId, "cleaning", "free");
      await recordEhrAudit(tx, actor, { action: "inpatient.bed_ready", entity: "bed", entityId: bedId, patientId: null });
      return bedId;
    });
  }

  private async lockRequest(tx: PoolClient, actor: SessionUser, requestId: string) {
    const facilityId = actor.facility.id;
    const { rows: [source] } = await tx.query<{ visitId: string }>(`
      SELECT visit_id AS "visitId" FROM inpatient_request WHERE facility_id=$1 AND request_id=$2
    `, [facilityId, requestId]);
    if (!source) throw new NotFoundException("Admission request not found.");
    const visit = await lockVisit(tx, actor, source.visitId);
    const { rows: [request] } = await tx.query<Request>(`
      SELECT requested_ward_id AS "wardId", bed_id AS "bedId",status
      FROM inpatient_request WHERE facility_id=$1 AND request_id=$2 FOR NO KEY UPDATE
    `, [facilityId, requestId]);
    return { facilityId, visit, request: request! };
  }

  private async requireActivePatient(tx: PoolClient, facilityId: string, patientId: string) {
    const patient = await tx.query("SELECT 1 FROM patient WHERE facility_id=$1 AND patient_id=$2 AND status='active'", [facilityId, patientId]);
    if (!patient.rowCount) throw new ConflictException("Only an active patient can be admitted.");
  }

  private async requireNoAdmission(tx: PoolClient, facilityId: string, patientId: string) {
    const existing = await tx.query(`
      SELECT 1 FROM admission a JOIN visit v USING (facility_id,visit_id)
      WHERE a.facility_id=$1 AND v.patient_id=$2 AND a.discharged_at IS NULL LIMIT 1
    `, [facilityId, patientId]);
    if (existing.rowCount) throw new ConflictException("This patient already has an active admission.");
  }
}
