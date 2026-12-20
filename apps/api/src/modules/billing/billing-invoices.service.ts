import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import {
  billableVisit, billingAudit, billingFingerprint, checkInvoiceRevision, currentBillingDay, getInvoice,
  invoiceFields, invoiceSource, lockBillingCommand, maxMinor, requireBillingAdmin, requireCashier, selfPayId,
} from "./billing-access.js";

const visitSource = "FROM visit v JOIN patient p USING (facility_id,patient_id)";

@Injectable()
export class BillingInvoicesService {
  constructor(private readonly db: Database) {}

  visits(actor: SessionUser, search: string, offset: number) {
    return this.db.transaction(async (tx) => {
      const { rows: [result] } = await tx.query(`
        WITH matching AS (
          SELECT v.visit_id AS id,v.visit_no AS number,v.opened_at AS "openedAt",
            p.first_name AS "firstName",p.last_name AS "lastName",p.mrn,existing.invoice_id AS "invoiceId"
          ${visitSource}
          LEFT JOIN LATERAL (
            SELECT i.invoice_id FROM invoice i WHERE i.facility_id=v.facility_id AND i.visit_id=v.visit_id
              AND i.status<>'void' ORDER BY i.created_at DESC,i.invoice_id LIMIT 1
          ) existing ON true
          WHERE v.facility_id=$1 AND ${billableVisit}
            AND ($2='' OR strpos(lower(v.visit_no || ' ' || p.mrn || ' ' || p.first_name || ' ' || p.last_name),lower($2))>0)
        ), page AS (SELECT * FROM matching ORDER BY "openedAt" DESC,id LIMIT 25 OFFSET $3)
        SELECT coalesce((SELECT jsonb_agg(page ORDER BY "openedAt" DESC,id) FROM page),'[]') AS visits,
          (SELECT count(*)::int FROM matching) AS total
      `, [actor.facility.id, search, offset]);
      await billingAudit(tx, actor, "visits_viewed", "visit", null);
      return result;
    });
  }

  invoices(actor: SessionUser, search: string, status: string, offset: number) {
    return this.db.transaction(async (tx) => {
      const { rows: [result] } = await tx.query(`
        WITH matching AS (
          SELECT ${invoiceFields} ${invoiceSource}
          WHERE i.facility_id=$1 AND p.deleted_at IS NULL
            AND ($2='all' OR ($2='open' AND i.status IN ('draft','issued','partially_paid'))
              OR ($2='credits' AND credits.pending>0) OR i.status=$2)
            AND ($3='' OR strpos(lower(i.invoice_no || ' ' || v.visit_no || ' ' || p.mrn || ' ' || p.first_name || ' ' || p.last_name),lower($3))>0)
        ), page AS (SELECT * FROM matching ORDER BY "createdAt" DESC,id LIMIT 25 OFFSET $4)
        SELECT coalesce((SELECT jsonb_agg(page ORDER BY "createdAt" DESC,id) FROM page),'[]') AS invoices,
          (SELECT count(*)::int FROM matching) AS total
      `, [actor.facility.id, status, search, offset]);
      await billingAudit(tx, actor, "worklist_viewed", "invoice", null);
      return result;
    });
  }

  async prices(actor: SessionUser, search: string, offset: number) {
    return this.db.transaction(async (tx) => {
      const facility = actor.facility.id;
      const payer = await selfPayId(tx, facility);
      const today = currentBillingDay(actor);
      const { rows: [result] } = await tx.query(`
        WITH matching AS (
          SELECT s.service_id AS "serviceId",s.code,s.name,
            (p.unit_price*100)::float8 AS "priceMinor",to_char(p.effective_from,'YYYY-MM-DD') AS "effectiveFrom",
            (upcoming.unit_price*100)::float8 AS "nextPriceMinor",to_char(upcoming.effective_from,'YYYY-MM-DD') AS "nextEffectiveFrom"
          FROM service_catalogue s
          LEFT JOIN LATERAL (
            SELECT unit_price,effective_from FROM payer_price_list
            WHERE facility_id=s.facility_id AND service_id=s.service_id AND payer_id=$2 AND currency='KES' AND effective_from<=$3
            ORDER BY effective_from DESC LIMIT 1
          ) p ON true
          LEFT JOIN LATERAL (
            SELECT unit_price,effective_from FROM payer_price_list
            WHERE facility_id=s.facility_id AND service_id=s.service_id AND payer_id=$2 AND currency='KES' AND effective_from>$3
            ORDER BY effective_from LIMIT 1
          ) upcoming ON true
          WHERE s.facility_id=$1 AND s.active AND strpos(lower(s.name || ' ' || s.code),lower($4))>0
        ), page AS (SELECT * FROM matching ORDER BY name,"serviceId" LIMIT 25 OFFSET $5)
        SELECT coalesce((SELECT jsonb_agg(page ORDER BY name,"serviceId") FROM page),'[]') AS prices,
          (SELECT count(*)::int FROM matching) AS total, $3::date::text AS today
      `, [facility, payer, today, search, offset]);
      return result;
    });
  }

