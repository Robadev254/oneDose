import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import { facilityZone, inventoryAccess, inventoryAudit, inventoryCommand } from "./inventory-access.js";
import { movement, orderState, refreshOrderReceiptState } from "./procurement.service.js";

export const adjustmentKinds = ["count","supplier_return","receipt_reversal","patient_return","dispense_reversal","disposal"] as const;
type Kind = typeof adjustmentKinds[number];
type Adjustment = { kind: Kind; amount: string; source: string | null; revision: number; reason: string };
type Batch = { id: string; itemId: string; status: string; revision: number; quantity: string };
type Pending = Adjustment & { batchId: string; requester: string; status: string };

const batches = `SELECT b.batch_id AS id,b.item_id AS "itemId",b.status,b.inventory_revision AS revision,
  b.qty_on_hand::text AS quantity,b.batch_no AS "batchNo",to_char(b.expiry_date,'YYYY-MM-DD') AS expiry,
  b.return_of_batch_id AS "returnOf",i.code,i.name,i.unit,i.category
  FROM stock_batch b JOIN item i USING (facility_id,item_id)`;

const changes = `SELECT a.adjustment_id AS id,a.kind,a.status,a.amount::text,a.baseline_quantity::text AS baseline,
  a.reason,a.decision_reason AS "decisionReason",a.requested_at AS "requestedAt",a.decided_at AS "decidedAt",
  a.requested_by_user AS "requesterId",u.username AS requester,reviewer.username AS reviewer,b.batch_no AS "batchNo",
  a.batch_id AS "batchId",i.name,a.movement_id AS "movementId"
  FROM inventory_adjustment a JOIN stock_batch b USING (facility_id,batch_id)
  JOIN item i ON i.facility_id=b.facility_id AND i.item_id=b.item_id
  JOIN app_user u ON u.facility_id=a.facility_id AND u.user_id=a.requested_by_user
  LEFT JOIN app_user reviewer ON reviewer.facility_id=a.facility_id AND reviewer.user_id=a.decided_by_user`;

@Injectable()
export class InventoryStockService {
  constructor(private readonly db: Database) {}

  async list(actor: SessionUser, status: string, query: string, offset: number) {
    inventoryAccess(actor);
    const { rows: [result] } = await this.db.query(`
      WITH matches AS (${batches} WHERE b.facility_id=$1
        AND ($2='all' OR b.status=$2 OR ($2='expired' AND b.expiry_date<(now() AT TIME ZONE $5)::date))
        AND ($3='' OR strpos(lower(i.name || ' ' || i.code || ' ' || b.batch_no),lower($3))>0)
      ), page AS (SELECT * FROM matches ORDER BY name,"batchNo",id LIMIT 25 OFFSET $4)
      SELECT coalesce(jsonb_agg(page ORDER BY name,"batchNo",id),'[]') AS items,
        (SELECT count(*)::int FROM matches) AS total FROM page
    `, [actor.facility.id,status,query,offset,facilityZone(actor)]);
    return result!;
  }

