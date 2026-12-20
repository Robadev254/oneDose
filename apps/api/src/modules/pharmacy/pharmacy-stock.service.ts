import { createHash } from "node:crypto";
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import { assertCurrentVerification, assertPharmacyRevision, findPharmacyPrescription, lockPharmacyPrescription, recordPharmacyAudit } from "./pharmacy-access.js";
import type { Dispense, DispenseInput, StockBatch, StockItem, StockMovement, StockReceiptInput } from "./pharmacy-stock.types.js";

const activeMedication = "i.category = 'drug' AND i.deleted_at IS NULL";
const batchEligible = `i.deleted_at IS NULL AND b.status = 'available' AND b.qty_on_hand > 0
  AND b.expiry_date IS NOT NULL AND b.expiry_date >= (statement_timestamp() AT TIME ZONE $2)::date`;
const signedPresentationMatches = `
  (NOT (o.catalogue_snapshot ? 'unit') OR i.unit IS NOT DISTINCT FROM (o.catalogue_snapshot->>'unit'))
  AND (NOT (o.catalogue_snapshot ? 'form') OR i.form IS NOT DISTINCT FROM (o.catalogue_snapshot->>'form'))
  AND (NOT (o.catalogue_snapshot ? 'strength') OR i.strength IS NOT DISTINCT FROM (o.catalogue_snapshot->>'strength'))`;
const batchRows = `
  SELECT b.batch_id AS id, b.item_id AS "itemId", i.code AS "itemCode", i.name AS "itemName",
    i.unit, b.batch_no AS "batchNo", to_char(b.expiry_date, 'YYYY-MM-DD') AS "expiryDate",
    b.qty_on_hand::float8 AS quantity, b.status, b.received_at AS "receivedAt", (${batchEligible}) AS eligible
  FROM stock_batch b JOIN item i USING (facility_id, item_id)`;
const dispenseRows = `
  SELECT d.dispense_id AS id, d.batch_id AS "batchId", b.batch_no AS "batchNo",
    d.quantity::float8 AS quantity, d.dispensed_at AS "dispensedAt",
    coalesce(s.display_name, u.username::text) AS "dispensedBy",
    d.remaining_after::float8 AS "remainingQuantity",
    CASE WHEN d.remaining_after = 0 THEN 'dispensed'
      WHEN d.remaining_after > 0 THEN 'partially_dispensed' END AS status
  FROM dispense d JOIN stock_batch b USING (facility_id, batch_id)
  LEFT JOIN staff s ON s.facility_id = d.facility_id AND s.staff_id = d.dispensed_by
  LEFT JOIN app_user u ON u.facility_id = d.facility_id AND u.user_id = d.dispensed_by_user`;

function timezone(actor: SessionUser): string {
  return new Intl.DateTimeFormat("en", { timeZone: actor.facility.timezone }).resolvedOptions().timeZone;
}

function identityKey(text: string): string {
  return text.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function fingerprint(actor: SessionUser, ...fields: unknown[]): string {
  return createHash("sha256").update(JSON.stringify([actor.id, ...fields])).digest("hex");
}

function lockCommand(tx: PoolClient, actor: SessionUser, type: "receipt" | "dispense", id: string) {
  return tx.query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
    [`onedose.pharmacy.${type}`, `${actor.facility.id}:${id}`]);
}

@Injectable()
export class PharmacyStockService {
  constructor(private readonly db: Database) {}

  async stock(actor: SessionUser, search: string, offset: number) {
    const { rows: [result] } = await this.db.query<{ batches: StockBatch[]; total: number }>(`
      WITH matching AS (
        ${batchRows}
        WHERE b.facility_id = $1 AND i.category = 'drug'
          AND (strpos(lower(i.name), lower($3)) > 0 OR strpos(lower(i.code), lower($3)) > 0
            OR strpos(lower(b.batch_no), lower($3)) > 0)
      ), page AS (
        SELECT * FROM matching ORDER BY "itemName", "expiryDate" NULLS LAST, "batchNo", id LIMIT 25 OFFSET $4
      )
      SELECT coalesce((SELECT jsonb_agg(page ORDER BY "itemName", "expiryDate" NULLS LAST, "batchNo", id) FROM page),
        '[]'::jsonb) AS batches, (SELECT count(*)::int FROM matching) AS total
    `, [actor.facility.id, timezone(actor), search, offset]);
    return result!;
  }

