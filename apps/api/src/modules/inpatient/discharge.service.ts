import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import { verifyPatient } from "../../common/patient-identifiers.js";
import { recordEhrAudit } from "../ehr/ehr-access.js";
import type { SessionUser } from "../identity/identity.types.js";
import { activeStay, changeBed, ensureNoPendingCustody, inpatientAccess, inpatientCommand, lockAdmission, responsibleNurse } from "./inpatient-access.js";
import type { AdmissionContext } from "./inpatient-access.js";

@Injectable()
export class DischargeService {
  constructor(private readonly db: Database) {}

  sign(actor: SessionUser, admissionId: string, input: { summary: string; followUp: string }, commandId: string) {
    inpatientAccess(actor, ["doctor"]);
    return inpatientCommand(this.db, actor, commandId, `sign-discharge:${admissionId}`, input, async (tx) => {
      const stay = await lockAdmission(tx, actor, admissionId);
      activeStay(stay);
      const current = await tx.query(`
        SELECT 1 FROM inpatient_discharge WHERE facility_id=$1 AND admission_id=$2 AND status='signed'
      `, [stay.facilityId, admissionId]);
      if (current.rowCount) throw new ConflictException("A discharge plan is already signed. Withdraw it before replacing it.");
      const { rows: [plan] } = await tx.query<{ id: string }>(`
        INSERT INTO inpatient_discharge (facility_id,admission_id,signed_by_user,summary,follow_up)
        VALUES ($1,$2,$3,$4,$5) RETURNING plan_id AS id
      `, [stay.facilityId, admissionId, actor.id, input.summary, input.followUp]);
      await this.audit(tx, actor, stay, plan!.id, "signed");
      return plan!.id;
    });
  }

  withdraw(actor: SessionUser, admissionId: string, planId: string, reason: string, commandId: string) {
    inpatientAccess(actor, ["doctor"]);
    return inpatientCommand(this.db, actor, commandId, `withdraw-discharge:${admissionId}:${planId}`, { reason }, async (tx) => {
      const stay = await lockAdmission(tx, actor, admissionId);
      activeStay(stay);
      await this.currentPlan(tx, stay, planId);
      await tx.query(`
        UPDATE inpatient_discharge SET status='withdrawn',ended_at=clock_timestamp(),ended_by_user=$4,withdrawal_reason=$5
        WHERE facility_id=$1 AND admission_id=$2 AND plan_id=$3
      `, [stay.facilityId, admissionId, planId, actor.id, reason]);
      await this.audit(tx, actor, stay, planId, "withdrawn");
      return planId;
    });
  }

  depart(actor: SessionUser, admissionId: string, planId: string, input: {
    mrn: string; identityCheck: string; note: string;
  }, commandId: string) {
    inpatientAccess(actor, ["nurse"]);
    return inpatientCommand(this.db, actor, commandId, `depart:${admissionId}:${planId}`, input, async (tx) => {
      const stay = await lockAdmission(tx, actor, admissionId);
      activeStay(stay);
      responsibleNurse(stay, actor);
      const plan = await this.currentPlan(tx, stay, planId);
      await ensureNoPendingCustody(tx, stay);
      await verifyPatient(tx, stay, input);
      await changeBed(tx, stay.facilityId, stay.bedId, "occupied", "cleaning");
      const { rows: [ended] } = await tx.query<{ endedAt: Date }>(`
        UPDATE inpatient_discharge SET status='departed',ended_at=clock_timestamp(),ended_by_user=$4
        WHERE facility_id=$1 AND admission_id=$2 AND plan_id=$3 RETURNING ended_at AS "endedAt"
      `, [stay.facilityId, admissionId, planId, actor.id]);
      await tx.query(`
        UPDATE admission SET discharged_at=$3,departed_by_user=$4,departure_note=$5,
          discharge_summary=jsonb_build_object('planId',$6::uuid,'summary',$7::text,'followUp',$8::text)
        WHERE facility_id=$1 AND admission_id=$2
      `, [stay.facilityId, admissionId, ended!.endedAt, actor.id, input.note, planId, plan.summary, plan.followUp]);
      await tx.query(`
        UPDATE visit SET status='closed',closed_at=coalesce(closed_at,$3),
          clinical_completed_at=coalesce(clinical_completed_at,$4),clinical_completed_by=coalesce(clinical_completed_by,$5)
        WHERE facility_id=$1 AND visit_id=$2
      `, [stay.facilityId, stay.visit.id, ended!.endedAt, plan.signedAt, plan.signedById]);
      await this.audit(tx, actor, stay, planId, "departed");
      return admissionId;
    });
  }

  private async currentPlan(tx: PoolClient, stay: AdmissionContext, planId: string) {
    const { rows: [plan] } = await tx.query<{
      status: string; summary: string; followUp: string; signedAt: Date; signedById: string;
    }>(`
      SELECT status,summary,follow_up AS "followUp",signed_at AS "signedAt",signed_by_user AS "signedById"
      FROM inpatient_discharge WHERE facility_id=$1 AND admission_id=$2 AND plan_id=$3
    `, [stay.facilityId, stay.admissionId, planId]);
    if (!plan) throw new NotFoundException("Discharge plan not found.");
    if (plan.status !== "signed") throw new ConflictException("Use the current signed discharge plan.");
    return plan;
  }

  private audit(tx: PoolClient, actor: SessionUser, stay: AdmissionContext, planId: string, state: string) {
    return recordEhrAudit(tx, actor, {
      action: `inpatient.discharge_${state}`, entity: "admission", entityId: stay.admissionId, patientId: stay.patientId, details: { planId },
    });
  }
}
