import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import {
  billingAudit, billingFingerprint, checkInvoiceRevision, getInvoice, lockBillingCommand, maxMinor,
  requireBalance, requireBillingAdmin, requireCashier, updateInvoiceBalance,
} from "./billing-access.js";

const shiftFields = `
  s.shift_id AS id,s.cashier_id AS "cashierId",u.username::text AS cashier,
  s.opened_at AS "openedAt",s.closed_at AS "closedAt",s.note,
  s.opening_minor::float8 AS "openingMinor",s.counted_minor::float8 AS "countedMinor",
  coalesce(s.expected_minor,s.opening_minor+totals.cash)::float8 AS "expectedMinor",
  (s.counted_minor-s.expected_minor)::float8 AS "differenceMinor",
  totals.cash::float8 AS "cashMinor",totals.mpesa::float8 AS "mpesaMinor"`;
const shiftSource = `
  FROM billing_shift s JOIN app_user u ON u.facility_id=s.facility_id AND u.user_id=s.cashier_id
  LEFT JOIN LATERAL (
    SELECT coalesce(sum(p.amount*100) FILTER (WHERE p.method='cash'),0) AS cash,
      coalesce(sum(p.amount*100) FILTER (WHERE p.method='mpesa'),0) AS mpesa
    FROM payment p WHERE p.facility_id=s.facility_id AND p.billing_shift_id=s.shift_id AND p.status='settled'
  ) totals ON true`;

interface BillingShift {
  id: string;
  cashierId: string;
  openingMinor: number;
  countedMinor: number | null;
  expectedMinor: number;
  closedAt: Date | null;
  note: string | null;
}

interface PaymentCommand {
  revision: number;
  requestId: string;
  method: "cash" | "mpesa";
  amountMinor: number;
  reference: string | null;
}

interface CreditCommand {
  revision: number;
  requestId: string;
  amountMinor: number;
  reason: string;
}

@Injectable()
export class BillingLedgerService {
  constructor(private readonly db: Database) {}

  async shifts(actor: SessionUser, offset: number) {
    const { rows: [result] } = await this.db.query(`
      WITH matching AS (
        SELECT ${shiftFields} ${shiftSource} WHERE s.facility_id=$1 AND ($2::uuid IS NULL OR s.cashier_id=$2)
      ), page AS (SELECT * FROM matching ORDER BY "openedAt" DESC,id LIMIT 25 OFFSET $3)
      SELECT coalesce((SELECT jsonb_agg(page ORDER BY "openedAt" DESC,id) FROM page),'[]') AS shifts,
        (SELECT count(*)::int FROM matching) AS total
    `, [actor.facility.id, actor.role === "billing" ? actor.id : null, offset]);
    return result;
  }

  async activeShift(actor: SessionUser) {
    requireCashier(actor);
    const { rows: [shift] } = await this.db.query<BillingShift>(`
      SELECT ${shiftFields} ${shiftSource} WHERE s.facility_id=$1 AND s.cashier_id=$2 AND s.closed_at IS NULL
    `, [actor.facility.id, actor.id]);
    return { shift: shift ?? null };
  }

  openShift(actor: SessionUser, openingMinor: number, requestId: string) {
    requireCashier(actor);
    return this.db.transaction(async (tx) => {
      const facility = actor.facility.id;
      await lockBillingCommand(tx, actor, "shift", requestId);
      const { rows: [prior] } = await tx.query<BillingShift>(`
        SELECT ${shiftFields} ${shiftSource} WHERE s.facility_id=$1 AND s.request_id=$2
      `, [facility, requestId]);
      if (prior) {
        if (prior.cashierId !== actor.id || prior.openingMinor !== openingMinor) {
          throw new ConflictException("This cash shift command was already used.");
        }
        return prior;
      }
      const { rows: [shift] } = await tx.query<{ id: string }>(`
        INSERT INTO billing_shift (facility_id,cashier_id,opening_minor,request_id) VALUES ($1,$2,$3,$4)
        ON CONFLICT DO NOTHING RETURNING shift_id AS id
      `, [facility, actor.id, openingMinor, requestId]);
      if (!shift) throw new ConflictException("Close your open cash shift before starting another.");
      await billingAudit(tx, actor, "shift_opened", "billing_shift", shift.id);
      return this.shift(tx, facility, shift.id);
    });
  }

