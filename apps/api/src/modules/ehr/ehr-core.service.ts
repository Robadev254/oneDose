import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient, QueryResultRow } from "pg";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import { lockVisit, recordEhrAudit, requireOpenVisit } from "./ehr-access.js";
import type { ClinicalVisit } from "./ehr-access.js";
import type { Allergy, AllergyInput, AllergyStatus, ClinicalNote, NoteKind, SoapInput, VisitSummary, VitalsInput, VitalSign, WorklistStatus } from "./ehr-core.types.js";

const pageSize = 25;
const visitPatient = "FROM visit v JOIN patient p USING (facility_id, patient_id)";
const chartable = "p.deleted_at IS NULL AND p.status <> 'merged'";
const visitRows = `
  SELECT v.visit_id AS id, v.visit_no AS "visitNo", v.type, v.status, v.opened_at AS "openedAt",
    v.clinical_completed_at AS "clinicalCompletedAt", coalesce(inpatient.ward_name,d.name) AS "departmentName",
    inpatient.admission_id AS "admissionId",pending_admission.request_id AS "admissionRequestId",
    jsonb_build_object('id',p.patient_id,'mrn',p.mrn,'firstName',p.first_name,'lastName',p.last_name,
      'dob',to_char(p.dob,'YYYY-MM-DD'),'sex',p.sex,'identityStatus',p.identity_status) AS patient
  ${visitPatient}
  LEFT JOIN appointment a ON a.facility_id=v.facility_id AND a.appointment_id=v.appointment_id
  LEFT JOIN LATERAL (
    SELECT q.department_id FROM queue_ticket q
    WHERE q.facility_id=v.facility_id AND q.visit_id=v.visit_id
    ORDER BY (q.status IN ('waiting','called','in_service','skipped')) DESC, q.updated_at DESC, q.ticket_id DESC
    LIMIT 1
  ) current_ticket ON true
  LEFT JOIN department d ON d.facility_id=v.facility_id
    AND d.department_id=coalesce(current_ticket.department_id,a.department_id)
  LEFT JOIN LATERAL (
    SELECT w.name AS ward_name,stay.admission_id FROM admission stay
    JOIN bed b ON b.facility_id=stay.facility_id AND b.bed_id=stay.bed_id
    JOIN ward w ON w.facility_id=b.facility_id AND w.ward_id=b.ward_id
    WHERE v.type='ipd' AND stay.facility_id=v.facility_id AND stay.visit_id=v.visit_id
    ORDER BY (stay.discharged_at IS NULL) DESC,stay.admitted_at DESC,stay.admission_id DESC LIMIT 1
  ) inpatient ON true
  LEFT JOIN LATERAL (
    SELECT r.request_id FROM inpatient_request r WHERE r.facility_id=v.facility_id AND r.visit_id=v.visit_id
      AND r.status IN ('requested','reserved') LIMIT 1
  ) pending_admission ON true`;
const noteFrom = `FROM encounter_note n
  LEFT JOIN staff s ON s.facility_id=n.facility_id AND s.staff_id=n.staff_id
  LEFT JOIN app_user u ON u.facility_id=n.facility_id AND u.user_id=coalesce(n.author_user_id,s.user_id)`;
const noteRows = `SELECT n.note_id AS id, n.note_key AS "noteKey", n.kind, n.version, n.revision, n.soap, n.diagnoses,
    n.created_at AS "createdAt", n.signed_at AS "signedAt", u.user_id AS "authorId",
    coalesce(s.display_name,u.username::text) AS "authorName", n.addendum, n.amendment_reason AS "amendmentReason",
    NOT EXISTS (SELECT 1 FROM encounter_note newer WHERE newer.facility_id=n.facility_id
      AND newer.visit_id=n.visit_id AND newer.note_key=n.note_key AND newer.version>n.version) AS "latestVersion"
  ${noteFrom}`;
const vitalRows = `SELECT v.vital_id AS id, v.taken_at AS "takenAt",
    v.temp_c::float8 AS "tempC", v.systolic, v.diastolic, v.heart_rate AS "heartRate", v.resp_rate AS "respRate",
    v.spo2::float8 AS spo2, v.weight_kg::float8 AS "weightKg", v.height_cm::float8 AS "heightCm",
    u.user_id AS "recordedById", coalesce(s.display_name,u.username::text) AS "recordedBy"
  FROM vital_sign v
  LEFT JOIN staff s ON s.facility_id=v.facility_id AND s.staff_id=v.taken_by
  LEFT JOIN app_user u ON u.facility_id=v.facility_id AND u.user_id=coalesce(v.recorded_by_user_id,s.user_id)`;
