import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Printer } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { requestApi, requestError } from "../lib/api";
import { amountLabel, amountMinor, billingPath, billingText, invoiceLabels, invoicePath, useBillingAction } from "../lib/billing";
import type { BillingScope, InvoiceCredit, InvoiceDetail, PaymentReceipt, ServicePrice } from "../lib/billing";
import { ehrDateTime } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import { BillingPrices } from "./billing-prices";

type InvoiceAction = "issue" | "void" | "payment" | "credit" | "approve" | "reject";
const actionLabel: Record<InvoiceAction, string> = {
  issue: "Issue invoice", void: "Void invoice", payment: "Record payment", credit: "Request credit",
  approve: "Approve credit", reject: "Reject credit",
};
const methodLabel = { cash: "Cash", mpesa: "M-Pesa (manual)", card: "Card", insurance: "Insurance" } as const;

export function BillingInvoice({ id, scope, user }: { id: string; scope: BillingScope; user: SessionUser }) {
  const [search, setSearch] = useSearchParams();
  const [selection, setSelection] = useState<{ action: InvoiceAction; credit?: InvoiceCredit } | null>(null);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState("");
  const result = useQuery({
    queryKey: [...scope, "invoice", id], gcTime: 0,
    queryFn: ({ signal }) => requestApi<InvoiceDetail>(`billing/invoices/${encodeURIComponent(id)}`, { signal }),
  });
  function recorded(message: string, receipt?: string) {
    setNotice(message);
    setSelection(null);
    setAdding(false);
    if (receipt) setSearch({ receipt });
  }
  const remove = useBillingAction<InvoiceDetail>(scope, () => recorded("Charge removed."));

  return (
    <div className="page-stack">
      <Link className="back-link billing-navigation" to={billingPath}><ArrowLeft size={16} aria-hidden="true" /> Invoice list</Link>
      {result.isPending && <p role="status">Loading invoice…</p>}
      {result.isError && <section className="panel identity-panel">
        <p role="alert" className="form-error">{requestError(result.error)}</p>
        <div><button type="button" className="secondary-action" onClick={() => void result.refetch()}>Refresh invoice</button></div>
      </section>}
      {notice && <p role="status" className="form-success billing-navigation">{notice}</p>}
      {result.isSuccess && (() => {
        const invoice = result.data;
        const receipt = invoice.payments.find((payment) => payment.id === search.get("receipt") && payment.number);
        const money = (minor: number) => amountLabel(minor, invoice.currency);
        const cashier = user.role === "billing" && invoice.currency === "KES";
        const draft = cashier && invoice.status === "draft";
        const open = cashier && invoice.balanceMinor > 0 && ["issued", "partially_paid"].includes(invoice.status);
        const canVoid = cashier && ["draft", "issued"].includes(invoice.status) &&
          !invoice.pendingCredits && !invoice.creditedMinor && !invoice.payments.some(({ status }) => ["pending", "settled"].includes(status));
        const choose = (action: InvoiceAction, credit?: InvoiceCredit) => { setAdding(false); setSelection({ action, credit }); setNotice(""); };

        if (receipt) return <Receipt invoice={invoice} receipt={receipt} user={user} />;
        return (
          <>
            <section className="panel identity-panel" aria-labelledby="bill-heading">
              <div className="panel-header">
                <div><h2 id="bill-heading">{invoice.number}</h2>
                  <p>{invoice.firstName} {invoice.lastName} · {invoice.mrn} · {invoice.visitNo}</p></div>
                <span className="pill neutral">{invoiceLabels[invoice.status]}</span>
              </div>
              <dl className="billing-summary">
                <div><dt>Invoice total</dt><dd>{money(invoice.totalMinor)}</dd></div>
                {invoice.coveredMinor > 0 && <div><dt>Payer allocation</dt><dd>{money(invoice.coveredMinor)}</dd></div>}
                <div><dt>Payments</dt><dd>{money(invoice.paidMinor)}</dd></div>
                <div><dt>Approved credits</dt><dd>{money(invoice.creditedMinor)}</dd></div>
                <div><dt>Patient balance</dt><dd>{invoice.status === "void" ? "—" : money(invoice.balanceMinor)}</dd></div>
              </dl>
              {invoice.voidReason && <p>{invoice.voidReason}</p>}
              <div className="form-actions">
                {draft && <button type="button" className="secondary-action"
                  onClick={() => { setSelection(null); setAdding(true); setNotice(""); }}>Add service</button>}
                {draft && <button type="button" className="primary-link" onClick={() => choose("issue")}>Issue invoice</button>}
                {open && <button type="button" className="primary-link" onClick={() => choose("payment")}>Record payment</button>}
                {open && <button type="button" className="secondary-action" onClick={() => choose("credit")}>Request credit</button>}
                {canVoid && <button type="button" className="secondary-action" onClick={() => choose("void")}>Void invoice</button>}
              </div>
            </section>
            {selection && <InvoiceActionForm key={`${selection.action}:${selection.credit?.id ?? ""}`} invoice={invoice}
              scope={scope} action={selection.action} credit={selection.credit} onClose={() => setSelection(null)} onSaved={recorded} />}
            {adding && draft && <AddCharge invoice={invoice} scope={scope} onClose={() => setAdding(false)} onSaved={recorded} />}
            <section className="panel identity-panel" aria-labelledby="invoice-charges">
              <h3 id="invoice-charges">Charges</h3>
              {remove.isError && <p role="alert" className="form-error">{requestError(remove.error)}</p>}
              {invoice.lines.length ? <div className="table-scroll" tabIndex={0} role="region" aria-label="Invoice charges">
                <table className="identity-table"><thead><tr><th scope="col">Service</th><th scope="col">Quantity</th>
                  <th scope="col">Rate</th><th scope="col">Amount</th>{draft && <th scope="col">Action</th>}</tr></thead>
                  <tbody>{invoice.lines.map((line) => <tr key={line.id}>
                    <td>{line.description}</td><td>{line.quantity}</td><td>{money(line.priceMinor)}</td><td>{money(line.totalMinor)}</td>
                    {draft && <td><button type="button" className="secondary-action" disabled={remove.isPending}
                      aria-label={`Remove ${line.description}`} onClick={() => remove.mutate({
                        path: `invoices/${invoice.id}/lines/${line.id}`, method: "DELETE", body: () => ({ revision: invoice.revision }),
                      })}>Remove</button></td>}
                  </tr>)}</tbody>
                </table>
              </div> : <p>No charges on this invoice.</p>}
            </section>
            <section className="panel identity-panel" aria-labelledby="invoice-payments">
              <h3 id="invoice-payments">Payments and receipts</h3>
              {invoice.payments.length ? <div className="table-scroll" tabIndex={0} role="region" aria-label="Invoice payments">
                <table className="identity-table"><thead><tr><th scope="col">Receipt</th><th scope="col">Method</th>
                  <th scope="col">Amount</th><th scope="col">Status</th></tr></thead>
                  <tbody>{invoice.payments.map((payment) => <tr key={payment.id}>
                    <td>{payment.number ? <Link className="text-link" to={`?receipt=${payment.id}`}>{payment.number}</Link> : "Legacy payment"}
                      {payment.paidAt && <small className="identity-table-detail">{ehrDateTime(payment.paidAt, user.facility.timezone)}</small>}</td>
                    <td>{methodLabel[payment.method]}{payment.reference && <small className="identity-table-detail">{payment.reference}</small>}</td>
                    <td>{money(payment.amountMinor)}</td><td className="billing-capitalize">{payment.status}</td>
                  </tr>)}</tbody>
                </table>
              </div> : <p>No payments have been recorded.</p>}
            </section>
            <section className="panel identity-panel" aria-labelledby="invoice-credits">
              <h3 id="invoice-credits">Credits</h3>
              {invoice.credits.length ? <ul className="billing-credit-list">{invoice.credits.map((credit) => <li key={credit.id}>
                <div><strong>{money(credit.amountMinor)}</strong> <span className="pill neutral billing-capitalize">{credit.status}</span></div>
                <p>{credit.reason} <small className="identity-table-detail">Requested by {credit.requestedBy}</small></p>
                {credit.decisionReason && <p>{credit.decisionReason} <small className="identity-table-detail">Reviewed by {credit.decidedBy}</small></p>}
                {user.role === "admin" && invoice.currency === "KES" && credit.status === "pending" && <div className="form-actions">
                  <button type="button" className="secondary-action" onClick={() => choose("approve", credit)}>Approve credit</button>
                  <button type="button" className="secondary-action" onClick={() => choose("reject", credit)}>Reject credit</button>
                </div>}
              </li>)}</ul> : <p>No credits have been requested.</p>}
            </section>
          </>
        );
      })()}
    </div>
  );
}

