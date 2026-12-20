import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import { verifyPatient } from "../../common/patient-identifiers.js";
import { recordEhrAudit } from "../ehr/ehr-access.js";
import type { SessionUser } from "../identity/identity.types.js";
import {
  activeStay, changeBed, ensureNoPendingCustody, inpatientAccess, inpatientCommand, lockAdmission, lockBeds,
  moveNursingTasks, responsibleNurse, staffAccount,
} from "./inpatient-access.js";
import type { AdmissionContext } from "./inpatient-access.js";

type Identity = { mrn: string; identityCheck: string };
type OfferKind = "transfer" | "handoff";
type OfferDecision = { action: "accept"; identity: Identity } | { action: "decline" | "cancel"; reason: string };
type Offer = {
  senderId: string; receiverId: string; status: string;
  fromBedId: string | null; toBedId: string | null; reason: string | null;
};

const tables = {
  transfer: { name: "inpatient_transfer", id: "transfer_id", data: 'from_bed_id AS "fromBedId",to_bed_id AS "toBedId",reason' },
  handoff: { name: "inpatient_handoff", id: "handoff_id", data: 'null AS "fromBedId",null AS "toBedId",null AS reason' },
} as const;

@Injectable()
export class CustodyService {
  constructor(private readonly db: Database) {}

  offerTransfer(actor: SessionUser, admissionId: string, input: {
    bedId: string; revision: number; receiverId: string; reason: string;
  }, commandId: string) {
    inpatientAccess(actor, ["nurse"]);
    return inpatientCommand(this.db, actor, commandId, `offer-transfer:${admissionId}`, input, async (tx) => {
      const stay = await this.prepareOffer(tx, actor, admissionId, input.receiverId);
      if (stay.bedId === input.bedId) throw new ConflictException("Choose a different destination bed.");
      const beds = await lockBeds(tx, stay.facilityId, [stay.bedId, input.bedId]);
      if (beds.get(stay.bedId)!.status !== "occupied" || beds.get(input.bedId)!.revision !== input.revision) {
        throw new ConflictException("Bed availability changed. Refresh the ward board.");
      }
      await changeBed(tx, stay.facilityId, input.bedId, "free", "reserved");
      const { rows: [transfer] } = await tx.query<{ id: string }>(`
        INSERT INTO inpatient_transfer (facility_id,admission_id,from_bed_id,to_bed_id,sender_id,receiver_id,reason)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING transfer_id AS id
      `, [stay.facilityId, admissionId, stay.bedId, input.bedId, actor.id, input.receiverId, input.reason]);
      await this.auditOffer(tx, actor, stay, "transfer", transfer!.id, "offered");
      return transfer!.id;
    });
  }

  offerHandoff(actor: SessionUser, admissionId: string, input: {
    receiverId: string; situation: string; nextActions: string;
  }, commandId: string) {
    inpatientAccess(actor, ["nurse"]);
    return inpatientCommand(this.db, actor, commandId, `offer-handoff:${admissionId}`, input, async (tx) => {
      const stay = await this.prepareOffer(tx, actor, admissionId, input.receiverId);
      const { rows: [handoff] } = await tx.query<{ id: string }>(`
        INSERT INTO inpatient_handoff (facility_id,admission_id,sender_id,receiver_id,situation,next_actions)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING handoff_id AS id
      `, [stay.facilityId, admissionId, actor.id, input.receiverId, input.situation, input.nextActions]);
      await this.auditOffer(tx, actor, stay, "handoff", handoff!.id, "offered");
      return handoff!.id;
    });
  }

  decide(actor: SessionUser, admissionId: string, kind: OfferKind, offerId: string, input: OfferDecision, commandId: string) {
    inpatientAccess(actor, ["nurse"]);
    return inpatientCommand(this.db, actor, commandId, `decide-${kind}:${admissionId}:${offerId}`, input, async (tx) => {
      const stay = await lockAdmission(tx, actor, admissionId);
      activeStay(stay);
      const table = tables[kind];
      const params = [stay.facilityId, admissionId, offerId];
      const { rows: [offer] } = await tx.query<Offer>(`
        SELECT sender_id AS "senderId",receiver_id AS "receiverId",status,${table.data}
        FROM ${table.name} WHERE facility_id=$1 AND admission_id=$2 AND ${table.id}=$3
      `, params);
      if (!offer) throw new NotFoundException("Custody request not found.");
      if (offer.status !== "pending" || stay.ownerId !== offer.senderId) throw new ConflictException("This request is no longer pending.");
      await this.requireDecisionActor(tx, actor, offer, input);
      if (input.action === "accept") {
        await verifyPatient(tx, stay, input.identity);
        if (kind === "transfer") await this.acceptTransfer(tx, stay, offer, offerId);
        await tx.query("UPDATE admission SET responsible_user_id=$3 WHERE facility_id=$1 AND admission_id=$2",
          [stay.facilityId, admissionId, actor.id]);
        await moveNursingTasks(tx, stay, offer.senderId, actor.id, actor);
      } else if (offer.toBedId) {
        await changeBed(tx, stay.facilityId, offer.toBedId, "reserved", "free");
      }
      const status = { accept: "accepted", decline: "declined", cancel: "cancelled" }[input.action];
      await tx.query(`
        UPDATE ${table.name} SET status=$4,decided_at=clock_timestamp(),decided_by_user=$5,decision_note=$6
        WHERE facility_id=$1 AND admission_id=$2 AND ${table.id}=$3
      `, [...params, status, actor.id, input.action === "accept" ? null : input.reason]);
      await this.auditOffer(tx, actor, stay, kind, offerId, status);
      return offerId;
    });
  }