  async items(actor: SessionUser, search: string, offset: number) {
    const { rows: [result] } = await this.db.query<{ items: StockItem[]; total: number }>(`
      WITH matching AS (
        SELECT i.item_id AS id, i.code, i.name, i.unit, i.form, i.strength FROM item i
        WHERE i.facility_id = $1 AND ${activeMedication}
          AND (strpos(lower(i.name), lower($2)) > 0 OR strpos(lower(i.code), lower($2)) > 0)
      ), page AS (
        SELECT * FROM matching ORDER BY name, id LIMIT 25 OFFSET $3
      )
      SELECT coalesce((SELECT jsonb_agg(page ORDER BY name, id) FROM page), '[]'::jsonb) AS items,
        (SELECT count(*)::int FROM matching) AS total
    `, [actor.facility.id, search, offset]);
    return result!;
  }

  receive(actor: SessionUser, input: StockReceiptInput) {
    const facility = actor.facility.id;
    const zone = timezone(actor);
    const payload = fingerprint(actor, input.itemId, input.batchNo, input.expiryDate, input.quantity);
    return this.db.transaction(async (tx) => {
      await lockCommand(tx, actor, "receipt", input.commandId);
      const { rows: [existing] } = await tx.query<{ id: string; batchId: string; fingerprint: string }>(`
        SELECT movement_id AS id, batch_id AS "batchId", receipt_command_fingerprint AS fingerprint
        FROM stock_movement WHERE facility_id = $1 AND receipt_command_id = $2
      `, [facility, input.commandId]);
      if (existing) {
        if (existing.fingerprint !== payload) throw new ConflictException("This receipt command was already used.");
        return { id: existing.id, batch: await this.batch(tx, actor, existing.batchId) };
      }

      await this.requireMedication(tx, facility, input.itemId);
      const { rows: [expiry] } = await tx.query<{ past: boolean }>(`
        SELECT $1::date < (statement_timestamp() AT TIME ZONE $2)::date AS past
      `, [input.expiryDate, zone]);
      if (expiry?.past) throw new BadRequestException("Choose an expiry date on or after the facility date.");

      const { rows: [batch] } = await tx.query<{ id: string }>(`
        INSERT INTO stock_batch (facility_id, item_id, batch_no, expiry_date, qty_on_hand) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (facility_id, item_id, batch_no) DO UPDATE
          SET qty_on_hand = stock_batch.qty_on_hand + EXCLUDED.qty_on_hand
          WHERE stock_batch.status = 'available' AND stock_batch.expiry_date = EXCLUDED.expiry_date
            AND stock_batch.qty_on_hand + EXCLUDED.qty_on_hand <= 99999999999.999
        RETURNING batch_id AS id
      `, [facility, input.itemId, input.batchNo, input.expiryDate, input.quantity]);
      if (!batch) throw new ConflictException("The existing batch must be available, match the expiry date, and have room for this quantity.");

      const { rows: [movement] } = await tx.query<{ id: string }>(`
        INSERT INTO stock_movement (facility_id, batch_id, quantity_delta, type, reference, recorded_by_user,
          receipt_command_id, receipt_command_fingerprint)
        VALUES ($1,$2,$3,'receipt',$4,$5,$6,$7) RETURNING movement_id AS id
      `, [facility, batch.id, input.quantity, input.commandId, actor.id, input.commandId, payload]);
      await recordPharmacyAudit(tx, actor, {
        action: "pharmacy.stock_received", entity: "stock_movement", entityId: movement!.id,
        details: { batchId: batch.id },
      });
      return { id: movement!.id, batch: await this.batch(tx, actor, batch.id) };
    });
  }

