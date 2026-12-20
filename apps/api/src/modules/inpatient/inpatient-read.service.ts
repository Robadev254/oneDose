import { Injectable, NotFoundException } from "@nestjs/common";
import { Database } from "../../common/database.js";
import { recordEhrAudit } from "../ehr/ehr-access.js";
import type { SessionUser } from "../identity/identity.types.js";
import { inpatientAccess } from "./inpatient-access.js";

const person = `p.patient_id AS "patientId", p.mrn, p.dob::text AS "dateOfBirth",
  concat_ws(' ',p.first_name,p.last_name) AS "patientName",v.visit_id AS "visitId",v.visit_no AS "visitNumber"`;
const requestRows = `SELECT ${person},r.request_id AS id,r.status,r.requested_at AS "requestedAt",
  w.name AS "wardName",w.ward_id AS "wardId",b.code AS "bedCode",r.bed_id AS "bedId",
  a.admission_id AS "admissionId",author.username AS "requestedBy"
  FROM inpatient_request r JOIN visit v USING (facility_id,visit_id) JOIN patient p USING (facility_id,patient_id)
  JOIN ward w ON w.facility_id=r.facility_id AND w.ward_id=r.requested_ward_id
  JOIN app_user author ON author.facility_id=r.facility_id AND author.user_id=r.requested_by_user
  LEFT JOIN bed b ON b.facility_id=r.facility_id AND b.bed_id=r.bed_id
  LEFT JOIN admission a ON a.facility_id=r.facility_id AND a.request_id=r.request_id
  WHERE r.facility_id=$1 AND p.deleted_at IS NULL AND p.status<>'merged'`;
const admissionRows = `SELECT ${person},a.admission_id AS id,a.request_id AS "requestId",
  a.admitted_at AS "admittedAt",a.discharged_at AS "dischargedAt", a.responsible_user_id AS "ownerId",
  owner.username AS owner,
  coalesce(owner.status='active' AND owner.deleted_at IS NULL AND NOT owner.must_change_password
    AND NOT owner.password_reset_required
    AND ownerRole.code='nurse' AND ownerRole.permissions ? 'adt',false) AS "ownerActive",
  w.name AS "wardName",w.ward_id AS "wardId",b.code AS "bedCode",b.bed_id AS "bedId"
  FROM admission a JOIN visit v USING (facility_id,visit_id) JOIN patient p USING (facility_id,patient_id)
  JOIN bed b ON b.facility_id=a.facility_id AND b.bed_id=a.bed_id
  JOIN ward w ON w.facility_id=b.facility_id AND w.ward_id=b.ward_id
  LEFT JOIN app_user owner ON owner.facility_id=a.facility_id AND owner.user_id=a.responsible_user_id
  LEFT JOIN role ownerRole ON ownerRole.role_id=owner.role_id
  WHERE a.facility_id=$1 AND p.deleted_at IS NULL AND p.status<>'merged'`;

@Injectable()
export class InpatientReadService {
  constructor(private readonly db: Database) {}

  async board(actor: SessionUser) {
    inpatientAccess(actor);
    const { rows: [result] } = await this.db.query(`
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',w.ward_id,'name',w.name,'beds',coalesce(placed.beds,'[]'))
        ORDER BY w.name,w.ward_id),'[]') AS wards
      FROM ward w LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object(
          'id',b.bed_id,'code',b.code,'status',b.status,'revision',b.revision,
          'admissionId',coalesce(a.admission_id,t.admission_id),'requestId',r.request_id,
          'patientName',CASE WHEN p.patient_id IS NOT NULL THEN concat_ws(' ',p.first_name,p.last_name) END,
          'mrn',p.mrn) ORDER BY b.code,b.bed_id) AS beds
        FROM bed b LEFT JOIN admission a ON a.facility_id=b.facility_id AND a.bed_id=b.bed_id AND a.discharged_at IS NULL
        LEFT JOIN visit v ON v.facility_id=a.facility_id AND v.visit_id=a.visit_id
        LEFT JOIN patient p ON p.facility_id=v.facility_id AND p.patient_id=v.patient_id AND p.deleted_at IS NULL AND p.status<>'merged'
        LEFT JOIN inpatient_request r ON r.facility_id=b.facility_id AND r.bed_id=b.bed_id AND r.status='reserved'
        LEFT JOIN inpatient_transfer t ON t.facility_id=b.facility_id AND t.to_bed_id=b.bed_id AND t.status='pending'
        WHERE b.facility_id=w.facility_id AND b.ward_id=w.ward_id
      ) placed ON true WHERE w.facility_id=$1
    `, [actor.facility.id]);
    return result!;
  }

