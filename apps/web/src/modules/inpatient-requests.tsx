import { useState } from "react";
import type { FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import { ehrDateTime, ehrFormText, ehrPatientName, ehrVisitApi, ehrVisitPath } from "../lib/ehr";
import type { EhrVisit } from "../lib/ehr";
import { admissionPath, inpatientPath, requestPath } from "../lib/inpatient";
import type { AdmissionRequest, InpatientPerson, WardScope } from "../lib/inpatient";
import type { SessionUser } from "../lib/identity";
import { PatientIdentityFields, patientConfirmation } from "./diagnostics-actions";
import { BedPicker, InpatientAction, InpatientForm, PatientContext, PlacementStatus, selectedBed, useWardBoard } from "./inpatient-actions";
import { WorkspaceUnavailable } from "./module-workspace";

export function NewAdmissionRequest({ scope }: { scope: WardScope }) {
  const { visitId } = useParams();
  return visitId ? <RequestForm key={visitId} visitId={visitId} scope={scope} /> : <ChooseVisit scope={scope} />;
}

function ChooseVisit({ scope }: { scope: WardScope }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ query, page: String(page), status: "open" });
  const list = useQuery({
    queryKey: [...scope, "request-visits", query, page], gcTime: 0,
    queryFn: ({ signal }) => requestApi<{ visits: EhrVisit[]; total: number }>(`ehr/visits?${params}`, { signal }),
  });
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQuery(ehrFormText(new FormData(event.currentTarget), "query"));
    setPage(1);
  }
  return <div className="page-stack">
    <Link className="back-link" to={`${inpatientPath}/requests`}>Back to admission requests</Link>
    <header className="page-header"><h1>Choose a visit for admission</h1></header>
    <section className="panel identity-panel inpatient-stack">
      <form className="identity-form inpatient-filters" onSubmit={search}>
        <label>Find an open visit<input name="query" type="search" maxLength={128} placeholder="Patient name, MRN or visit number" /></label>
        <button className="primary-link" type="submit">Search</button>
      </form>
      {list.isPending && <p role="status">Loading visits…</p>}
      {list.isError && <p role="alert" className="form-error">{requestError(list.error)}</p>}
      {list.data && <><ul className="inpatient-visit-list">
        {list.data.visits.map((visit) => <li key={visit.id}>
          <Link to={`${inpatientPath}/requests/new/${visit.id}`} className="back-link">{ehrPatientName(visit.patient)}</Link>
          <span>{visit.patient.mrn} · {visit.visitNo}</span>
        </li>)}
      </ul>{list.data.total === 0 && <p>No open visits match this search.</p>}
      <Pagination page={page} total={list.data.total} onPageChange={setPage} /></>}
    </section>
  </div>;
}

function RequestForm({ scope, visitId }: { scope: WardScope; visitId: string }) {
  const navigate = useNavigate();
  const board = useWardBoard(scope);
  const chart = useQuery({
    queryKey: [...scope, "request-visit", visitId], gcTime: 0,
    queryFn: ({ signal }) => requestApi<{ visit: EhrVisit }>(ehrVisitApi(visitId), { signal }),
  });
  const visit = chart.data?.visit;
  const person: InpatientPerson | null = visit ? {
    patientName: ehrPatientName(visit.patient), patientId: visit.patient.id, mrn: visit.patient.mrn,
    dateOfBirth: visit.patient.dob, visitId: visit.id, visitNumber: visit.visitNo,
  } : null;
  return <div className="page-stack">
    <Link className="back-link" to={`${inpatientPath}/requests/new`}>Choose another visit</Link>
    {(chart.isPending || board.isPending) && <p role="status">Loading admission options…</p>}
    {(chart.isError || board.isError) && <p className="form-error" role="alert">{requestError(chart.error ?? board.error)}</p>}
    {person && <PatientContext person={person} />}
    {visit && (visit.status !== "open" || visit.clinicalCompletedAt || visit.type === "ipd") &&
      <p>This visit is unavailable for a new admission request.</p>}
    {visit && visit.status === "open" && !visit.clinicalCompletedAt && visit.type !== "ipd" && board.data && (
      <section className="panel identity-panel inpatient-stack">
        {board.data.wards.length === 0 ? <p>No wards are configured for this facility.</p> :
          <InpatientForm label="Request admission" submit="Sign admission request" api={`adt/visits/${visitId}/requests`}
            body={(form) => ({ wardId: ehrFormText(form, "wardId"), reason: ehrFormText(form, "reason") })}
            onCancel={() => navigate(ehrVisitPath(visitId))} onSaved={({ id }) => navigate(requestPath(id))}>
            <label>Requested ward<select name="wardId" defaultValue="" required>
              <option value="">Select a ward</option>
              {board.data.wards.map((ward) => <option key={ward.id} value={ward.id}>{ward.name}</option>)}
            </select></label>
            <label>Admission reason<textarea name="reason" required rows={4} maxLength={1000} /></label>
          </InpatientForm>}
      </section>
    )}
  </div>;
}