  detail(actor: SessionUser, id: string, offset: number) {
    inventoryAccess(actor);
    return this.db.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const params = [actor.facility.id,id];
      const { rows: [batch] } = await tx.query(`${batches} WHERE b.facility_id=$1 AND b.batch_id=$2`,params);
      if (!batch) throw new NotFoundException("Batch not found.");
      const { rows: [history] } = await tx.query(`
        WITH entries AS (
          SELECT m.movement_id AS id,m.type,m.quantity_delta::text AS quantity,m.recorded_at AS at,
            u.username AS actor,m.reference FROM stock_movement m
          LEFT JOIN app_user u ON u.facility_id=m.facility_id AND u.user_id=m.recorded_by_user
          WHERE m.facility_id=$1 AND m.batch_id=$2
          UNION ALL
          SELECT e.event_id,e.status,NULL,e.recorded_at,u.username,e.reason FROM inventory_batch_event e
          JOIN app_user u ON u.facility_id=e.facility_id AND u.user_id=e.actor_id WHERE e.facility_id=$1 AND e.batch_id=$2
        ), page AS (SELECT * FROM entries ORDER BY at DESC,id LIMIT 25 OFFSET $3)
        SELECT coalesce(jsonb_agg(page ORDER BY at DESC,id),'[]') AS history,(SELECT count(*)::int FROM entries) AS total,
          (SELECT coalesce(sum(quantity::numeric),0)::text FROM entries) AS "ledgerQuantity" FROM page
      `, [...params,offset]);
      const { rows: returnLots } = await tx.query(`
        SELECT batch_id AS id,batch_no AS "batchNo",status FROM stock_batch
        WHERE facility_id=$1 AND return_of_batch_id=$2 ORDER BY received_at DESC,batch_id LIMIT 25
      `,params);
      return { batch,...history,returnLots };
    });
  }

  async sources(actor: SessionUser, id: string, offset: number, type: string) {
    inventoryAccess(actor,"operate");
    const dispenseAccess = actor.role === "pharmacist";
    const { rows: [result] } = await this.db.query(`
      WITH matches AS (
        SELECT r.receipt_id AS id,'receipt' AS type,r.quantity::text,r.delivery_reference AS reference,r.received_at AS at
        FROM inventory_goods_receipt r WHERE r.facility_id=$1 AND r.batch_id=$2
        UNION ALL
        SELECT d.dispense_id,'dispense',d.quantity::text,d.dispense_id::text,d.dispensed_at
        FROM dispense d WHERE $3 AND d.facility_id=$1 AND d.batch_id=$2
      ),
      filtered AS (SELECT * FROM matches WHERE $5='all' OR type=$5),
      page AS (SELECT * FROM filtered ORDER BY at DESC,id LIMIT 25 OFFSET $4)
      SELECT coalesce(jsonb_agg(page ORDER BY at DESC,id),'[]') AS items,(SELECT count(*)::int FROM filtered) AS total
      FROM page
    `, [actor.facility.id,id,dispenseAccess,offset,type]);
    return result!;
  }

  async requests(actor: SessionUser, status: string, offset: number) {
    inventoryAccess(actor);
    const { rows: [result] } = await this.db.query(`
      WITH matches AS (${changes} WHERE a.facility_id=$1 AND ($2='all' OR a.status=$2)),
      page AS (SELECT * FROM matches ORDER BY "requestedAt" DESC,id LIMIT 25 OFFSET $3)
      SELECT coalesce(jsonb_agg(page ORDER BY "requestedAt" DESC,id),'[]') AS items,
        (SELECT count(*)::int FROM matches) AS total FROM page
    `, [actor.facility.id,status,offset]);
    return result!;
  }

  safety(actor: SessionUser, id: string, status: "quarantined" | "recalled", reason: string, commandId: string) {
    inventoryAccess(actor,status === "recalled" ? "read" : "operate");
    if (status === "recalled" && actor.role !== "pharmacist") inventoryAccess(actor,"approve");
    return inventoryCommand(this.db,actor,commandId,`batch-state:${id}`,{status,reason},async (tx) => {
      const batch=await this.lockBatch(tx,actor.facility.id,id);
      if (batch.status !== "available" && !(batch.status === "quarantined" && status === "recalled")) {
        throw new ConflictException("The lot cannot move to this safety status.");
      }
      await tx.query("UPDATE stock_batch SET status=$3 WHERE facility_id=$1 AND batch_id=$2", [actor.facility.id,id,status]);
      await this.batchEvent(tx,actor,id,status,reason);
      await inventoryAudit(tx,actor,`lot_${status}`,"stock_batch",id);
      return id;
    });
  }

  request(actor: SessionUser, id: string, data: Adjustment, commandId: string) {
    inventoryAccess(actor,dispatched(data.kind) ? "pharmacy" : "operate");
    return inventoryCommand(this.db,actor,commandId,`adjustment:${id}`,data,async (tx) => {
      const facility = actor.facility.id;
      const batch=await this.lockBatch(tx,facility,id);
      if (batch.revision!==data.revision || (batch.status==="disposed" && !dispatched(data.kind))) throw new ConflictException("The lot changed. Refresh the stock record.");
      if (receiptBased(data.kind)) await this.receiptSource(tx,facility,id,data.source!);
      if (dispatched(data.kind)) await this.dispenseSource(tx,facility,id,data.source!);
      const { rows: [created] } = await tx.query<{ id: string }>(`
        INSERT INTO inventory_adjustment (facility_id,batch_id,kind,amount,baseline_quantity,batch_revision,receipt_id,dispense_id,reason,requested_by_user)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING adjustment_id AS id
      `, [facility,id,data.kind,data.amount,batch.quantity,data.revision,receiptBased(data.kind) ? data.source : null,
        dispatched(data.kind) ? data.source : null,data.reason,actor.id]);
      await inventoryAudit(tx,actor,"stock_change_requested","inventory_adjustment",created!.id);
      return created!.id;
    });
  }

  decide(actor: SessionUser, id: string, decision: "approved" | "rejected", reason: string, commandId: string) {
    inventoryAccess(actor,"approve");
    return inventoryCommand(this.db,actor,commandId,`adjustment-decision:${id}`,{decision,reason},async (tx) => {
      const facility=actor.facility.id;
      const params = [facility,id];
      const { rows: [request] } = await tx.query<Pending>(`
        SELECT kind,amount::text,batch_id AS "batchId",batch_revision AS revision,status,requested_by_user AS requester,
          coalesce(receipt_id,dispense_id) AS source,reason FROM inventory_adjustment
        WHERE facility_id=$1 AND adjustment_id=$2 FOR NO KEY UPDATE
      `,params);
      if (!request) throw new NotFoundException("Stock request not found.");
      if (request.requester===actor.id) throw new ForbiddenException("The stock request requires an independent reviewer.");
      if (request.status!=="pending") throw new ConflictException("The request has already been decided.");
      const applied = decision==="approved" ? await this.apply(tx,actor,request,id) : null;
      await tx.query(`
        UPDATE inventory_adjustment SET status=$3,decided_by_user=$4,decided_at=clock_timestamp(),
          decision_reason=$5,movement_id=$6 WHERE facility_id=$1 AND adjustment_id=$2
      `, [...params,decision,actor.id,reason,applied?.movementId ?? null]);
      if (applied?.order && request.kind === "receipt_reversal") await refreshOrderReceiptState(tx,facility,applied.order);
      await inventoryAudit(tx,actor,`stock_change_${decision}`,"inventory_adjustment",id);
      return id;
    });
  }

  private async apply(tx: PoolClient, actor: SessionUser, request: Pending, id: string) {
    const facility=actor.facility.id;
    const receipt=receiptBased(request.kind) ? await this.receiptSource(tx,facility,request.batchId,request.source!) : null;
    if (receipt) await orderState(tx,facility,receipt.order);
    const batch=await this.lockBatch(tx,facility,request.batchId);
    if (batch.status==="disposed" && !dispatched(request.kind)) throw new ConflictException("This lot is already disposed.");
    if (request.kind==="count" && batch.revision!==request.revision) {
      throw new ConflictException("Stock moved since the count. Reject this request and recount.");
    }
    if (receipt || dispatched(request.kind)) await this.requireSourceBalance(tx,facility,request);
    const destination = dispatched(request.kind) ? await this.quarantineReturn(tx,facility,batch.id,id) : batch.id;
    // Keep all arithmetic in PostgreSQL numeric columns to preserve the stock unit scale.
    const { rows: [update] } = await tx.query<{ delta: string; emptied: boolean }>(`
      WITH change AS (SELECT CASE WHEN $4='count' THEN $3::numeric-qty_on_hand
        WHEN $4 IN ('patient_return','dispense_reversal') THEN $3::numeric ELSE -$3::numeric END AS delta
        FROM stock_batch WHERE facility_id=$1 AND batch_id=$2)
      UPDATE stock_batch b SET qty_on_hand=b.qty_on_hand+change.delta,
        status=CASE WHEN $4='disposal' AND b.qty_on_hand+change.delta=0 THEN 'disposed' ELSE b.status END
      FROM change WHERE b.facility_id=$1 AND b.batch_id=$2 AND b.qty_on_hand+change.delta BETWEEN 0 AND 99999999999.999
      RETURNING change.delta::text AS delta,(b.qty_on_hand=0) AS emptied
    `, [facility,destination,request.amount,request.kind]);
    if (!update) throw new ConflictException("The movement would leave a negative balance or exceed the stock limit.");
    const type = request.kind==="count" || request.kind==="receipt_reversal" ? "adjustment"
      : request.kind==="disposal" ? "disposal" : "return";
    const movementId=Number(update.delta)!==0 ? await movement(tx,actor,destination,update.delta,type,id) : null;
    if (request.kind==="disposal" && update.emptied) await this.batchEvent(tx,actor,destination,"disposed",request.reason);
    return { movementId,order:receipt?.order };
  }

  private async requireSourceBalance(tx: PoolClient, facility: string, request: Pending) {
    const isReceipt=receiptBased(request.kind);
    const source=isReceipt ? "inventory_goods_receipt" : "dispense";
    const key=isReceipt ? "receipt_id" : "dispense_id";
    const { rows: [row] }=await tx.query<{ valid: boolean }>(`
      SELECT s.quantity-coalesce(sum(a.amount),0)>=$4::numeric AS valid FROM ${source} s
      LEFT JOIN inventory_adjustment a ON a.facility_id=s.facility_id AND a.${key}=s.${key} AND a.status='approved'
      WHERE s.facility_id=$1 AND s.${key}=$2 AND s.batch_id=$3 GROUP BY s.quantity
    `,[facility,request.source,request.batchId,request.amount]);
    if (!row?.valid) throw new ConflictException("The request exceeds the remaining quantity on the source record.");
  }

  private async lockBatch(tx: PoolClient, facility: string, id: string) {
    const { rows: [batch] }=await tx.query<Batch>(`
      SELECT batch_id AS id,item_id AS "itemId",status,inventory_revision AS revision,qty_on_hand::text AS quantity
      FROM stock_batch WHERE facility_id=$1 AND batch_id=$2 FOR NO KEY UPDATE
    `,[facility,id]);
    if (!batch) throw new NotFoundException("Batch not found.");
    return batch;
  }

  private async receiptSource(tx: PoolClient, facility: string, batchId: string, source: string) {
    const { rows: [row] }=await tx.query<{ order: string }>(
      'SELECT po_id AS "order" FROM inventory_goods_receipt WHERE facility_id=$1 AND batch_id=$2 AND receipt_id=$3',
      [facility,batchId,source]);
    if (!row) throw new NotFoundException("Receipt source not found for this lot.");
    return row;
  }

  private async dispenseSource(tx: PoolClient, facility: string, batchId: string, source: string) {
    const found=await tx.query("SELECT 1 FROM dispense WHERE facility_id=$1 AND batch_id=$2 AND dispense_id=$3",[facility,batchId,source]);
    if (!found.rowCount) throw new NotFoundException("Dispense source not found for this lot.");
  }

  private async quarantineReturn(tx: PoolClient, facility: string, id: string, adjustmentId: string) {
    const { rows: [row] }=await tx.query<{ id: string }>(`
      INSERT INTO stock_batch (facility_id,item_id,batch_no,expiry_date,unit_cost,status,return_of_batch_id)
      SELECT facility_id,item_id,'RETURN-' || $3::text,expiry_date,unit_cost,'quarantined',batch_id
      FROM stock_batch WHERE facility_id=$1 AND batch_id=$2 RETURNING batch_id AS id
    `, [facility,id,adjustmentId]);
    return row!.id;
  }

  private batchEvent(tx: PoolClient, actor: SessionUser, id: string, status: string, reason: string) {
    return tx.query("INSERT INTO inventory_batch_event (facility_id,batch_id,status,reason,actor_id) VALUES ($1,$2,$3,$4,$5)",
      [actor.facility.id,id,status,reason,actor.id]);
  }
}

export const receiptBased = (kind: Kind) => ["receipt_reversal","supplier_return"].includes(kind);
export const dispatched = (kind: Kind) => ["patient_return","dispense_reversal"].includes(kind);
