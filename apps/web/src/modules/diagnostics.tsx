import { useState } from "react";
import type { FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, Route, Routes, useParams } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import { diagnosticModules, diagnosticPriority, diagnosticsKey } from "../lib/diagnostics";
import type { DiagnosticModule, DiagnosticOrder, ImagingDetail, LabDetail } from "../lib/diagnostics";
import { ehrDateTime, ehrFormText } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import { DiagnosticStatus } from "./diagnostics-actions";
import type { DiagnosticScope } from "./diagnostics-actions";
import { LabOrder } from "./diagnostics-lab";
import { ImagingOrder } from "./diagnostics-imaging";
import { WorkspaceUnavailable } from "./module-workspace";
import "./diagnostics.css";

export function Diagnostics({ user, module }: { user: SessionUser; module: DiagnosticModule }) {
  const scope = [...diagnosticsKey, user.facility.id, user.id, module];
  return <Routes>
    <Route index element={<DiagnosticWorklist user={user} scope={scope} module={module} />} />
    <Route path="orders/:orderId" element={<OrderRoute scope={scope} user={user} module={module} />} />
    <Route path="*" element={<WorkspaceUnavailable />} />
  </Routes>;
}

function DiagnosticWorklist({ user, scope, module }: { user: SessionUser; scope: DiagnosticScope; module: DiagnosticModule }) {
  const [state, setState] = useState("active");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const filters = new URLSearchParams({ query: search, state, page: String(page) });
  const list = useQuery({
    queryKey: [...scope, "orders", search, state, page],
    queryFn: ({ signal }) => requestApi<{ orders: Omit<DiagnosticOrder, "dateOfBirth" | "orderedBy">[]; total: number }>(`${module}/orders?${filters}`, { signal }),
    gcTime: 0,
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = ehrFormText(new FormData(event.currentTarget), "query");
    if (query === search && page === 1) void list.refetch();
    setSearch(query); setPage(1);
  }
  return <div className="page-stack">
    <header className="page-header"><h1>{diagnosticModules[module]} worklist</h1></header>
    <section className="panel identity-panel diagnostics-stack">
      <div className="panel-header"><h2>Signed orders</h2>
        <button type="button" className="secondary-action" disabled={list.isFetching} onClick={() => void list.refetch()}>Refresh</button></div>
      <form className="identity-form diagnostics-filters" onSubmit={submit}>
        <label>Find an order<input name="query" type="search" placeholder="Name, MRN, visit number, or test" maxLength={128} /></label>
        <label>Order state<select value={state} onChange={(event) => { setState(event.target.value); setPage(1); }}>
          <option value="active">Active</option><option value="complete">Released</option><option value="all">All</option>
        </select></label>
        <button type="submit" className="primary-link">Search</button>
      </form>
      {list.isPending && <p role="status">Loading orders…</p>}
      {list.isError && <p role="alert" className="form-error">{requestError(list.error)}</p>}
      {list.data?.orders.length === 0 && <p>No signed orders match these filters.</p>}
      {list.data && list.data.orders.length > 0 && <div className="table-scroll" tabIndex={0} role="region" aria-label="Diagnostic orders">
        <table className="identity-table">
          <thead><tr><th scope="col">Order</th><th scope="col">Patient</th><th scope="col">Priority</th><th scope="col">State</th><th scope="col">Signed</th></tr></thead>
          <tbody>{list.data.orders.map((order) => <tr key={order.id}>
            <td><Link to={`orders/${order.id}`} className="back-link">{order.name}</Link></td>
            <td><strong>{order.patientName}</strong><small className="identity-table-detail">{order.mrn} · {order.visitNumber}</small></td>
            <td>{diagnosticPriority[order.priority]}</td><td><DiagnosticStatus status={order.status} /></td>
            <td>{ehrDateTime(order.signedAt, user.facility.timezone)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {list.data && <Pagination page={page} total={list.data.total} onPageChange={setPage} />}
    </section>
  </div>;
}

function OrderRoute({ scope, user, module }: { scope: DiagnosticScope; user: SessionUser; module: DiagnosticModule }) {
  const { orderId } = useParams();
  return orderId ? <OrderDetail key={orderId} orderId={orderId} scope={scope} user={user} module={module} /> : <WorkspaceUnavailable />;
}

function OrderDetail({ orderId, scope, user, module }: { orderId: string; scope: DiagnosticScope; user: SessionUser; module: DiagnosticModule }) {
  const [notice, setNotice] = useState("");
  const detail = useQuery({
    queryKey: [...scope, "orders", orderId],
    queryFn: ({ signal }) => requestApi<LabDetail | ImagingDetail>(`${module}/orders/${orderId}`, { signal }),
    gcTime: 0,
  });
  const order = detail.data?.order;
  return <div className="page-stack">
    <Link className="back-link" to={`/modules/${module}`}>Back to {diagnosticModules[module]} worklist</Link>
    {detail.isPending && <p role="status">Loading order…</p>}
    {detail.isError && <p role="alert" className="form-error">{requestError(detail.error)}</p>}
    {!detail.isError && order && <header className="panel identity-panel diagnostics-patient">
      <div className="panel-header"><div><h1>{order.name}</h1><p className="ehr-help">{order.visitNumber} · {diagnosticPriority[order.priority]}</p></div>
        <button type="button" className="secondary-action" disabled={detail.isFetching} onClick={() => void detail.refetch()}>Refresh</button></div>
      <dl className="diagnostics-facts">
        <div><dt>Patient</dt><dd>{order.patientName}</dd></div><div><dt>MRN</dt><dd>{order.mrn}</dd></div>
        <div><dt>Date of birth</dt><dd>{order.dateOfBirth ?? "Unknown"}</dd></div><div><dt>Order state</dt><dd><DiagnosticStatus status={order.status} /></dd></div>
        <div><dt>Signed by</dt><dd>{order.orderedBy ?? "Unknown"}</dd></div>
      </dl>
    </header>}
    {notice && <p role="status" className="form-success">{notice}</p>}
    {!detail.isError && detail.data && ("specimens" in detail.data
      ? <LabOrder detail={detail.data} scope={scope} user={user} onSaved={setNotice} />
      : <ImagingOrder detail={detail.data} user={user} onSaved={setNotice} />)}
  </div>;
}
