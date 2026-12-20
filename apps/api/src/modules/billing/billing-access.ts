import { createHash } from "node:crypto";
import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { CanActivate, ExecutionContext } from "@nestjs/common";
import type { PoolClient } from "pg";
import { signedIn } from "../identity/auth.http.js";
import type { IdentityRequest, SessionUser } from "../identity/identity.types.js";

export const maxMinor = 999999999999;
export const billableVisit = "v.status <> 'cancelled' AND p.deleted_at IS NULL AND p.status <> 'merged'";

@Injectable()
export class BillingGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const actor = signedIn(context.switchToHttp().getRequest<IdentityRequest>());
    if (actor.mustChangePassword) throw new ForbiddenException("Change your temporary password to continue.");
    if (!actor.permissions.includes("billing") ||
      !(actor.role === "billing" || (actor.role === "admin" && actor.permissions.includes("admin")))) {
      throw new ForbiddenException("Billing access is required.");
    }
    return true;
  }
}

export function requireCashier(actor: SessionUser) {
  if (actor.role !== "billing") throw new ForbiddenException("A billing officer is required for this action.");
}

export function requireBillingAdmin(actor: SessionUser) {
  if (actor.role !== "admin") throw new ForbiddenException("An administrator is required for this action.");
}

export function lockBillingCommand(tx: PoolClient, actor: SessionUser, action: string, id: string) {
  return tx.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))",
    [`onedose.billing.${action}`, `${actor.facility.id}:${id}`]);
}

export function billingFingerprint(actor: SessionUser, ...values: unknown[]) {
  return createHash("sha256").update(JSON.stringify([actor.id, ...values])).digest("hex");
}

export function currentBillingDay(actor: SessionUser) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: actor.facility.timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

export async function selfPayId(tx: PoolClient, facilityId: string) {
  const { rows: [payer] } = await tx.query<{ id: string }>(`
    SELECT payer_id AS id FROM payer WHERE facility_id=$1 AND type='self' ORDER BY code LIMIT 1
  `, [facilityId]);
  if (!payer) throw new ConflictException("Configure a self-pay account for this facility.");
  return payer.id;
}

export async function billingAudit(tx: PoolClient, actor: SessionUser, action: string,
  entity: string, entityId: string | null, patientId: string | null = null) {
  await tx.query(`
    INSERT INTO audit_log (facility_id,user_id,patient_id,action,entity,entity_id)
    VALUES ($1,$2,$3,$4,$5,$6)
  `, [actor.facility.id, actor.id, patientId, `billing.${action}`, entity, entityId]);
}

const invoiceBalances = `
  LEFT JOIN LATERAL (
    SELECT coalesce(sum((x.amount * 100)::bigint),0) AS paid
    FROM payment x WHERE x.facility_id=i.facility_id AND x.invoice_id=i.invoice_id AND x.status='settled'
  ) payments ON true
  LEFT JOIN LATERAL (
    SELECT coalesce(sum(c.amount_minor) FILTER (WHERE c.status='approved'),0) AS credited,
      count(*) FILTER (WHERE c.status='pending')::int AS pending
    FROM billing_credit c WHERE c.facility_id=i.facility_id AND c.invoice_id=i.invoice_id
  ) credits ON true`;

export const invoiceSource = `
  FROM invoice i JOIN visit v USING (facility_id,visit_id) JOIN patient p USING (facility_id,patient_id)
  ${invoiceBalances}`;

export const invoiceFields = `
  i.invoice_id AS id, i.invoice_no AS number, i.visit_id AS "visitId", v.visit_no AS "visitNo",
  p.patient_id AS "patientId", p.first_name AS "firstName", p.last_name AS "lastName", p.mrn,
  i.currency, i.status, i.revision, i.created_at AS "createdAt", i.issued_at AS "issuedAt",
  i.void_reason AS "voidReason", (i.total*100)::float8 AS "totalMinor",
  (i.amount_covered*100)::float8 AS "coveredMinor", (i.amount_patient*100)::float8 AS "patientMinor",
  payments.paid::float8 AS "paidMinor", credits.credited::float8 AS "creditedMinor", credits.pending AS "pendingCredits",
  greatest(0, i.amount_patient*100-payments.paid-credits.credited)::float8 AS "balanceMinor"`;

export interface BillingInvoice {
  id: string;
  visitId: string;
  patientId: string;
  currency: string;
  status: "draft" | "issued" | "partially_paid" | "paid" | "void";
  revision: number;
  totalMinor: number;
  coveredMinor: number;
  patientMinor: number;
  paidMinor: number;
  creditedMinor: number;
  balanceMinor: number;
  pendingCredits: number;
}

export async function getInvoice(tx: PoolClient, actor: SessionUser, id: string, lock = false) {
  const params = [actor.facility.id, id];
  if (lock) {
    // Read totals after acquiring the lock so a waiter sees other committed payments and credits.
    await tx.query("SELECT 1 FROM invoice WHERE facility_id=$1 AND invoice_id=$2 FOR NO KEY UPDATE", params);
  }
  const { rows: [invoice] } = await tx.query<BillingInvoice>(`
    SELECT ${invoiceFields} ${invoiceSource}
    WHERE i.facility_id=$1 AND i.invoice_id=$2 AND p.deleted_at IS NULL
  `, params);
  if (!invoice) throw new NotFoundException("Invoice not found.");
  if (lock && invoice.currency !== "KES") throw new ConflictException("This invoice uses a currency outside the cashier workspace.");
  return invoice;
}

export function checkInvoiceRevision(invoice: BillingInvoice, revision: number) {
  if (invoice.revision !== revision) throw new ConflictException("This invoice changed. Refresh it and try again.");
}

export function requireBalance(invoice: BillingInvoice, value: number) {
  if (!["issued", "partially_paid"].includes(invoice.status) || value > invoice.balanceMinor) {
    throw new ConflictException("The amount exceeds the available balance on an issued invoice.");
  }
}

export function updateInvoiceBalance(tx: PoolClient, actor: SessionUser, invoice: BillingInvoice, appliedMinor: number) {
  const status = appliedMinor === invoice.balanceMinor ? "paid" : "partially_paid";
  return tx.query("UPDATE invoice SET status=$3,revision=revision+1 WHERE facility_id=$1 AND invoice_id=$2",
    [actor.facility.id, invoice.id, status]);
}