const allergyRows = `SELECT a.allergy_id AS id, a.substance, a.reaction, a.severity, a.status,
    a.recorded_at AS "recordedAt", a.recorded_by_user_id AS "recordedById", u.username::text AS "recordedBy",
    state.reason AS "statusReason"
  FROM allergy a
  LEFT JOIN app_user u ON u.facility_id=a.facility_id AND u.user_id=a.recorded_by_user_id
  LEFT JOIN allergy_status_change state ON state.facility_id=a.facility_id AND state.allergy_id=a.allergy_id
    AND state.status=a.status`;

function noteKind(actor: SessionUser): NoteKind {
  return actor.role === "doctor" ? "soap" : "nursing";
}

function requireNotCancelled(visit: ClinicalVisit) {
  if (visit.status === "cancelled") throw new ConflictException("This visit has been cancelled.");
}

async function count(tx: PoolClient, from: string, where: string, parameters: unknown[]): Promise<number> {
  const { rows: [row] } = await tx.query<{ total: string }>(`SELECT count(*) AS total ${from} ${where}`, parameters);
  return Number(row?.total ?? 0);
}

async function page<T extends QueryResultRow>(tx: PoolClient, select: string, where: string, order: string, parameters: unknown[], offset: number) {
  const result = await tx.query<T>(
    `${select} ${where} ORDER BY ${order} LIMIT ${pageSize} OFFSET $${parameters.length + 1}`,
    [...parameters, offset],
  );
  return result.rows;
}

@Injectable()
export class EhrCoreService {
  constructor(private readonly db: Database) {}

  visits(actor: SessionUser, search: string, status: WorklistStatus, offset: number) {
    return this.db.transaction(async (tx) => {
      const where = `WHERE v.facility_id=$1 AND ${chartable}
        AND ($2='all' OR ($2='open' AND v.status='open' AND v.clinical_completed_at IS NULL)
          OR ($2='completed' AND v.clinical_completed_at IS NOT NULL))
        AND ($3='' OR strpos(lower(p.mrn),lower($3))>0 OR strpos(lower(v.visit_no),lower($3))>0
          OR strpos(lower(p.first_name || ' ' || p.last_name),lower($3))>0)`;
      const parameters = [actor.facility.id, status, search];
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const visits = await page<VisitSummary>(tx, visitRows, where, "v.opened_at DESC, v.visit_id DESC", parameters, offset);
      const total = await count(tx, visitPatient, where, parameters);
      await recordEhrAudit(tx, actor, { action: "ehr.worklist_viewed", entity: "visit", entityId: null, patientId: null, details: { status } });
      return { visits, total };
    });
  }