export function RequestRoute({ user, scope }: { user: SessionUser; scope: WardScope }) {
  const { requestId } = useParams();
  return requestId ? <RequestDetail key={requestId} requestId={requestId} user={user} scope={scope} /> : <WorkspaceUnavailable />;
}

function RequestDetail({ requestId, user, scope }: { requestId: string; user: SessionUser; scope: WardScope }) {
  const navigate = useNavigate();
  const [notice, setNotice] = useState("");
  const api = `adt/requests/${requestId}`;
  const result = useQuery({
    queryKey: [...scope, "request", requestId], gcTime: 0,
    queryFn: ({ signal }) => requestApi<AdmissionRequest>(api, { signal }),
  });
  const board = useWardBoard(scope);
  const item = result.data;
  const registrar = user.role === "registrar";
  const coordinator = registrar || user.role === "nurse";
  const matchingWards = board.data?.wards.filter(({ id }) => id === item?.wardId) ?? [];
  const available = matchingWards.some((ward) => ward.beds.some(({ status }) => status === "free"));
  const time = (value: string) => ehrDateTime(value, user.facility.timezone);
  return <div className="page-stack">
    <Link className="back-link" to={`${inpatientPath}/requests`}>Back to admission requests</Link>
    {result.isPending && <p role="status">Loading admission request…</p>}
    {result.isError && <p role="alert" className="form-error">{requestError(result.error)}</p>}
    {!result.isError && item && <>
      <PatientContext person={item}><PlacementStatus status={item.status} /></PatientContext>
      <section className="panel identity-panel inpatient-stack">
        <div className="panel-header"><h2>Admission request</h2><button type="button" className="secondary-action"
          onClick={() => { void result.refetch(); void board.refetch(); }}>Refresh</button></div>
        <dl className="inpatient-grid inpatient-facts">
          <div><dt>Requested ward</dt><dd>{item.wardName}</dd></div>
          <div><dt>Signed by</dt><dd>{item.requestedBy} · {time(item.requestedAt)}</dd></div>
          {item.bedCode && <div><dt>Bed</dt><dd>{item.bedCode}</dd></div>}
          {item.reservedBy && item.reservedAt && <div><dt>Reserved by</dt><dd>{item.reservedBy} · {time(item.reservedAt)}</dd></div>}
        </dl>
        {item.reason && <p className="inpatient-narrative">{item.reason}</p>}
        {item.cancellationReason && <p className="inpatient-narrative">Cancellation reason · {item.cancellationReason}</p>}
        {notice && <p className="form-success" role="status">{notice}</p>}
        {item.admissionId && <Link className="back-link" to={admissionPath(item.admissionId)}>Open inpatient admission</Link>}
        <div className="inpatient-actions">
          {coordinator && item.status === "requested" && <InpatientAction label="Reserve bed" api={`${api}/reserve`}
            body={selectedBed} disabled={!available} onSaved={() => setNotice("Bed reserved. A nurse can now accept arrival.")}>
            <BedPicker wards={matchingWards} />
          </InpatientAction>}
          {coordinator && item.status === "requested" && board.data && !available && <p>No bed is currently available in the requested ward.</p>}
          {coordinator && item.status === "reserved" && <InpatientAction key={item.bedId} label="Release reservation" api={`${api}/state`}
            body={() => ({ action: "release", bedId: item.bedId })} onSaved={() => setNotice("Reservation released.")}>
            <p>{item.bedCode} will return to the available bed list.</p>
          </InpatientAction>}
          {user.role === "doctor" && ["requested","reserved"].includes(item.status) &&
            <InpatientAction key={`cancel-${item.bedId}`} label="Cancel admission request" api={`${api}/state`}
              body={(form) => ({ action: "cancel", bedId: item.bedId, reason: ehrFormText(form, "reason") })}
              onSaved={() => setNotice("Admission request cancelled.")}>
              <label>Cancellation reason<textarea name="reason" required maxLength={1000} /></label>
            </InpatientAction>}
          {user.role === "nurse" && item.status === "reserved" &&
            <InpatientAction key={`admit-${item.bedId}`} label="Accept arrival" api={`${api}/admit`}
              body={(form) => ({ bedId: item.bedId, ...patientConfirmation(form) })}
              onSaved={({ id }) => navigate(admissionPath(id))}>
              <p>Accept patient into {item.wardName} · {item.bedCode}.</p>
              <PatientIdentityFields patient={item} />
            </InpatientAction>}
        </div>
      </section>
    </>}
  </div>;
}