  async staff(actor: SessionUser) {
    inpatientAccess(actor, ["doctor", "nurse"]);
    const { rows } = await this.db.query(`
      SELECT u.user_id AS id, u.username, r.code AS role
      FROM app_user u JOIN role r USING (role_id)
      WHERE u.facility_id=$1 AND u.status='active' AND u.deleted_at IS NULL AND NOT u.must_change_password
        AND NOT u.password_reset_required
        AND r.code IN ('nurse','doctor') AND r.permissions ? 'adt' AND r.permissions ? 'tasks'
      ORDER BY u.username,u.user_id
    `, [actor.facility.id]);
    return { staff: rows };
  }

  async inbox(actor: SessionUser, offset: number) {
    inpatientAccess(actor, ["nurse"]);
    const { rows: [result] } = await this.db.query(`
      WITH pending AS (
        SELECT t.facility_id,t.admission_id,t.transfer_id AS id,'Transfer' AS kind,t.sender_id,t.receiver_id,t.offered_at
        FROM inpatient_transfer t WHERE t.facility_id=$1 AND t.status='pending' AND $2 IN (t.sender_id,t.receiver_id)
        UNION ALL
        SELECT h.facility_id,h.admission_id,h.handoff_id,'Shift handoff',h.sender_id,h.receiver_id,h.offered_at
        FROM inpatient_handoff h WHERE h.facility_id=$1 AND h.status='pending' AND $2 IN (h.sender_id,h.receiver_id)
      ), matches AS (
        SELECT p.id,p.kind,p.admission_id AS "admissionId",p.offered_at AS "offeredAt",
          CASE WHEN p.receiver_id=$2 THEN 'Incoming' ELSE 'Outgoing' END AS direction,
          sender.username AS sender,receiver.username AS receiver,pt.mrn,
          concat_ws(' ',pt.first_name,pt.last_name) AS "patientName"
        FROM pending p JOIN admission a USING (facility_id,admission_id)
        JOIN visit v USING (facility_id,visit_id) JOIN patient pt USING (facility_id,patient_id)
        JOIN app_user sender ON sender.facility_id=p.facility_id AND sender.user_id=p.sender_id
        JOIN app_user receiver ON receiver.facility_id=p.facility_id AND receiver.user_id=p.receiver_id
        WHERE a.discharged_at IS NULL AND pt.deleted_at IS NULL AND pt.status<>'merged'
      ), page AS (SELECT * FROM matches ORDER BY "offeredAt",id LIMIT 25 OFFSET $3)
      SELECT coalesce(jsonb_agg(to_jsonb(page) ORDER BY "offeredAt",id),'[]') AS items,
        (SELECT count(*)::int FROM matches) AS total FROM page
    `, [actor.facility.id, actor.id, offset]);
    return result!;
  }

  async list(actor: SessionUser, kind: "requests" | "admissions", status: string, query: string, offset: number) {
    inpatientAccess(actor);
    const base = kind === "requests" ? requestRows : admissionRows;
    const state = kind === "requests" ? "r.status IN ('requested','reserved')" : "a.discharged_at IS NULL";
    const time = kind === "requests" ? '"requestedAt"' : '"admittedAt"';
    const { rows: [result] } = await this.db.query(`
      WITH matches AS (
        ${base} AND ($2='all' OR ( ${state} )=($2='active'))
          AND ($3='' OR strpos(lower(concat_ws(' ',p.first_name,p.last_name,p.mrn,v.visit_no,w.name)),lower($3))>0)
      ), page AS (SELECT * FROM matches ORDER BY ${time} DESC,id LIMIT 25 OFFSET $4)
      SELECT coalesce(jsonb_agg(to_jsonb(page)-'dateOfBirth' ORDER BY ${time} DESC,id),'[]') AS items,
        (SELECT count(*)::int FROM matches) AS total FROM page
    `, [actor.facility.id, status, query, offset]);
    return result!;
  }

