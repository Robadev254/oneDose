import { useState } from "react";
import type { FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, NavLink, Route, Routes, useSearchParams } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import { ehrDateTime, ehrFormText } from "../lib/ehr";
import { admissionPath, inpatientKey, inpatientPath, requestPath, tasksPath } from "../lib/inpatient";
import type { Admission, AdmissionRequest, WardScope } from "../lib/inpatient";
import type { SessionUser } from "../lib/identity";
import { InpatientAction, PlacementStatus, useWardBoard } from "./inpatient-actions";
import { NewAdmissionRequest, RequestRoute } from "./inpatient-requests";
import { StayRoute } from "./inpatient-stay";
import { WorkspaceUnavailable } from "./module-workspace";
import "./inpatient.css";

export function InpatientWorkspace({ user }: { user: SessionUser }) {
  const scope = [...inpatientKey, user.facility.id, user.id];
  return <div className="page-stack">
    <nav className="view-nav" aria-label="Inpatient workspaces">
      <NavLink end to={inpatientPath}>Ward board</NavLink>
      <NavLink to={`${inpatientPath}/requests`}>Admission requests</NavLink>
      <NavLink to={`${inpatientPath}/admissions`}>Admissions</NavLink>
      {user.role === "nurse" && <NavLink to={`${inpatientPath}/handoffs`}>Handoffs</NavLink>}
      {["nurse","doctor"].includes(user.role) && user.permissions.includes("tasks") && <Link to={tasksPath}>My care tasks</Link>}
    </nav>
    <Routes>
      <Route index element={<WardBoard scope={scope} user={user} />} />
      <Route path="requests" element={<PlacementList key="requests" scope={scope} user={user} kind="requests" />} />
      <Route path="requests/:requestId" element={<RequestRoute scope={scope} user={user} />} />
      {user.role === "doctor" && <Route path="requests/new/:visitId?" element={<NewAdmissionRequest scope={scope} />} />}
      <Route path="admissions" element={<PlacementList key="admissions" scope={scope} user={user} kind="admissions" />} />
      <Route path="admissions/:admissionId" element={<StayRoute scope={scope} user={user} />} />
      {user.role === "nurse" && <Route path="handoffs" element={<HandoffInbox scope={scope} user={user} />} />}
      <Route path="*" element={<WorkspaceUnavailable />} />
    </Routes>
  </div>;
}

function WardBoard({ scope, user }: { scope: WardScope; user: SessionUser }) {
  const board = useWardBoard(scope);
  const [wardId, setWardId] = useState("");
  const [notice, setNotice] = useState("");
  const wards = board.data?.wards ?? [];
  return <div className="page-stack">
    <header className="page-header"><h1>Ward board</h1>
      <button type="button" className="secondary-action" disabled={board.isFetching} onClick={() => void board.refetch()}>Refresh</button></header>
    {board.isPending && <p role="status">Loading ward board…</p>}
    {board.isError && <p role="alert" className="form-error">{requestError(board.error)}</p>}
    {!board.isError && board.data && <>
      {wards.length === 0 && <p>No wards are configured for this facility.</p>}
      {wards.length > 1 && <label className="inpatient-filter">Ward<select value={wardId} onChange={(event) => setWardId(event.target.value)}>
        <option value="">All wards</option>
        {wards.map((ward) => <option key={ward.id} value={ward.id}>{ward.name}</option>)}
      </select></label>}
      {notice && <p role="status" className="form-success">{notice}</p>}
      {wards.filter((ward) => !wardId || ward.id === wardId).map((ward) => <section key={ward.id} className="panel identity-panel inpatient-stack">
        <h2>{ward.name}</h2>
        {ward.beds.length === 0 && <p>No beds configured for this ward.</p>}
        <div className="inpatient-beds">
          {ward.beds.map((bed) => <article key={bed.id} className="inpatient-record">
            <div className="panel-header"><h3>{bed.code}</h3><PlacementStatus status={bed.status} /></div>
            {bed.patientName && <p>{bed.patientName} · {bed.mrn}</p>}
            {bed.admissionId && <Link className="back-link" to={admissionPath(bed.admissionId)}>
              {bed.status === "reserved" ? "View pending transfer" : "View admission"}
            </Link>}
            {bed.requestId && <Link className="back-link" to={requestPath(bed.requestId)}>View reservation</Link>}
            {bed.status === "cleaning" && user.role === "nurse" && <InpatientAction label="Mark bed ready" api={`adt/beds/${bed.id}/clean`}
              body={() => ({ revision: bed.revision })} onSaved={() => setNotice(`${ward.name} · ${bed.code} is available.`)}>
              <p>Confirm that {bed.code} has been cleaned and is ready for the next patient.</p>
            </InpatientAction>}
          </article>)}
        </div>
      </section>)}
    </>}
  </div>;
}