  closeShift(actor: SessionUser, id: string, counted: number, note: string | null) {
    requireCashier(actor);
    return this.db.transaction(async (tx) => {
      const facility = actor.facility.id;
      const { rowCount } = await tx.query(`
        SELECT 1 FROM billing_shift WHERE facility_id=$1 AND shift_id=$2 AND cashier_id=$3 FOR NO KEY UPDATE
      `, [facility, id, actor.id]);
      if (!rowCount) throw new NotFoundException("Cash shift not found.");
      const shift = await this.shift(tx, facility, id);
      if (shift.closedAt) {
        if (shift.countedMinor === counted && shift.note === note) return shift;
        throw new ConflictException("This cash shift is already closed.");
      }
      if (shift.expectedMinor !== counted && !note) throw new ConflictException("Record a reason for the cash difference.");
      await tx.query(`
        UPDATE billing_shift SET closed_at=now(),expected_minor=$3,counted_minor=$4,note=$5
        WHERE facility_id=$1 AND shift_id=$2
      `, [facility, id, shift.expectedMinor, counted, note]);
      await billingAudit(tx, actor, "shift_closed", "billing_shift", id);
      return this.shift(tx, facility, id);
    });
  }

  recordPayment(actor: SessionUser, invoiceId: string, input: PaymentCommand) {
    requireCashier(actor);
    return this.db.transaction(async (tx) => {
      const facility = actor.facility.id;
      const fingerprint = billingFingerprint(actor, invoiceId, input.revision, input.method, input.amountMinor, input.reference);
      await lockBillingCommand(tx, actor, "payment", input.requestId);
      const { rows: [prior] } = await tx.query<{ id: string; fingerprint: string | null; number: string | null }>(`
        SELECT payment_id AS id,request_fingerprint AS fingerprint,receipt_no AS number
        FROM payment WHERE facility_id=$1 AND command_id=$2
      `, [facility, input.requestId]);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new ConflictException("This payment command was already used.");
        return { id: prior.id, number: prior.number };
      }
      const invoice = await getInvoice(tx, actor, invoiceId, true);
      checkInvoiceRevision(invoice, input.revision);
      requireBalance(invoice, input.amountMinor);
      const { rows: [cashier] } = await tx.query<{ id: string }>(`
        SELECT shift_id AS id FROM billing_shift WHERE facility_id=$1 AND cashier_id=$2 AND closed_at IS NULL FOR NO KEY UPDATE
      `, [facility, actor.id]);
      if (!cashier) throw new ConflictException("Open a cash shift before recording a payment.");
      if (input.method === "cash") {
        const shift = await this.shift(tx, facility, cashier.id);
        if (shift.expectedMinor + input.amountMinor > maxMinor) throw new ConflictException("Close this shift before recording more cash.");
      }
      const { rows: [receipt] } = await tx.query<{ id: string; number: string }>(`
        INSERT INTO payment (facility_id,invoice_id,method,amount,reference,status,paid_at,command_id,
          receipt_no,recorded_by_user,billing_shift_id,request_fingerprint)
        VALUES ($1,$2,$3,$4::numeric/100,$5,'settled',now(),$6,'RCT-'||nextval('billing_receipt_seq'),$7,$8,$9)
        ON CONFLICT DO NOTHING RETURNING payment_id AS id,receipt_no AS number
      `, [facility, invoiceId, input.method, input.amountMinor, input.reference, input.requestId, actor.id, cashier.id, fingerprint]);
      if (!receipt) throw new ConflictException("That payment reference or command has already been recorded.");
      await updateInvoiceBalance(tx, actor, invoice, input.amountMinor);
      await billingAudit(tx, actor, "payment_recorded", "payment", receipt.id, invoice.patientId);
      return receipt;
    });
  }

  requestCredit(actor: SessionUser, invoiceId: string, input: CreditCommand) {
    requireCashier(actor);
    return this.db.transaction(async (tx) => {
      const facility = actor.facility.id;
      const fingerprint = billingFingerprint(actor, invoiceId, input.revision, input.amountMinor, input.reason);
      await lockBillingCommand(tx, actor, "credit", input.requestId);
      const { rows: [prior] } = await tx.query<{ id: string; fingerprint: string }>(`
        SELECT credit_id AS id,request_fingerprint AS fingerprint FROM billing_credit WHERE facility_id=$1 AND request_id=$2
      `, [facility, input.requestId]);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw new ConflictException("This credit command was already used.");
        return { id: prior.id };
      }
      const invoice = await getInvoice(tx, actor, invoiceId, true);
      checkInvoiceRevision(invoice, input.revision);
      requireBalance(invoice, input.amountMinor);
      const { rows: [pending] } = await tx.query<{ amount: number }>(`
        SELECT coalesce(sum(amount_minor),0)::float8 AS amount
        FROM billing_credit WHERE facility_id=$1 AND invoice_id=$2 AND status='pending'
      `, [facility, invoiceId]);
      if ((pending?.amount ?? 0) + input.amountMinor > invoice.balanceMinor) throw new ConflictException("Pending credits already cover this balance.");
      const { rows: [credit] } = await tx.query<{ id: string }>(`
        INSERT INTO billing_credit (facility_id,invoice_id,request_id,request_fingerprint,amount_minor,reason,requested_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING credit_id AS id
      `, [facility, invoiceId, input.requestId, fingerprint, input.amountMinor, input.reason, actor.id]);
      await tx.query("UPDATE invoice SET revision=revision+1 WHERE facility_id=$1 AND invoice_id=$2", [facility, invoiceId]);
      await billingAudit(tx, actor, "credit_requested", "billing_credit", credit!.id, invoice.patientId);
      return credit;
    });
  }

  decideCredit(actor: SessionUser, invoiceId: string, creditId: string, approve: boolean, reason: string) {
    requireBillingAdmin(actor);
    const state = approve ? "approved" : "rejected";
    return this.db.transaction(async (tx) => {
      const facility = actor.facility.id;
      const invoice = await getInvoice(tx, actor, invoiceId, true);
      const { rows: [credit] } = await tx.query<{
        requestedBy: string; status: string; decidedBy: string | null; decisionReason: string | null; amountMinor: number;
      }>(`
        SELECT requested_by AS "requestedBy",status,decided_by AS "decidedBy",decision_reason AS "decisionReason",
          amount_minor::float8 AS "amountMinor" FROM billing_credit
        WHERE facility_id=$1 AND invoice_id=$2 AND credit_id=$3
      `, [facility, invoiceId, creditId]);
      if (!credit) throw new NotFoundException("Credit request not found.");
      if (credit.requestedBy === actor.id) throw new ForbiddenException("Another operator must decide this credit.");
      if (credit.status !== "pending") {
        if (credit.status === state && credit.decidedBy === actor.id && credit.decisionReason === reason) return { id: creditId, status: state };
        throw new ConflictException("This credit already has a decision.");
      }
      if (approve) requireBalance(invoice, credit.amountMinor);
      await tx.query(`
        UPDATE billing_credit SET status=$3,decided_by=$4,decided_at=now(),decision_reason=$5
        WHERE facility_id=$1 AND credit_id=$2
      `, [facility, creditId, state, actor.id, reason]);
      if (approve) await updateInvoiceBalance(tx, actor, invoice, credit.amountMinor);
      else await tx.query("UPDATE invoice SET revision=revision+1 WHERE facility_id=$1 AND invoice_id=$2", [facility, invoiceId]);
      await billingAudit(tx, actor, approve ? "credit_approved" : "credit_rejected", "billing_credit", creditId, invoice.patientId);
      return { id: creditId, status: state };
    });
  }

  private async shift(tx: PoolClient, facility: string, id: string) {
    const { rows: [shift] } = await tx.query<BillingShift>(`
      SELECT ${shiftFields} ${shiftSource} WHERE s.facility_id=$1 AND s.shift_id=$2
    `, [facility, id]);
    if (!shift) throw new NotFoundException("Cash shift not found.");
    return shift;
  }
}