  request(actor: SessionUser, id: string) {
    inpatientAccess(actor);
    return this.db.transaction(async (tx) => {
      const { rows: [request] } = await tx.query<{ patientId: string }>(`
        SELECT found.*, CASE WHEN $3 THEN r.reason END AS reason,
          CASE WHEN $3 THEN r.cancellation_reason END AS "cancellationReason",
          r.reserved_at AS "reservedAt",reserver.username AS "reservedBy",r.cancelled_at AS "cancelledAt"
        FROM (${requestRows} AND r.request_id=$2) found JOIN inpatient_request r ON r.facility_id=$1 AND r.request_id=found.id
        LEFT JOIN app_user reserver ON reserver.facility_id=r.facility_id AND reserver.user_id=r.reserved_by_user
      `, [actor.facility.id, id, actor.role !== "registrar"]);
      if (!request) throw new NotFoundException("Admission request not found.");
      await recordEhrAudit(tx, actor, { action: "inpatient.request_viewed", entity: "inpatient_request", entityId: id, patientId: request.patientId });
      return request;
    });
  }

  admission(actor: SessionUser, id: string, offset: number) {
    inpatientAccess(actor);
    const clinical = actor.role !== "registrar";
    return this.db.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const params = [actor.facility.id, id];
      const { rows: [stay] } = await tx.query<{ patientId: string }>(`
        SELECT found.*,admitter.username AS "admittedBy",departed.username AS "departedBy",
          CASE WHEN $3 THEN a.departure_note END AS "departureNote"
        FROM (${admissionRows} AND a.admission_id=$2) found JOIN admission a ON a.facility_id=$1 AND a.admission_id=found.id
        LEFT JOIN app_user admitter ON admitter.facility_id=a.facility_id AND admitter.user_id=a.admitted_by_user
        LEFT JOIN app_user departed ON departed.facility_id=a.facility_id AND departed.user_id=a.departed_by_user
      `, [...params, clinical]);
      if (!stay) throw new NotFoundException("Admission not found.");
      await recordEhrAudit(tx, actor, { action: "inpatient.admission_viewed", entity: "admission", entityId: id, patientId: stay.patientId });
      if (!clinical) return { admission: stay };
      const { rows: [transfer] } = await tx.query(`
        SELECT t.transfer_id AS id,t.sender_id AS "senderId",t.receiver_id AS "receiverId",sender.username AS sender,
          receiver.username AS receiver,b.code AS "bedCode",w.name AS "wardName",t.reason,t.offered_at AS "offeredAt"
        FROM inpatient_transfer t JOIN bed b ON b.facility_id=t.facility_id AND b.bed_id=t.to_bed_id
        JOIN ward w ON w.facility_id=b.facility_id AND w.ward_id=b.ward_id
        JOIN app_user sender ON sender.facility_id=t.facility_id AND sender.user_id=t.sender_id
        JOIN app_user receiver ON receiver.facility_id=t.facility_id AND receiver.user_id=t.receiver_id
        WHERE t.facility_id=$1 AND t.admission_id=$2 AND t.status='pending'
      `, params);
      const { rows: [handoff] } = await tx.query(`
        SELECT h.handoff_id AS id,h.sender_id AS "senderId",h.receiver_id AS "receiverId",sender.username AS sender,
          receiver.username AS receiver,h.situation,h.next_actions AS "nextActions",h.offered_at AS "offeredAt"
        FROM inpatient_handoff h JOIN app_user sender ON sender.facility_id=h.facility_id AND sender.user_id=h.sender_id
        JOIN app_user receiver ON receiver.facility_id=h.facility_id AND receiver.user_id=h.receiver_id
        WHERE h.facility_id=$1 AND h.admission_id=$2 AND h.status='pending'
      `, params);
      const { rows: [discharge] } = await tx.query(`
        SELECT d.plan_id AS id,d.summary,d.follow_up AS "followUp",u.username AS "signedBy",d.signed_at AS "signedAt",d.status
        FROM inpatient_discharge d JOIN app_user u ON u.facility_id=d.facility_id AND u.user_id=d.signed_by_user
        WHERE d.facility_id=$1 AND d.admission_id=$2 AND d.status IN ('signed','departed')
      `, params);
      const { rows: [summary] } = await tx.query(`
        WITH history AS (
          SELECT t.transfer_id AS id,'Transfer' AS kind,t.status,t.offered_at AS at,t.decided_at AS "decidedAt",
            t.reason AS note,t.decision_note AS outcome,b.code AS destination,s.username AS sender,r.username AS receiver
          FROM inpatient_transfer t JOIN bed b ON b.facility_id=t.facility_id AND b.bed_id=t.to_bed_id
          JOIN app_user s ON s.facility_id=t.facility_id AND s.user_id=t.sender_id
          JOIN app_user r ON r.facility_id=t.facility_id AND r.user_id=t.receiver_id
          WHERE t.facility_id=$1 AND t.admission_id=$2 AND t.status<>'pending'
          UNION ALL
          SELECT h.handoff_id,'Shift handoff',h.status,h.offered_at,h.decided_at,
            h.situation || chr(10) || h.next_actions,h.decision_note,NULL,s.username,r.username
          FROM inpatient_handoff h JOIN app_user s ON s.facility_id=h.facility_id AND s.user_id=h.sender_id
          JOIN app_user r ON r.facility_id=h.facility_id AND r.user_id=h.receiver_id
          WHERE h.facility_id=$1 AND h.admission_id=$2 AND h.status<>'pending'
          UNION ALL
          SELECT d.plan_id,'Discharge plan',d.status,d.signed_at,d.ended_at,d.summary || chr(10) || d.follow_up,
            d.withdrawal_reason,NULL,s.username,e.username
          FROM inpatient_discharge d JOIN app_user s ON s.facility_id=d.facility_id AND s.user_id=d.signed_by_user
          LEFT JOIN app_user e ON e.facility_id=d.facility_id AND e.user_id=d.ended_by_user
          WHERE d.facility_id=$1 AND d.admission_id=$2 AND d.status='withdrawn'
          UNION ALL
          SELECT t.transfer_id,'Prior bed transfer','accepted',t.transferred_at,t.transferred_at,t.reason,NULL,b.code,NULL,NULL
          FROM bed_transfer t JOIN bed b ON b.facility_id=t.facility_id AND b.bed_id=t.to_bed_id
          WHERE t.facility_id=$1 AND t.admission_id=$2 AND t.inpatient_transfer_id IS NULL
          UNION ALL
          SELECT c.claim_id,'Custody claim','accepted',c.claimed_at,c.claimed_at,c.reason,NULL,NULL,s.username,r.username
          FROM inpatient_custody_claim c LEFT JOIN app_user s ON s.facility_id=c.facility_id AND s.user_id=c.previous_user_id
          JOIN app_user r ON r.facility_id=c.facility_id AND r.user_id=c.claimed_by_user
          WHERE c.facility_id=$1 AND c.admission_id=$2
        ), page AS (SELECT * FROM history ORDER BY at DESC,id LIMIT 25 OFFSET $3)
        SELECT coalesce(jsonb_agg(to_jsonb(page) ORDER BY at DESC,id),'[]') AS history,
          (SELECT count(*)::int FROM history) AS total FROM page
      `, [...params, offset]);
      return { admission: stay, transfer: transfer ?? null, handoff: handoff ?? null, discharge: discharge ?? null, ...summary };
    });
  }
}