  claim(actor: SessionUser, admissionId: string, input: Identity & { reason: string }, commandId: string) {
    inpatientAccess(actor, ["nurse"]);
    return inpatientCommand(this.db, actor, commandId, `claim-custody:${admissionId}`, input, async (tx) => {
      const stay = await lockAdmission(tx, actor, admissionId);
      activeStay(stay);
      if (stay.ownerId && await this.activeNurse(tx, stay.facilityId, stay.ownerId)) {
        throw new ConflictException("An active nurse already owns this admission. Use a handoff.");
      }
      await ensureNoPendingCustody(tx, stay);
      await verifyPatient(tx, stay, input);
      if (stay.ownerId) await moveNursingTasks(tx, stay, stay.ownerId, actor.id, actor);
      await tx.query("UPDATE admission SET responsible_user_id=$3 WHERE facility_id=$1 AND admission_id=$2",
        [stay.facilityId, admissionId, actor.id]);
      // The reason is recorded with the clinical handover context, beyond general audit details.
      await tx.query(`
        INSERT INTO inpatient_custody_claim (facility_id,admission_id,previous_user_id,claimed_by_user,reason)
        VALUES ($1,$2,$3,$4,$5)
      `, [stay.facilityId, admissionId, stay.ownerId, actor.id, input.reason]);
      await recordEhrAudit(tx, actor, {
        action: "inpatient.custody_claimed", entity: "admission", entityId: admissionId, patientId: stay.patientId,
      });
      return admissionId;
    });
  }

  private async prepareOffer(tx: PoolClient, actor: SessionUser, admissionId: string, receiverId: string) {
    const stay = await lockAdmission(tx, actor, admissionId);
    activeStay(stay);
    responsibleNurse(stay, actor);
    if (receiverId === actor.id) throw new ConflictException("Choose a different receiving nurse.");
    await ensureNoPendingCustody(tx, stay);
    await staffAccount(tx, stay.facilityId, receiverId, ["nurse"], "adt");
    return stay;
  }

  private async activeNurse(tx: PoolClient, facilityId: string, id: string) {
    const { rowCount } = await tx.query(`
      SELECT 1 FROM app_user u JOIN role r USING (role_id)
      WHERE u.facility_id=$1 AND u.user_id=$2 AND r.code='nurse' AND r.permissions ? 'adt'
        AND u.status='active' AND u.deleted_at IS NULL AND NOT u.must_change_password AND NOT u.password_reset_required
      FOR SHARE OF u
    `, [facilityId, id]);
    return Boolean(rowCount);
  }

  private async requireDecisionActor(tx: PoolClient, actor: SessionUser, offer: Offer, input: OfferDecision) {
    if (input.action === "cancel") {
      if (actor.id !== offer.senderId && await this.activeNurse(tx, actor.facility.id, offer.senderId)) {
        throw new ForbiddenException("Only the sender can cancel this request while their account is active.");
      }
    } else if (actor.id !== offer.receiverId) {
      throw new ForbiddenException("Only the named receiving nurse can make this decision.");
    }
  }

  private async acceptTransfer(tx: PoolClient, stay: AdmissionContext, offer: Offer, offerId: string) {
    const { fromBedId, toBedId, reason } = offer;
    if (!fromBedId || !toBedId || fromBedId !== stay.bedId) throw new ConflictException("The current bed changed.");
    await lockBeds(tx, stay.facilityId, [fromBedId, toBedId]);
    await changeBed(tx, stay.facilityId, fromBedId, "occupied", "cleaning");
    await changeBed(tx, stay.facilityId, toBedId, "reserved", "occupied");
    await tx.query("UPDATE admission SET bed_id=$3 WHERE facility_id=$1 AND admission_id=$2",
      [stay.facilityId, stay.admissionId, toBedId]);
    await tx.query(`
      INSERT INTO bed_transfer (facility_id,admission_id,from_bed_id,to_bed_id,reason,transferred_at,inpatient_transfer_id)
      VALUES ($1,$2,$3,$4,$5,clock_timestamp(),$6)
    `, [stay.facilityId, stay.admissionId, fromBedId, toBedId, reason, offerId]);
  }

  private auditOffer(tx: PoolClient, actor: SessionUser, stay: AdmissionContext, kind: OfferKind, id: string, state: string) {
    return recordEhrAudit(tx, actor, {
      action: `inpatient.${kind}_${state}`, entity: tables[kind].name, entityId: id, patientId: stay.patientId,
    });
  }
}