  setPrice(actor: SessionUser, service: string, priceMinor: number, effectiveFrom: string) {
    requireBillingAdmin(actor);
    return this.db.transaction(async (tx) => {
      const facility = actor.facility.id;
      const payer = await selfPayId(tx, facility);
      const params = [facility, payer, service, effectiveFrom, priceMinor];
      const existing = async () => {
        const { rows: [price] } = await tx.query<{ id: string; minor: number }>(`
          SELECT price_id AS id,(unit_price*100)::float8 AS minor FROM payer_price_list
          WHERE facility_id=$1 AND payer_id=$2 AND service_id=$3 AND effective_from=$4 AND currency='KES'
        `, params.slice(0, 4));
        if (price && price.minor !== priceMinor) throw new ConflictException("A price already exists for that date. Choose a different effective date.");
        return price;
      };
      const prior = await existing();
      if (prior) return { id: prior.id };
      if (effectiveFrom < currentBillingDay(actor)) throw new ConflictException("Choose today or a future effective date.");
      const { rows: [saved] } = await tx.query<{ id: string }>(`
        INSERT INTO payer_price_list (facility_id,payer_id,service_id,effective_from,unit_price)
        SELECT $1,$2,s.service_id,$4,$5::numeric/100 FROM service_catalogue s
        WHERE s.facility_id=$1 AND s.service_id=$3 AND s.active
        ON CONFLICT (facility_id,payer_id,service_id,currency,effective_from) DO NOTHING RETURNING price_id AS id
      `, params);
      if (!saved) {
        const replay = await existing();
        if (!replay) throw new NotFoundException("Service not found.");
        return { id: replay.id };
      }
      await billingAudit(tx, actor, "price_added", "payer_price_list", saved.id);
      return saved;
    });
  }

  create(actor: SessionUser, visitId: string, requestId: string) {
    requireCashier(actor);
    return this.db.transaction(async (tx) => {
      const facility = actor.facility.id;
      const fingerprint = billingFingerprint(actor, visitId);
      await lockBillingCommand(tx, actor, "invoice", requestId);
      const { rows: [earlier] } = await tx.query<{ id: string; fingerprint: string }>(`
        SELECT invoice_id AS id,request_fingerprint AS fingerprint FROM invoice WHERE facility_id=$1 AND request_id=$2
      `, [facility, requestId]);
      if (earlier) {
        if (earlier.fingerprint !== fingerprint) throw new ConflictException("This invoice command was already used.");
        return this.detail(tx, actor, earlier.id);
      }
      const { rows: [visit] } = await tx.query<{ patientId: string }>(`
        SELECT p.patient_id AS "patientId" ${visitSource}
        WHERE v.facility_id=$1 AND v.visit_id=$2 AND ${billableVisit} FOR NO KEY UPDATE OF v
      `, [facility, visitId]);
      if (!visit) throw new NotFoundException("Billable visit not found.");
      const { rows: [active] } = await tx.query<{ id: string }>(`
        SELECT invoice_id AS id FROM invoice WHERE facility_id=$1 AND visit_id=$2 AND status<>'void'
        ORDER BY created_at DESC,invoice_id LIMIT 1
      `, [facility, visitId]);
      if (active) throw new ConflictException({ message: "This visit already has an invoice.", invoiceId: active.id });
      const { rows: [invoice] } = await tx.query<{ id: string }>(`
        INSERT INTO invoice (facility_id,visit_id,payer_id,invoice_no,created_by_user,request_id,request_fingerprint)
        VALUES ($1,$2,$3,'INV-'||nextval('billing_invoice_seq'),$4,$5,$6) RETURNING invoice_id AS id
      `, [facility, visitId, await selfPayId(tx, facility), actor.id, requestId, fingerprint]);
      await billingAudit(tx, actor, "invoice_created", "invoice", invoice!.id, visit.patientId);
      return this.detail(tx, actor, invoice!.id);
    });
  }

