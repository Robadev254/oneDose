import { ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { lockVisit, recordEhrAudit } from "../ehr/ehr-access.js";
import type { SessionUser } from "../identity/identity.types.js";

export type DiagnosticKind = "lab" | "imaging";
export type OrderContext = { orderId: string; facilityId: string; patientId: string; actor: SessionUser };

export function requireDiagnosticRole(actor: SessionUser, kind: DiagnosticKind | "ehr") {
  const role = kind === "imaging" ? "radiology" : kind === "ehr" ? "doctor" : kind;
  const permission = kind === "imaging" ? "radiology" : kind;
  if (actor.mustChangePassword) throw new ForbiddenException("Change your temporary password to continue.");
  if (actor.role !== role || !actor.permissions.includes(permission)) {
    throw new ForbiddenException(kind === "ehr" ? "Doctor access is required." : "Diagnostic department access is required.");
  }
}

export function requireNurseCollection(actor: SessionUser) {
  if (actor.mustChangePassword || actor.role !== "nurse" || !actor.permissions.includes("ehr")) {
    throw new ForbiddenException("Nurse access is required for chart-based specimen collection.");
  }
}

export async function lockDiagnosticOrder(tx: PoolClient, actor: SessionUser, orderId: string, kind: DiagnosticKind, options: { allowLegacy?: boolean; visitId?: string } = {}): Promise<OrderContext> {
  const facilityId = actor.facility.id;
  const { rows: [order] } = await tx.query<{ visitId: string }>(`
    SELECT visit_id AS "visitId" FROM order_item
    WHERE facility_id=$1 AND order_id=$2 AND kind=$3 AND (signed_at IS NOT NULL OR $4)
      AND ($5::uuid IS NULL OR visit_id=$5)
  `, [facilityId, orderId, kind, options.allowLegacy ?? false, options.visitId ?? null]);
  if (!order) throw new NotFoundException("Diagnostic order not found.");
  const visit = await lockVisit(tx, actor, order.visitId);
  const { rows: [current] } = await tx.query<{ status: string }>(`
    SELECT status FROM order_item WHERE facility_id=$1 AND order_id=$2 FOR NO KEY UPDATE
  `, [facilityId, orderId]);
  if (visit.status === "cancelled" || !current || current.status === "cancelled") {
    throw new ConflictException("The order or visit was cancelled.");
  }
  return { orderId, facilityId, patientId: visit.patientId, actor };
}

export function orderParams(order: OrderContext): [string, string] {
  return [order.facilityId, order.orderId];
}

export function diagnosticAudit(tx: PoolClient, order: OrderContext, action: string, entity: string, entityId: string) {
  return recordEhrAudit(tx, order.actor, { action: `diagnostics.${action}`, entity, entityId, patientId: order.patientId });
}

export function checkDraftLineage(latest: { id: string; releasedAt: Date | null } | undefined, previousId: string | null, reason: string | null) {
  if ((latest?.id ?? null) !== previousId || (latest && !latest.releasedAt)) {
    throw new ConflictException("The current version changed. Refresh before creating a draft.");
  }
  checkDraftReason(Boolean(latest), reason);
}

export function checkDraftReason(amendment: boolean, reason: string | null) {
  if (amendment !== Boolean(reason)) {
    throw new ConflictException(amendment ? "Enter a reason for the amendment." : "Only an amendment takes a reason.");
  }
}

export function checkRevision(current: number, expected: number | null) {
  if (current !== expected) throw new ConflictException("This draft changed. Refresh it before continuing.");
}

export function duplicateCode(error: unknown, message: string): never {
  if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
    throw new ConflictException(message);
  }
  throw error;
}