function InvoiceActionForm({ invoice, scope, action, credit, onClose, onSaved }: {
  invoice: InvoiceDetail; scope: BillingScope; action: InvoiceAction; credit?: InvoiceCredit;
  onClose: () => void; onSaved: (message: string, receipt?: string) => void;
}) {
  const [method, setMethod] = useState<"cash" | "mpesa">("cash");
  const [revision] = useState(invoice.revision);
  const path = `invoices/${invoice.id}`;
  const money = action === "payment" || action === "credit";
  const save = useBillingAction<{ id: string }>(scope, ({ id }) => onSaved({
    issue: "Invoice issued.", void: "Invoice voided.", payment: "Payment recorded.", credit: "Credit requested.",
    approve: "Credit approved.", reject: "Credit rejected.",
  }[action], action === "payment" ? id : undefined));
  return (
    <section className="panel identity-panel" aria-labelledby="invoice-action-title">
      <h3 id="invoice-action-title">{actionLabel[action]}</h3>
      <form className="identity-form" onSubmit={(event) => {
        event.preventDefault();
        if (save.isPending) return;
        const form = new FormData(event.currentTarget);
        if (action === "payment") save.mutate({ path: `${path}/payments`, idempotent: true, body: () => ({
          revision, method, amountMinor: amountMinor(billingText(form, "amount")),
          reference: method === "mpesa" ? billingText(form, "reference") : undefined,
        }) });
        else if (action === "credit") save.mutate({ path: `${path}/credits`, idempotent: true, body: () => ({
          revision, amountMinor: amountMinor(billingText(form, "amount")), reason: billingText(form, "reason"),
        }) });
        else if (credit) save.mutate({ path: `${path}/credits/${credit.id}`, method: "PATCH",
          body: () => ({ action, reason: billingText(form, "reason") }) });
        else save.mutate({ path, method: "PATCH",
          body: () => ({ action, revision, reason: action === "void" ? billingText(form, "reason") : undefined }) });
      }}>
        {money && <>
          <p>Outstanding balance {amountLabel(invoice.balanceMinor, invoice.currency)}</p>
          <label>Amount (KES)<input name="amount" inputMode="decimal" maxLength={13} required /></label>
        </>}
        {action === "payment" && <>
          <label>Method<select name="method" value={method} onChange={(event) => setMethod(event.currentTarget.value as typeof method)}>
            <option value="cash">Cash</option><option value="mpesa">M-Pesa (manual)</option>
          </select></label>
          {method === "mpesa" && <label>Payment reference<input name="reference" maxLength={40} minLength={4} required />
            <small>Record a payment already confirmed outside OneDose.</small>
          </label>}
          <Link className="text-link" to={`${billingPath}/shifts`}>View cash shifts</Link>
        </>}
        {action === "issue" && <p>Issuing locks the current charges and makes the invoice payable.</p>}
        {credit && <p>Requested credit {amountLabel(credit.amountMinor, invoice.currency)}</p>}
        {action !== "payment" && action !== "issue" && <label>Reason<textarea name="reason" rows={3} required maxLength={500} /></label>}
        {save.isError && <p role="alert" className="form-error">{requestError(save.error)}</p>}
        <div className="form-actions">
          <button type="submit" className="primary-link" disabled={save.isPending}>{save.isPending ? "Recording…" : actionLabel[action]}</button>
          <button type="button" className="secondary-action" disabled={save.isPending} onClick={onClose}>Close</button>
        </div>
      </form>
    </section>
  );
}