  read(actor: SessionUser, id: string) {
    return this.db.transaction(async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      const detail = await this.detail(tx, actor, id);
      await billingAudit(tx, actor, "invoice_viewed", "invoice", id, detail.patientId);
      return detail;
    });
  }

  saveLine(actor: SessionUser, invoiceId: string, serviceId: string, quantity: number, revision: number) {
    requireCashier(actor);
    return this.db.transaction(async (tx) => {
      const invoice = await getInvoice(tx, actor, invoiceId, true);
      checkInvoiceRevision(invoice, revision);
      if (invoice.status !== "draft") throw new ConflictException("Only a draft invoice can change its charges.");
      const facility = actor.facility.id;
      const source = `service:${serviceId}`;
      const { rows: [line] } = await tx.query<{ id: string; priceMinor: number }>(`
        SELECT line_id AS id,(unit_price*100)::float8 AS "priceMinor" FROM invoice_line
        WHERE facility_id=$1 AND invoice_id=$2 AND source_key=$3
      `, [facility, invoiceId, source]);
      let lineId = line?.id;
      if (line) {
        if (line.priceMinor * quantity > maxMinor) throw new ConflictException("This charge exceeds the supported amount.");
        await tx.query("UPDATE invoice_line SET qty=$4 WHERE facility_id=$1 AND invoice_id=$2 AND line_id=$3",
          [facility, invoiceId, lineId, quantity]);
      } else {
        const { rows: [price] } = await tx.query<{ id: string; priceMinor: number; name: string }>(`
          SELECT px.price_id AS id,(px.unit_price*100)::float8 AS "priceMinor",s.name
          FROM payer_price_list px JOIN service_catalogue s USING (facility_id,service_id)
          JOIN invoice i ON i.facility_id=px.facility_id AND i.payer_id=px.payer_id AND i.currency=px.currency
          WHERE px.facility_id=$1 AND i.invoice_id=$2 AND s.service_id=$3 AND s.active AND px.effective_from<=$4
          ORDER BY px.effective_from DESC LIMIT 1
        `, [facility, invoiceId, serviceId, currentBillingDay(actor)]);
        if (!price) throw new ConflictException("This service has no active price for the invoice.");
        if (price.priceMinor * quantity > maxMinor) throw new ConflictException("This charge exceeds the supported amount.");
        const { rows: [saved] } = await tx.query<{ id: string }>(`
          INSERT INTO invoice_line (facility_id,invoice_id,service_id,description,qty,unit_price,source_key,price_id)
          VALUES ($1,$2,$3,$4,$5,$6::numeric/100,$7,$8) RETURNING line_id AS id
        `, [facility, invoiceId, serviceId, price.name, quantity, price.priceMinor, source, price.id]);
        lineId = saved!.id;
      }
      await this.refreshDraft(tx, facility, invoiceId, invoice.coveredMinor);
      await billingAudit(tx, actor, "charge_saved", "invoice_line", lineId!, invoice.patientId);
      return this.detail(tx, actor, invoiceId);
    });
  }

  removeLine(actor: SessionUser, invoiceId: string, lineId: string, revision: number) {
    requireCashier(actor);
    return this.db.transaction(async (tx) => {
      const invoice = await getInvoice(tx, actor, invoiceId, true);
      checkInvoiceRevision(invoice, revision);
      if (invoice.status !== "draft") throw new ConflictException("Only a draft invoice can change its charges.");
      const facility = actor.facility.id;
      const result = await tx.query("DELETE FROM invoice_line WHERE facility_id=$1 AND invoice_id=$2 AND line_id=$3",
        [facility, invoiceId, lineId]);
      if (!result.rowCount) throw new NotFoundException("Invoice charge not found.");
      await this.refreshDraft(tx, facility, invoiceId, invoice.coveredMinor);
      await billingAudit(tx, actor, "charge_removed", "invoice_line", lineId, invoice.patientId);
      return this.detail(tx, actor, invoiceId);
    });
  }

  transition(actor: SessionUser, id: string, action: "issue" | "void", revision: number, reason: string | null) {
    requireCashier(actor);
    return this.db.transaction(async (tx) => {
      const invoice = await getInvoice(tx, actor, id, true);
      checkInvoiceRevision(invoice, revision);
      const facility = actor.facility.id;
      if (action === "issue") {
        if (invoice.status !== "draft") throw new ConflictException("Only a draft invoice can be issued.");
        const { rows: [lines] } = await tx.query<{ present: boolean }>(`
          SELECT EXISTS(SELECT 1 FROM invoice_line WHERE facility_id=$1 AND invoice_id=$2) AS present
        `, [facility, id]);
        if (!lines?.present) throw new ConflictException("Add a priced charge before issuing the invoice.");
        await tx.query(`
          UPDATE invoice SET status=$3,issued_at=now(),issued_by_user=$4,revision=revision+1
          WHERE facility_id=$1 AND invoice_id=$2
        `, [facility, id, invoice.patientMinor === 0 ? "paid" : "issued", actor.id]);
      } else {
        const { rows: [payments] } = await tx.query<{ present: boolean }>(`
          SELECT EXISTS(SELECT 1 FROM payment WHERE facility_id=$1 AND invoice_id=$2 AND status IN ('pending','settled')) AS present
        `, [facility, id]);
        if (!["draft", "issued"].includes(invoice.status) || payments?.present || invoice.creditedMinor || invoice.pendingCredits) {
          throw new ConflictException("Only an unpaid invoice without pending payments or credits can be voided.");
        }
        await tx.query("UPDATE invoice SET status='void',void_reason=$3,revision=revision+1 WHERE facility_id=$1 AND invoice_id=$2",
          [facility, id, reason]);
      }
      await billingAudit(tx, actor, action === "issue" ? "invoice_issued" : "invoice_voided", "invoice", id, invoice.patientId);
      return this.detail(tx, actor, id);
    });
  }

  private async refreshDraft(tx: PoolClient, facility: string, id: string, coveredMinor: number) {
    const { rows: [sum] } = await tx.query<{ amount: number }>(`
      SELECT coalesce(sum(line_total*100),0)::float8 AS amount FROM invoice_line WHERE facility_id=$1 AND invoice_id=$2
    `, [facility, id]);
    const amount = sum?.amount ?? 0;
    if (amount > maxMinor || amount < coveredMinor) throw new ConflictException("The resulting invoice total is outside the supported balance.");
    await tx.query("UPDATE invoice SET total=$3::numeric/100,amount_patient=($3::numeric/100)-amount_covered,revision=revision+1 WHERE facility_id=$1 AND invoice_id=$2",
      [facility, id, amount]);
  }

  private async detail(tx: PoolClient, actor: SessionUser, id: string) {
    const invoice = await getInvoice(tx, actor, id);
    const params = [actor.facility.id, id];
    const { rows: lines } = await tx.query(`
      SELECT line_id AS id,service_id AS "serviceId",price_id AS "priceId",description,
        qty::float8 AS quantity,(unit_price*100)::float8 AS "priceMinor",(line_total*100)::float8 AS "totalMinor"
      FROM invoice_line WHERE facility_id=$1 AND invoice_id=$2 ORDER BY description,line_id
    `, params);
    const { rows: payments } = await tx.query(`
      SELECT p.payment_id AS id,p.receipt_no AS number,p.method,(p.amount*100)::float8 AS "amountMinor",
        p.reference,p.status,p.paid_at AS "paidAt",u.username::text AS cashier
      FROM payment p LEFT JOIN app_user u ON u.facility_id=p.facility_id AND u.user_id=p.recorded_by_user
      WHERE p.facility_id=$1 AND p.invoice_id=$2 ORDER BY p.paid_at DESC NULLS LAST,p.payment_id
    `, params);
    const { rows: credits } = await tx.query(`
      SELECT c.credit_id AS id,c.amount_minor::float8 AS "amountMinor",c.status,c.reason,
        c.requested_at AS "requestedAt",r.username::text AS "requestedBy",c.decided_at AS "decidedAt",
        a.username::text AS "decidedBy",c.decision_reason AS "decisionReason"
      FROM billing_credit c JOIN app_user r ON r.facility_id=c.facility_id AND r.user_id=c.requested_by
      LEFT JOIN app_user a ON a.facility_id=c.facility_id AND a.user_id=c.decided_by
      WHERE c.facility_id=$1 AND c.invoice_id=$2 ORDER BY c.requested_at DESC,c.credit_id
    `, params);
    return { ...invoice, lines, payments, credits };
  }
}