function PlacementList({ scope, user, kind }: { scope: WardScope; user: SessionUser; kind: "requests" | "admissions" }) {
  const [url] = useSearchParams();
  const [query, setQuery] = useState(url.get("query") ?? "");
  const [status, setStatus] = useState("active");
  const [page, setPage] = useState(1);
  const requests = kind === "requests";
  const title = requests ? "Admission requests" : "Admissions";
  const params = new URLSearchParams({ query, status, page: String(page) });
  const result = useQuery({
    queryKey: [...scope, kind, query, status, page], gcTime: 0,
    queryFn: ({ signal }) => requestApi<{ items: (AdmissionRequest | Admission)[]; total: number }>(`adt/${kind}?${params}`, { signal }),
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = ehrFormText(new FormData(event.currentTarget), "query");
    if (query === next && page === 1) void result.refetch();
    setQuery(next); setPage(1);
  }
  return <div className="page-stack">
    <header className="page-header"><h1>{title}</h1>
      {requests && user.role === "doctor" && <Link className="primary-link" to={`${inpatientPath}/requests/new`}>Request admission</Link>}</header>
    <section className="panel identity-panel inpatient-stack">
      <div className="panel-header"><h2>{requests ? "Signed requests" : "Ward stays"}</h2>
        <button className="secondary-action" type="button" disabled={result.isFetching} onClick={() => void result.refetch()}>Refresh</button></div>
      <form className="identity-form inpatient-filters" onSubmit={submit}>
        <label>Find patient or ward<input name="query" type="search" defaultValue={query} maxLength={128} placeholder="Name, MRN, visit or ward" /></label>
        <label>Status<select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="active">Active</option><option value="ended">{requests ? "Admitted or cancelled" : "Departed"}</option><option value="all">All</option>
        </select></label><button className="primary-link" type="submit">Search</button>
      </form>
      {result.isPending && <p role="status">Loading {title.toLowerCase()}…</p>}
      {result.isError && <p role="alert" className="form-error">{requestError(result.error)}</p>}
      {result.data && !result.isError && <>
        {result.data.items.length ? <div className="table-scroll" tabIndex={0} role="region" aria-label={title}>
          <table className="identity-table"><thead><tr><th scope="col">Patient</th><th scope="col">Ward and bed</th><th scope="col">Status</th>
            <th scope="col">{requests ? "Requested" : "Admitted"}</th></tr></thead><tbody>
            {result.data.items.map((row) => <tr key={row.id}>
              <td><Link className="back-link" to={requests ? requestPath(row.id) : admissionPath(row.id)}>{row.patientName}</Link>
                <small className="identity-table-detail">{row.mrn} · {row.visitNumber}</small></td>
              <td>{row.wardName}{row.bedCode && ` · ${row.bedCode}`}</td>
              <td><PlacementStatus status={"status" in row ? row.status : row.dischargedAt ? "departed" : "admitted"} /></td>
              <td>{ehrDateTime("requestedAt" in row ? row.requestedAt : row.admittedAt,user.facility.timezone)}</td>
            </tr>)}
          </tbody></table>
        </div> : <p>No {title.toLowerCase()} match these filters.</p>}
        <Pagination page={page} total={result.data.total} onPageChange={setPage} />
      </>}
    </section>
  </div>;
}

function HandoffInbox({ scope, user }: { scope: WardScope; user: SessionUser }) {
  const [page, setPage] = useState(1);
  const result = useQuery({
    queryKey: [...scope, "handoffs", page], gcTime: 0,
    queryFn: ({ signal }) => requestApi<{ items: {
      id: string; kind: string; direction: string; patientName: string; mrn: string; sender: string; receiver: string;
      offeredAt: string; admissionId: string;
    }[]; total: number }>(`adt/handoffs?page=${page}`, { signal }),
  });
  return <div className="page-stack">
    <header className="page-header"><h1>Handoffs</h1>
      <button className="secondary-action" type="button" disabled={result.isFetching} onClick={() => void result.refetch()}>Refresh</button></header>
    <section className="panel identity-panel inpatient-stack">
      <h2>Pending transfers and shift handoffs</h2>
      {result.isPending && <p role="status">Loading handoffs…</p>}
      {result.isError && <p role="alert" className="form-error">{requestError(result.error)}</p>}
      {result.data && !result.isError && <>
        {result.data.items.length ? <div className="table-scroll" tabIndex={0} role="region" aria-label="My handoffs">
          <table className="identity-table"><thead><tr><th scope="col">Patient</th><th scope="col">Direction</th>
            <th scope="col">Type</th><th scope="col">Nurses</th><th scope="col">Sent</th></tr></thead><tbody>
            {result.data.items.map((offer) => <tr key={offer.id}>
              <td><Link className="back-link" to={admissionPath(offer.admissionId)}>{offer.patientName}</Link><small className="identity-table-detail">{offer.mrn}</small></td>
              <td>{offer.direction}</td><td>{offer.kind}</td><td>{offer.sender} → {offer.receiver}</td>
              <td>{ehrDateTime(offer.offeredAt,user.facility.timezone)}</td>
            </tr>)}
          </tbody></table>
        </div> : <p>No pending transfers or shift handoffs for your account.</p>}
        <Pagination page={page} total={result.data.total} onPageChange={setPage} />
      </>}
    </section>
  </div>;
}