  movements(actor: SessionUser, batchId: string, offset: number) {
    return this.db.transaction(async (tx) => {
      await this.batch(tx, actor, batchId);
      const { rows: [result] } = await tx.query<{ movements: StockMovement[]; total: number }>(`
        WITH matching AS (
          SELECT m.movement_id AS id, m.type, m.quantity_delta::float8 AS "quantityDelta", m.reference,
            m.recorded_at AS "recordedAt", u.username::text AS "recordedBy"
          FROM stock_movement m
          LEFT JOIN app_user u ON u.facility_id = m.facility_id AND u.user_id = m.recorded_by_user
          WHERE m.facility_id = $1 AND m.batch_id = $2
        ), page AS (
          SELECT * FROM matching ORDER BY "recordedAt" DESC, id LIMIT 25 OFFSET $3
        )
        SELECT coalesce((SELECT jsonb_agg(page ORDER BY "recordedAt" DESC, id) FROM page), '[]'::jsonb) AS movements,
          (SELECT count(*)::int FROM matching) AS total
      `, [actor.facility.id, batchId, offset]);
      return result!;
    });
  }

  eligibleBatches(actor: SessionUser, rxId: string) {
    return this.db.transaction(async (tx) => {
      const prescription = await findPharmacyPrescription(tx, actor, rxId);
      const { rows: batches } = await tx.query<StockBatch>(`
        ${batchRows} JOIN order_item o ON o.facility_id = b.facility_id AND o.order_id = $4
        WHERE b.facility_id = $1 AND b.item_id = $3 AND i.category = 'drug' AND (${batchEligible})
          AND (${signedPresentationMatches})
        ORDER BY b.expiry_date, b.received_at, b.batch_id
      `, [actor.facility.id, timezone(actor), prescription.itemId, prescription.orderId]);
      return { batches };
    });
  }

  dispenses(actor: SessionUser, rxId: string) {
    return this.db.transaction(async (tx) => {
      const prescription = await findPharmacyPrescription(tx, actor, rxId);
      const { rows: dispenses } = await tx.query<Dispense>(`
        ${dispenseRows} WHERE d.facility_id = $1 AND d.rx_id = $2 ORDER BY d.dispensed_at DESC, d.dispense_id
      `, [actor.facility.id, rxId]);
      await recordPharmacyAudit(tx, actor, {
        action: "pharmacy.dispenses_viewed", entity: "prescription", entityId: rxId, patientId: prescription.patientId,
      });
      return { dispenses };
    });
  }

