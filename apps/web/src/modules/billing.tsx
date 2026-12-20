import { useState } from "react";
import type { FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FilePlus2 } from "lucide-react";
import { Link, NavLink, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import { amountLabel, billingKey, billingPath, billingText, invoiceLabels, invoicePath, useBillingAction } from "../lib/billing";
import type { BillableVisit, BillingScope, InvoiceSummary } from "../lib/billing";
import { ehrDateTime } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import { BillingInvoice } from "./billing-invoice";
import { BillingPrices } from "./billing-prices";
import { CashShifts } from "./billing-shifts";
import { WorkspaceUnavailable } from "./module-workspace";
import "./billing.css";

export function Billing({ user }: { user: SessionUser }) {
  const scope = [...billingKey, user.facility.id, user.id];
  const cashier = user.role === "billing";
  return (
    <div className="page-stack">
      <Link className="back-link billing-navigation" to="/"><ArrowLeft size={16} aria-hidden="true" /> Dashboard</Link>
      <header className="page-header billing-navigation"><h1>Billing & cashier</h1></header>
      <nav className="view-nav billing-navigation" aria-label="Billing">
        <NavLink to={billingPath} end>Invoices</NavLink>
        {cashier && <NavLink to={`${billingPath}/visits`}>Find a visit</NavLink>}
        <NavLink to={`${billingPath}/shifts`}>Cash shifts</NavLink>
        <NavLink to={`${billingPath}/prices`}>Service prices</NavLink>
      </nav>
      <Routes>
        <Route index element={<Invoices scope={scope} cashier={cashier} />} />
        <Route path="visits" element={cashier ? <Visits scope={scope} timezone={user.facility.timezone} /> : <WorkspaceUnavailable />} />
        <Route path="invoices/:id" element={<InvoiceRoute scope={scope} user={user} />} />
        <Route path="shifts" element={<CashShifts scope={scope} cashier={cashier} timezone={user.facility.timezone} />} />
        <Route path="prices" element={<BillingPrices scope={scope} administrator={!cashier} />} />
        <Route path="*" element={<WorkspaceUnavailable />} />
      </Routes>
    </div>
  );
}

function InvoiceRoute({ scope, user }: { scope: BillingScope; user: SessionUser }) {
  const { id } = useParams();
  return id ? <BillingInvoice key={id} id={id} scope={scope} user={user} /> : <WorkspaceUnavailable />;
}

function Invoices({ scope, cashier }: { scope: BillingScope; cashier: boolean }) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState(cashier ? "open" : "all");
  const [page, setPage] = useState(1);
  const args = new URLSearchParams({ query: search, status, page: String(page) });
  const result = useQuery({
    queryKey: [...scope, "invoices", search, status, page], gcTime: 0,
    queryFn: ({ signal }) => requestApi<{ invoices: InvoiceSummary[]; total: number }>(`billing/invoices?${args}`, { signal }),
  });
  return (
    <section className="panel identity-panel" aria-labelledby="invoices-heading">
      <div className="panel-header">
        <h2 id="invoices-heading">Invoices</h2>
        {cashier && <Link className="primary-link" to={`${billingPath}/visits`}><FilePlus2 size={17} aria-hidden="true" /> New invoice</Link>}
      </div>
      <form className="identity-form compact-search" onSubmit={(event) => {
        event.preventDefault();
        setSearch(billingText(new FormData(event.currentTarget), "query"));
        setPage(1);
      }}>
        <label>Find an invoice<input name="query" type="search" maxLength={128} placeholder="Invoice, visit, name or MRN" /></label>
        <label>Status<select value={status} onChange={(event) => { setStatus(event.currentTarget.value); setPage(1); }}>
          <option value="open">Open invoices</option><option value="credits">Pending credits</option><option value="all">All invoices</option>
          {Object.entries(invoiceLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select></label>
        <button type="submit" className="secondary-action">Search</button>
      </form>
      {result.isPending && <p role="status">Loading invoices…</p>}
      {result.isError && <p className="form-error" role="alert">{requestError(result.error)}</p>}
      {result.data && <>
        {result.data.invoices.length ? <div className="table-scroll" role="region" aria-label="Invoice list" tabIndex={0}>
          <table className="identity-table">
            <thead><tr><th scope="col">Invoice</th><th scope="col">Patient</th><th scope="col">Status</th><th scope="col">Total</th><th scope="col">Balance</th></tr></thead>
            <tbody>{result.data.invoices.map((invoice) => <tr key={invoice.id}>
              <td><Link className="text-link" to={invoicePath(invoice.id)}>{invoice.number}</Link><small className="identity-table-detail">{invoice.visitNo}</small></td>
              <td>{invoice.firstName} {invoice.lastName}<small className="identity-table-detail">{invoice.mrn}</small></td>
              <td><span className="pill neutral">{invoiceLabels[invoice.status]}</span>
                {invoice.pendingCredits > 0 && <small className="identity-table-detail">Credit review pending</small>}</td>
              <td>{amountLabel(invoice.totalMinor, invoice.currency)}</td><td>{invoice.status === "void" ? "—" : amountLabel(invoice.balanceMinor, invoice.currency)}</td>
            </tr>)}</tbody>
          </table>
        </div> : <p>No invoices on this page.</p>}
        <Pagination page={page} total={result.data.total} onPageChange={setPage} />
      </>}
    </section>
  );
}

function Visits({ scope, timezone }: { scope: BillingScope; timezone: string }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const navigate = useNavigate();
  const args = new URLSearchParams({ query: search, page: String(page) });
  const result = useQuery({
    queryKey: [...scope, "visits", search, page], gcTime: 0,
    queryFn: ({ signal }) => requestApi<{ visits: BillableVisit[]; total: number }>(`billing/visits?${args}`, { signal }),
  });
  const create = useBillingAction<{ id: string }>(scope, ({ id }) => navigate(invoicePath(id)));

  function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSearch(billingText(new FormData(event.currentTarget), "query"));
    setPage(1);
  }

  return (
    <section className="panel identity-panel" aria-labelledby="billable-visits-heading">
      <h2 id="billable-visits-heading">Find a checked-in visit</h2>
      <form className="identity-form compact-search" onSubmit={find}>
        <label>Patient or visit<input name="query" type="search" maxLength={128} placeholder="Visit number, name or MRN" /></label>
        <button className="secondary-action" type="submit">Search visits</button>
      </form>
      {result.isPending && <p role="status">Loading visits…</p>}
      {result.isError && <p className="form-error" role="alert">{requestError(result.error)}</p>}
      {create.isError && <p className="form-error" role="alert">{requestError(create.error)}</p>}
      {result.data && <>
        {result.data.visits.length ? <div className="table-scroll" role="region" aria-label="Billable visits" tabIndex={0}>
          <table className="identity-table">
            <thead><tr><th scope="col">Visit</th><th scope="col">Patient</th><th scope="col">Opened</th><th scope="col">Invoice</th></tr></thead>
            <tbody>{result.data.visits.map((visit) => <tr key={visit.id}>
              <td>{visit.number}</td><td>{visit.firstName} {visit.lastName}<small className="identity-table-detail">{visit.mrn}</small></td>
              <td><time dateTime={visit.openedAt}>{ehrDateTime(visit.openedAt, timezone)}</time></td>
              <td>{visit.invoiceId ? <Link className="text-link" to={invoicePath(visit.invoiceId)}>Open invoice</Link>
                : <button type="button" className="secondary-action" disabled={create.isPending}
                  aria-label={`Create invoice for ${visit.firstName} ${visit.lastName}`}
                  onClick={() => create.mutate({ path: "invoices", body: () => ({ visitId: visit.id }), idempotent: true })}>
                  Create invoice
                </button>}</td>
            </tr>)}</tbody>
          </table>
        </div> : <p>No billable visits on this page.</p>}
        <Pagination page={page} total={result.data.total} onPageChange={setPage} />
      </>}
    </section>
  );
}
