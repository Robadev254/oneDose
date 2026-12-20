import { ConflictException, Injectable, NotFoundException, ForbiddenException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import { facilityZone, inventoryAccess, inventoryAudit, inventoryCommand } from "./inventory-access.js";

type Line = { itemId: string; quantity: string; unitCost: string };
type Receipt = { lineId: string; batchNo: string; expiry: string | null; quantity: string; reference: string };

const orderRows = `SELECT p.po_id AS id,p.number,p.status,p.created_at AS "createdAt",p.ordered_at AS "orderedAt",
  p.created_by_user AS "creatorId",creator.username AS creator,approver.username AS approver,s.name AS supplier,
  p.cancellation_reason AS "cancellationReason"
  FROM purchase_order p JOIN supplier s USING (facility_id,supplier_id)
  LEFT JOIN app_user creator ON creator.facility_id=p.facility_id AND creator.user_id=p.created_by_user
  LEFT JOIN app_user approver ON approver.facility_id=p.facility_id AND approver.user_id=p.approved_by_user`;

export async function orderState(tx: PoolClient, facility: string, order: string) {
  const { rows: [state] } = await tx.query<{ status: string; creator: string | null }>(`
    SELECT status,created_by_user AS creator FROM purchase_order WHERE facility_id=$1 AND po_id=$2 FOR NO KEY UPDATE
  `, [facility,order]);
  if (!state) throw new NotFoundException("Purchase order not found.");
  return state;
}

const lineBalances = `WITH reversed AS (
  SELECT receipt_id,sum(amount) AS quantity FROM inventory_adjustment
  WHERE facility_id=$1 AND kind='receipt_reversal' AND status='approved' GROUP BY receipt_id
), receipt_totals AS (
  SELECT r.line_id,sum(r.quantity-coalesce(x.quantity,0)) AS received FROM inventory_goods_receipt r
  LEFT JOIN reversed x USING (receipt_id) WHERE r.facility_id=$1 AND r.po_id=$2 GROUP BY r.line_id
), lines AS (
  SELECT l.line_id,l.item_id,l.quantity,l.unit_cost,coalesce(t.received,0) AS received
  FROM purchase_order_line l LEFT JOIN receipt_totals t USING (line_id)
  WHERE l.facility_id=$1 AND l.po_id=$2
)`;

export async function refreshOrderReceiptState(tx: PoolClient, facility: string, order: string) {
  await tx.query(`${lineBalances}, totals AS (
    SELECT bool_and(quantity=received) AS complete,bool_or(received>0) AS started FROM lines
  ) UPDATE purchase_order p SET status=CASE WHEN complete THEN 'received'
    WHEN started THEN 'part_received' ELSE 'ordered' END
    FROM totals WHERE p.facility_id=$1 AND p.po_id=$2
  `, [facility,order]);
}

export async function movement(tx: PoolClient, actor: SessionUser, batch: string, quantity: string, type: string, reference: string) {
  const { rows: [row] } = await tx.query<{ id: string }>(`
    INSERT INTO stock_movement (facility_id,batch_id,quantity_delta,type,reference,recorded_by_user)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING movement_id AS id
  `, [actor.facility.id,batch,quantity,type,reference,actor.id]);
  return row!.id;
}

@Injectable()
export class ProcurementService {
  constructor(private readonly db: Database) {}

  async options(actor: SessionUser, search: string) {
    inventoryAccess(actor);
    const { rows: [result] } = await this.db.query(`
      SELECT (SELECT coalesce(jsonb_agg(s),'[]') FROM (
        SELECT supplier_id AS id,name FROM supplier WHERE facility_id=$1
          AND ($2='' OR strpos(lower(name),lower($2))>0) ORDER BY name,id LIMIT 50
      ) s) AS suppliers,
      (SELECT coalesce(jsonb_agg(i),'[]') FROM (
        SELECT item_id AS id,name,code,unit,category FROM item WHERE facility_id=$1 AND deleted_at IS NULL
          AND ($2='' OR strpos(lower(name || ' ' || code),lower($2))>0) ORDER BY name,id LIMIT 50
      ) i) AS items
    `, [actor.facility.id,search]);
    return result!;
  }

  supplier(actor: SessionUser, name: string, commandId: string) {
    inventoryAccess(actor,"operate");
    return inventoryCommand(this.db,actor,commandId,"supplier",{name},async (tx) => {
      const params = [actor.facility.id,name];
      const { rows: [added] } = await tx.query<{ id: string }>(`
        INSERT INTO supplier (facility_id,name) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING supplier_id AS id
      `, params);
      if (!added) throw new ConflictException("A supplier with this name already exists.");
      await inventoryAudit(tx,actor,"supplier_added","supplier",added.id);
      return added.id;
    });
  }

  async list(actor: SessionUser, status: string, search: string, offset: number) {
    inventoryAccess(actor);
    const { rows: [result] } = await this.db.query(`
      WITH matches AS (${orderRows} WHERE p.facility_id=$1 AND ($2='all' OR p.status=$2)
        AND ($3='' OR strpos(lower(p.number || ' ' || s.name),lower($3))>0)),
      page AS (SELECT * FROM matches ORDER BY "createdAt" DESC,id LIMIT 25 OFFSET $4)
      SELECT coalesce(jsonb_agg(page ORDER BY "createdAt" DESC,id),'[]') AS items,
        (SELECT count(*)::int FROM matches) AS total FROM page
    `, [actor.facility.id,status,search,offset]);
    return result!;
  }

  detail(actor: SessionUser, id: string, offset: number) {
    inventoryAccess(actor);
    return this.db.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const params = [actor.facility.id,id];
      const { rows: [order] } = await tx.query(`${orderRows} WHERE p.facility_id=$1 AND p.po_id=$2`, params);
      if (!order) throw new NotFoundException("Purchase order not found.");
      const { rows: lines } = await tx.query(`${lineBalances}
        SELECT l.line_id AS id,i.name,i.code,i.unit,i.category,l.quantity::text,l.received::text,l.unit_cost::text AS "unitCost"
        FROM lines l JOIN item i ON i.facility_id=$1 AND i.item_id=l.item_id ORDER BY i.name,l.line_id
      `, params);
      const { rows: [history] } = await tx.query(`
        WITH matches AS (
          SELECT r.receipt_id AS id,r.line_id AS "lineId",b.batch_id AS "batchId",b.batch_no AS "batchNo",
            r.quantity::text,r.delivery_reference AS reference,u.username AS actor,r.received_at AS "receivedAt"
          FROM inventory_goods_receipt r JOIN stock_batch b USING (facility_id,batch_id)
          JOIN app_user u ON u.facility_id=r.facility_id AND u.user_id=r.received_by_user
          WHERE r.facility_id=$1 AND r.po_id=$2
        ), page AS (SELECT * FROM matches ORDER BY "receivedAt" DESC,id LIMIT 25 OFFSET $3)
        SELECT coalesce(jsonb_agg(page ORDER BY "receivedAt" DESC,id),'[]') AS receipts,
          (SELECT count(*)::int FROM matches) AS total FROM page
      `, [...params,offset]);
      return { order,lines,...history };
    });
  }

  create(actor: SessionUser, supplier: string, lines: Line[], commandId: string) {
    inventoryAccess(actor,"operate");
    return inventoryCommand(this.db,actor,commandId,"purchase",{supplier,lines},async (tx) => {
      const facility=actor.facility.id;
      const { rows: [order] } = await tx.query<{ id: string }>(`
        INSERT INTO purchase_order (facility_id,supplier_id,number,created_by_user)
        SELECT facility_id,supplier_id,'PO-' || nextval('inventory_order_number_seq'),$3 FROM supplier
        WHERE facility_id=$1 AND supplier_id=$2 RETURNING po_id AS id
      `, [facility,supplier,actor.id]);
      if (!order) throw new NotFoundException("Supplier not found.");
      const items = lines.map(({ itemId }) => itemId);
      const found = await tx.query("SELECT item_id FROM item WHERE facility_id=$1 AND item_id=ANY($2::uuid[]) AND deleted_at IS NULL FOR SHARE",
        [facility,items]);
      if (found.rowCount !== items.length) throw new NotFoundException("An active catalogue item was not found.");
      await tx.query(`
        INSERT INTO purchase_order_line (facility_id,po_id,item_id,quantity,unit_cost)
        SELECT $1,$2,x."itemId",x.quantity,x."unitCost"
        FROM jsonb_to_recordset($3::jsonb) AS x("itemId" uuid,quantity numeric,"unitCost" numeric)
      `, [facility,order.id,JSON.stringify(lines)]);
      await inventoryAudit(tx,actor,"purchase_drafted","purchase_order",order.id);
      return order.id;
    });
  }

  decide(actor: SessionUser, id: string, action: "approve" | "cancel", reason: string | null, commandId: string) {
    inventoryAccess(actor, action === "approve" ? "approve" : "read");
    return inventoryCommand(this.db,actor,commandId,`purchase-decision:${id}`,{action,reason},async (tx) => {
      const params = [actor.facility.id,id];
      const state = await orderState(tx,actor.facility.id,id);
      if (action === "approve") {
        if (state.creator === actor.id) throw new ForbiddenException("The order requires an independent approver.");
        if (state.status !== "draft") throw new ConflictException("Only draft orders can be approved.");
        const { rowCount } = await tx.query("SELECT 1 FROM purchase_order_line WHERE facility_id=$1 AND po_id=$2 LIMIT 1",params);
        if (!rowCount) throw new ConflictException("Add at least one order line.");
        await tx.query(`UPDATE purchase_order SET status='ordered',ordered_at=clock_timestamp(),approved_by_user=$3
          WHERE facility_id=$1 AND po_id=$2`, [...params,actor.id]);
      } else {
        if (state.creator !== actor.id) inventoryAccess(actor,"approve");
        if (!["draft","ordered"].includes(state.status)) throw new ConflictException("This order has already received stock.");
        const receipts = await tx.query("SELECT 1 FROM inventory_goods_receipt WHERE facility_id=$1 AND po_id=$2 LIMIT 1",params);
        if (receipts.rowCount) throw new ConflictException("Orders with receipt history remain in the ledger.");
        await tx.query(`UPDATE purchase_order SET status='cancelled',cancelled_by_user=$3,cancelled_at=clock_timestamp(),
          cancellation_reason=$4 WHERE facility_id=$1 AND po_id=$2`, [...params,actor.id,reason]);
      }
      await inventoryAudit(tx,actor,action === "approve" ? "purchase_approved" : "purchase_cancelled","purchase_order",id);
      return id;
    });
  }

  receive(actor: SessionUser, id: string, input: Receipt, commandId: string) {
    inventoryAccess(actor,"operate");
    return inventoryCommand(this.db,actor,commandId,`goods-receipt:${id}`,input,async (tx) => {
      const facility = actor.facility.id;
      const state = await orderState(tx,facility,id);
      if (!["ordered","part_received"].includes(state.status)) throw new ConflictException("This order is unavailable for receipt.");
      const { rows: [line] } = await tx.query<{ itemId: string; unitCost: string; room: boolean; category: string }>(`
        ${lineBalances} SELECT l.item_id AS "itemId",l.unit_cost::text AS "unitCost",l.quantity-l.received >= $4::numeric AS room,i.category
        FROM lines l JOIN item i ON i.facility_id=$1 AND i.item_id=l.item_id AND i.deleted_at IS NULL WHERE l.line_id=$3
        FOR SHARE OF i
      `, [facility,id,input.lineId,input.quantity]);
      if (!line) throw new NotFoundException("Active purchase order line not found.");
      if (!line.room) throw new ConflictException("Receipt exceeds the remaining ordered quantity.");
      if (line.category === "drug" && !input.expiry) throw new ConflictException("Medication lots require an expiry date.");
      if (input.expiry) {
        const { rows: [expiry] } = await tx.query<{ past: boolean }>(
          "SELECT $1::date < (statement_timestamp() AT TIME ZONE $2)::date AS past", [input.expiry,facilityZone(actor)]);
        if (expiry?.past) throw new ConflictException("The lot expiry precedes the facility date.");
      }
      const { rows: [batch] } = await tx.query<{ id: string }>(`
        INSERT INTO stock_batch (facility_id,item_id,batch_no,expiry_date,qty_on_hand,unit_cost) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (facility_id,item_id,batch_no) DO UPDATE SET qty_on_hand=stock_batch.qty_on_hand+EXCLUDED.qty_on_hand
        WHERE stock_batch.status='available' AND stock_batch.expiry_date IS NOT DISTINCT FROM EXCLUDED.expiry_date
          AND stock_batch.qty_on_hand+EXCLUDED.qty_on_hand<=99999999999.999 RETURNING batch_id AS id
      `, [facility,line.itemId,input.batchNo,input.expiry,input.quantity,line.unitCost]);
      if (!batch) throw new ConflictException("The existing lot must be available, match the expiry, and have space for the receipt.");
      const movementId = await movement(tx,actor,batch.id,input.quantity,"receipt",`PO:${commandId}`);
      const { rows: [receipt] } = await tx.query<{ id: string }>(`
        INSERT INTO inventory_goods_receipt (facility_id,po_id,line_id,batch_id,movement_id,quantity,delivery_reference,received_by_user)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING receipt_id AS id
      `, [facility,id,input.lineId,batch.id,movementId,input.quantity,input.reference,actor.id]);
      await refreshOrderReceiptState(tx,facility,id);
      await inventoryAudit(tx,actor,"goods_received","inventory_goods_receipt",receipt!.id);
      return receipt!.id;
    });
  }
}