  dispense(actor: SessionUser, rxId: string, input: DispenseInput) {
    const facility = actor.facility.id;
    const mrn = identityKey(input.mrn);
    const patientName = identityKey(input.patientName);
    const payload = fingerprint(actor, rxId, input.batchId, input.quantity, input.revision, mrn, patientName);

    return this.db.transaction(async (tx) => {
      await lockCommand(tx, actor, "dispense", input.commandId);
      const { rows: [existing] } = await tx.query<{ id: string; fingerprint: string | null }>(`
        SELECT dispense_id AS id, request_fingerprint AS fingerprint FROM dispense WHERE facility_id = $1 AND command_id = $2
      `, [facility, input.commandId]);
      if (existing) {
        if (existing.fingerprint !== payload) throw new ConflictException("This dispense command was already used.");
        return this.dispenseRecord(tx, facility, existing.id);
      }

      const prescription = await lockPharmacyPrescription(tx, actor, rxId);
      assertPharmacyRevision(prescription, input.revision);
      assertCurrentVerification(prescription);
      if (mrn !== identityKey(prescription.patientMrn) ||
          patientName !== identityKey(`${prescription.patientFirstName} ${prescription.patientLastName}`)) {
        throw new ConflictException("Confirm both patient identifiers against the current prescription.");
      }
      if (input.quantity > prescription.remainingQuantity) {
        throw new ConflictException("Dispense quantity exceeds the remaining prescription quantity.");
      }

      await this.requireMedication(tx, facility, prescription.itemId, prescription.orderId);
      const debited = await tx.query(`
        UPDATE stock_batch AS b SET qty_on_hand = b.qty_on_hand - $4::numeric
        WHERE b.facility_id = $1 AND b.item_id = $2 AND b.batch_id = $3
          AND b.status = 'available' AND b.expiry_date >= (clock_timestamp() AT TIME ZONE $5)::date
          AND b.qty_on_hand >= $4::numeric
      `, [facility, prescription.itemId, input.batchId, input.quantity, timezone(actor)]);
      if (debited.rowCount !== 1) throw new ConflictException("The selected batch is ineligible or has insufficient stock.");

      const { rows: [dispense] } = await tx.query<{ id: string; remaining: number }>(`
        INSERT INTO dispense (facility_id, rx_id, item_id, batch_id, quantity, dispensed_by, dispensed_by_user,
          command_id, request_fingerprint, remaining_after)
        SELECT p.facility_id, p.rx_id, p.item_id, $3, $4,
          (SELECT staff_id FROM staff WHERE facility_id = $1 AND user_id = $5), $5, $6, $7,
          p.qty - coalesce((SELECT sum(d.quantity) FROM dispense d WHERE d.facility_id = $1 AND d.rx_id = $2), 0) - $4::numeric
        FROM prescription p WHERE p.facility_id = $1 AND p.rx_id = $2
        RETURNING dispense_id AS id, remaining_after::float8 AS remaining
      `, [facility, rxId, input.batchId, input.quantity, actor.id, input.commandId, payload]);

      const completed = dispense!.remaining === 0;
      await tx.query(`
        INSERT INTO stock_movement (facility_id, batch_id, quantity_delta, type, reference, recorded_by_user)
        VALUES ($1,$2,-($3::numeric),'dispense',$4,$5)
      `, [facility, input.batchId, input.quantity, dispense!.id, actor.id]);
      await tx.query(`
        UPDATE prescription SET status = $3, pharmacy_revision = pharmacy_revision + 1 WHERE facility_id = $1 AND rx_id = $2
      `, [facility, rxId, completed ? "dispensed" : "partially_dispensed"]);
      await tx.query("UPDATE order_item SET status = $3 WHERE facility_id = $1 AND order_id = $2",
        [facility, prescription.orderId, completed ? "dispensed" : "in_progress"]);
      await recordPharmacyAudit(tx, actor, {
        action: "pharmacy.dispensed", entity: "dispense", entityId: dispense!.id, patientId: prescription.patientId,
        details: { prescriptionId: rxId, batchId: input.batchId },
      });
      return this.dispenseRecord(tx, facility, dispense!.id);
    });
  }

  private async requireMedication(tx: PoolClient, facility: string, item: string, orderId: string | null = null) {
    const { rows: [record] } = await tx.query<{ matches: boolean }>(`
      SELECT ($3::uuid IS NULL OR (${signedPresentationMatches})) AS matches
      FROM item i LEFT JOIN order_item o ON o.facility_id = i.facility_id AND o.order_id = $3
      WHERE i.facility_id = $1 AND i.item_id = $2 AND ${activeMedication} FOR SHARE OF i
    `, [facility, item, orderId]);
    if (!record) throw new NotFoundException("Medication item not found.");
    if (!record.matches) throw new ConflictException("The catalogue unit, form, or strength no longer matches the signed prescription.");
  }

  private async batch(tx: PoolClient, actor: SessionUser, batchId: string) {
    const { rows: [batch] } = await tx.query<StockBatch>(`
      ${batchRows} WHERE b.facility_id = $1 AND b.batch_id = $3 AND i.category = 'drug'
    `, [actor.facility.id, timezone(actor), batchId]);
    if (!batch) throw new NotFoundException("Medication batch not found.");
    return batch;
  }

  private async dispenseRecord(tx: PoolClient, facility: string, id: string) {
    const { rows: [dispense] } = await tx.query<Dispense>(`
      ${dispenseRows} WHERE d.facility_id = $1 AND d.dispense_id = $2
    `, [facility, id]);
    if (!dispense) throw new NotFoundException("Dispense record not found.");
    return dispense;
  }
}