function AddCharge({ invoice, scope, onClose, onSaved }: {
  invoice: InvoiceDetail; scope: BillingScope; onClose: () => void; onSaved: (message: string) => void;
}) {
  const [service, setService] = useState<ServicePrice | null>(null);
  const [revision] = useState(invoice.revision);
  const save = useBillingAction<InvoiceDetail>(scope, () => onSaved("Charge recorded."));
  if (!service) return <>
    <BillingPrices scope={scope} administrator={false} onPick={setService} />
    <div><button type="button" className="secondary-action" onClick={onClose}>Close service picker</button></div>
  </>;
  return (
    <section className="panel identity-panel" aria-labelledby="invoice-service-heading">
      <h3 id="invoice-service-heading">{service.name}</h3>
      <form className="identity-form" onSubmit={(event) => {
        event.preventDefault();
        if (save.isPending) return;
        const form = new FormData(event.currentTarget);
        save.mutate({ path: `invoices/${invoice.id}/lines`, body: () => ({
          revision, serviceId: service.serviceId, quantity: Number(billingText(form, "quantity")),
        }) });
      }}>
        <p>Existing charges for this service keep their recorded rate.</p>
        <label>Quantity<input type="number" name="quantity" min={1} max={1000} step={1} defaultValue={1} required /></label>
        {save.isError && <p role="alert" className="form-error">{requestError(save.error)}</p>}
        <div className="form-actions">
          <button type="submit" className="primary-link" disabled={save.isPending}>Save charge</button>
          <button type="button" className="secondary-action" disabled={save.isPending} onClick={onClose}>Close</button>
        </div>
      </form>
    </section>
  );
}