  chart(actor: SessionUser, visitId: string, noteOffset: number, vitalOffset: number, historyOffset: number) {
    return this.db.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const visit = await this.summary(tx, actor.facility.id, visitId);
      const visitParameters = [actor.facility.id, visitId];
      const patientParameters = [actor.facility.id, visit.patient.id];
      const notesWhere = "WHERE n.facility_id=$1 AND n.visit_id=$2 AND (n.signed_at IS NOT NULL OR u.user_id=$3)";
      const notesParameters = [...visitParameters, actor.id];
      const notes = await page<ClinicalNote>(tx, noteRows, notesWhere, "n.created_at DESC, n.note_id DESC", notesParameters, noteOffset);
      const noteTotal = await count(tx, noteFrom, notesWhere, notesParameters);
      const vitalsWhere = "WHERE v.facility_id=$1 AND v.visit_id=$2";
      const vitals = await page<VitalSign>(tx, vitalRows, vitalsWhere, "v.taken_at DESC, v.vital_id DESC", visitParameters, vitalOffset);
      const vitalTotal = await count(tx, "FROM vital_sign v", vitalsWhere, visitParameters);
      const { rows: allergies } = await tx.query<Allergy>(`${allergyRows} WHERE a.facility_id=$1 AND a.patient_id=$2
        ORDER BY (a.status='active') DESC, a.recorded_at DESC, a.allergy_id DESC`, patientParameters);
      const historyWhere = `WHERE v.facility_id=$1 AND v.patient_id=$2 AND v.visit_id<>$3 AND ${chartable}`;
      const historyParameters = [...patientParameters, visitId];
      const history = await page<VisitSummary>(tx, visitRows, historyWhere, "v.opened_at DESC, v.visit_id DESC", historyParameters, historyOffset);
      const historyTotal = await count(tx, visitPatient, historyWhere, historyParameters);
      await recordEhrAudit(tx, actor, { action: "ehr.chart_viewed", entity: "visit", entityId: visitId, patientId: visit.patient.id });
      return { visit, notes, noteTotal, vitals, vitalTotal, allergies, history, historyTotal };
    });
  }

  addVitals(actor: SessionUser, visitId: string, input: VitalsInput) {
    return this.db.transaction(async (tx) => {
      const visit = await lockVisit(tx, actor, visitId);
      requireOpenVisit(visit);
      const { rows: [vital] } = await tx.query<{ id: string }>(`
        INSERT INTO vital_sign (facility_id,visit_id,recorded_by_user_id,taken_at,temp_c,systolic,diastolic,
          heart_rate,resp_rate,spo2,weight_kg,height_cm) VALUES ($1,$2,$3,coalesce($4::timestamptz,now()),$5,$6,$7,$8,$9,$10,$11,$12)
        RETURNING vital_id AS id
      `, [actor.facility.id, visitId, actor.id, input.takenAt, input.tempC, input.systolic, input.diastolic,
        input.heartRate, input.respRate, input.spo2, input.weightKg, input.heightCm]);
      const { rows: [stored] } = await tx.query<VitalSign>(`${vitalRows} WHERE v.facility_id=$1 AND v.vital_id=$2`, [actor.facility.id, vital!.id]);
      await recordEhrAudit(tx, actor, { action: "ehr.vitals_recorded", entity: "vital_sign", entityId: vital!.id, patientId: visit.patientId });
      return stored!;
    });
  }

  addAllergy(actor: SessionUser, visitId: string, input: AllergyInput) {
    return this.db.transaction(async (tx) => {
      const visit = await lockVisit(tx, actor, visitId);
      requireOpenVisit(visit);
      const parameters = [actor.facility.id, visit.patientId];
      const duplicate = await tx.query(`SELECT 1 FROM allergy WHERE facility_id=$1 AND patient_id=$2
        AND status='active' AND lower(btrim(substance))=lower($3) LIMIT 1`, [...parameters, input.substance]);
      if (duplicate.rowCount) throw new ConflictException("This patient already has an active allergy for that substance.");
      const { rows: [allergy] } = await tx.query<{ id: string }>(`
        INSERT INTO allergy (facility_id,patient_id,recorded_by_user_id,substance,reaction,severity)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING allergy_id AS id
      `, [...parameters, actor.id, input.substance, input.reaction, input.severity]);
      await recordEhrAudit(tx, actor, { action: "ehr.allergy_recorded", entity: "allergy", entityId: allergy!.id, patientId: visit.patientId });
      return this.allergy(tx, actor.facility.id, visit.patientId, allergy!.id);
    });
  }

  changeAllergy(actor: SessionUser, visitId: string, allergyId: string, status: Exclude<AllergyStatus, "active">, reason: string) {
    return this.db.transaction(async (tx) => {
      const visit = await lockVisit(tx, actor, visitId);
      requireOpenVisit(visit);
      const current = await this.allergy(tx, actor.facility.id, visit.patientId, allergyId);
      if (current.status === status || current.status === "entered_in_error") {
        throw new ConflictException("This allergy cannot move to the selected status.");
      }
      await tx.query(`UPDATE allergy SET status=$4 WHERE facility_id=$1 AND patient_id=$2 AND allergy_id=$3`,
        [actor.facility.id, visit.patientId, allergyId, status]);
      await tx.query(`INSERT INTO allergy_status_change (facility_id,allergy_id,previous_status,status,reason,changed_by)
        VALUES ($1,$2,$3,$4,$5,$6)`, [actor.facility.id, allergyId, current.status, status, reason, actor.id]);
      await recordEhrAudit(tx, actor, {
        action: "ehr.allergy_status_changed", entity: "allergy", entityId: allergyId, patientId: visit.patientId,
        details: { previousStatus: current.status, status },
      });
      return this.allergy(tx, actor.facility.id, visit.patientId, allergyId);
    });
  }

  createNote(actor: SessionUser, visitId: string, soap: SoapInput) {
    return this.db.transaction(async (tx) => {
      const visit = await lockVisit(tx, actor, visitId);
      requireOpenVisit(visit);
      const { rows: [note] } = await tx.query<{ id: string }>(`
        INSERT INTO encounter_note (facility_id,visit_id,author_user_id,kind,soap)
        VALUES ($1,$2,$3,$4,$5) RETURNING note_id AS id
      `, [actor.facility.id, visitId, actor.id, noteKind(actor), soap]);
      await recordEhrAudit(tx, actor, { action: "ehr.note_created", entity: "encounter_note", entityId: note!.id, patientId: visit.patientId });
      return this.note(tx, actor.facility.id, visitId, note!.id);
    });
  }

  editNote(actor: SessionUser, visitId: string, noteId: string, revision: number, soap: SoapInput) {
    return this.db.transaction(async (tx) => {
      const visit = await lockVisit(tx, actor, visitId);
      requireNotCancelled(visit);
      await this.draft(tx, actor, visitId, noteId, revision);
      await tx.query(`UPDATE encounter_note SET soap=$4, revision=revision+1
        WHERE facility_id=$1 AND visit_id=$2 AND note_id=$3`, [actor.facility.id, visitId, noteId, soap]);
      await recordEhrAudit(tx, actor, { action: "ehr.note_updated", entity: "encounter_note", entityId: noteId, patientId: visit.patientId });
      return this.note(tx, actor.facility.id, visitId, noteId);
    });
  }

  signNote(actor: SessionUser, visitId: string, noteId: string, revision: number) {
    return this.db.transaction(async (tx) => {
      const visit = await lockVisit(tx, actor, visitId);
      requireNotCancelled(visit);
      const draft = await this.draft(tx, actor, visitId, noteId, revision);
      if (typeof draft.soap.assessment !== "string" || !draft.soap.assessment.trim() ||
        typeof draft.soap.plan !== "string" || !draft.soap.plan.trim()) {
        throw new BadRequestException("Enter the assessment and plan before signing.");
      }
      await tx.query(`UPDATE encounter_note SET signed_at=clock_timestamp(), revision=revision+1
        WHERE facility_id=$1 AND visit_id=$2 AND note_id=$3`, [actor.facility.id, visitId, noteId]);
      await recordEhrAudit(tx, actor, {
        action: "ehr.note_signed", entity: "encounter_note", entityId: noteId, patientId: visit.patientId,
        details: visit.status !== "open" || visit.clinicalCompletedAt ? { lateEntry: "true" } : undefined,
      });
      return this.note(tx, actor.facility.id, visitId, noteId);
    });
  }

  discardNote(actor: SessionUser, visitId: string, noteId: string, revision: number) {
    return this.db.transaction(async (tx) => {
      const visit = await lockVisit(tx, actor, visitId);
      await this.draft(tx, actor, visitId, noteId, revision);
      await tx.query("DELETE FROM encounter_note WHERE facility_id=$1 AND visit_id=$2 AND note_id=$3", [actor.facility.id, visitId, noteId]);
      await recordEhrAudit(tx, actor, { action: "ehr.note_discarded", entity: "encounter_note", entityId: noteId, patientId: visit.patientId });
    });
  }

  amendNote(actor: SessionUser, visitId: string, noteId: string, reason: string, addendum: string) {
    return this.db.transaction(async (tx) => {
      const visit = await lockVisit(tx, actor, visitId);
      requireNotCancelled(visit);
      const current = await this.note(tx, actor.facility.id, visitId, noteId);
      if (!current.signedAt) {
        if (current.authorId !== actor.id) throw new NotFoundException("Note not found.");
        throw new ConflictException("Sign the draft before authoring an addendum.");
      }
      if (current.kind !== noteKind(actor)) throw new ForbiddenException("Only a clinician with this note's role can add an amendment.");
      if (!current.latestVersion) throw new ConflictException("Open the latest version of this note to add an amendment.");
      const { rows: [entry] } = await tx.query<{ id: string }>(`
        INSERT INTO encounter_note (facility_id,visit_id,author_user_id,kind,note_key,version,soap,diagnoses,signed_at,addendum,amendment_reason)
        SELECT facility_id,visit_id,$4,kind,note_key,version+1,soap,diagnoses,clock_timestamp(),$5,$6
        FROM encounter_note WHERE facility_id=$1 AND visit_id=$2 AND note_id=$3 RETURNING note_id AS id
      `, [actor.facility.id, visitId, noteId, actor.id, addendum, reason]);
      await recordEhrAudit(tx, actor, {
        action: "ehr.note_amended", entity: "encounter_note", entityId: entry!.id, patientId: visit.patientId,
        details: { previousNoteId: noteId, version: String(current.version + 1) },
      });
      return this.note(tx, actor.facility.id, visitId, entry!.id);
    });
  }

  complete(actor: SessionUser, visitId: string) {
    if (actor.role !== "doctor") throw new ForbiddenException("A doctor must complete the clinical visit.");
    return this.db.transaction(async (tx) => {
      const visit = await lockVisit(tx, actor, visitId);
      if (visit.clinicalCompletedAt) return this.summary(tx, actor.facility.id, visitId);
      requireOpenVisit(visit);
      const signed = await tx.query(`SELECT 1 FROM encounter_note WHERE facility_id=$1 AND visit_id=$2
        AND kind='soap' AND signed_at IS NOT NULL LIMIT 1`, [actor.facility.id, visitId]);
      if (!signed.rowCount) throw new ConflictException("Sign a doctor note before completing the clinical visit.");
      const inpatient = await tx.query(`
        SELECT 1 FROM inpatient_request WHERE facility_id=$1 AND visit_id=$2 AND status IN ('requested','reserved')
        UNION ALL SELECT 1 FROM admission WHERE facility_id=$1 AND visit_id=$2 AND discharged_at IS NULL
      `, [actor.facility.id, visitId]);
      if (inpatient.rowCount) throw new ConflictException("Use the inpatient workflow to finish a visit with an admission or admission request.");
      await tx.query(`UPDATE visit SET clinical_completed_at=clock_timestamp(), clinical_completed_by=$3
        WHERE facility_id=$1 AND visit_id=$2`, [actor.facility.id, visitId, actor.id]);
      await recordEhrAudit(tx, actor, { action: "ehr.visit_completed", entity: "visit", entityId: visitId, patientId: visit.patientId });
      return this.summary(tx, actor.facility.id, visitId);
    });
  }

  private async summary(tx: PoolClient, facilityId: string, id: string) {
    const { rows: [visit] } = await tx.query<VisitSummary>(`${visitRows}
      WHERE v.facility_id=$1 AND v.visit_id=$2 AND ${chartable}`, [facilityId, id]);
    if (!visit) throw new NotFoundException("Visit not found.");
    return visit;
  }

  private async allergy(tx: PoolClient, facilityId: string, patientId: string, id: string) {
    const { rows: [allergy] } = await tx.query<Allergy>(`${allergyRows}
      WHERE a.facility_id=$1 AND a.patient_id=$2 AND a.allergy_id=$3`, [facilityId, patientId, id]);
    if (!allergy) throw new NotFoundException("Allergy not found.");
    return allergy;
  }

  private async note(tx: PoolClient, facilityId: string, visitId: string, id: string) {
    const { rows: [note] } = await tx.query<ClinicalNote>(`${noteRows}
      WHERE n.facility_id=$1 AND n.visit_id=$2 AND n.note_id=$3`, [facilityId, visitId, id]);
    if (!note) throw new NotFoundException("Note not found.");
    return note;
  }

  private async draft(tx: PoolClient, actor: SessionUser, visitId: string, noteId: string, revision: number) {
    const note = await this.note(tx, actor.facility.id, visitId, noteId);
    if (note.signedAt) throw new ConflictException("Signed notes can only be amended.");
    if (note.authorId !== actor.id) throw new NotFoundException("Note not found.");
    if (note.kind !== noteKind(actor)) throw new ForbiddenException("This note requires the original clinical role.");
    if (note.revision !== revision) throw new ConflictException("This draft changed. Refresh it before trying again.");
    return note;
  }
}