function Receipt({ invoice, receipt, user }: { invoice: InvoiceDetail; receipt: PaymentReceipt; user: SessionUser }) {
  return (
    <section className="panel identity-panel billing-printable" aria-labelledby="billing-receipt">
      <div className="panel-header">
        <div><p>{user.facility.name}</p><h2 id="billing-receipt">Receipt {receipt.number}</h2></div>
        <div className="form-actions billing-navigation">
          <Link className="secondary-action" to={invoicePath(invoice.id)}>Back to invoice</Link>
          <button type="button" className="primary-link" onClick={() => window.print()}><Printer size={16} aria-hidden="true" /> Print receipt</button>
        </div>
      </div>
      <dl className="billing-summary">
        <div><dt>Invoice</dt><dd>{invoice.number}</dd></div>
        <div><dt>Patient</dt><dd>{invoice.firstName} {invoice.lastName}</dd></div>
        <div><dt>MRN</dt><dd>{invoice.mrn}</dd></div>
        <div><dt>Received</dt><dd>{amountLabel(receipt.amountMinor, invoice.currency)}</dd></div>
        <div><dt>Method</dt><dd>{methodLabel[receipt.method]}</dd></div>
        {receipt.reference && <div><dt>Reference</dt><dd>{receipt.reference}</dd></div>}
        {receipt.paidAt && <div><dt>Recorded at</dt><dd>{ehrDateTime(receipt.paidAt, user.facility.timezone)}</dd></div>}
        {receipt.cashier && <div><dt>Recorded by</dt><dd>{receipt.cashier}</dd></div>}
      </dl>
    </section>
  );
}
