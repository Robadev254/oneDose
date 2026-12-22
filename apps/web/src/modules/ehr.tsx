import { useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Info, ShieldAlert } from "lucide-react";
import { Link, Route, Routes, useParams, useSearchParams } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import type { SessionUser } from "../lib/identity";
import { displayBirthDate } from "../lib/registration";
import {
  ehrDateTime, ehrFormText, ehrKey, ehrPath, ehrPatientName, ehrVisitApi, ehrVisitPath, ehrVisitStatus,
  ehrVisitType, isEhrVisitWritable, vitalFields,
} from "../lib/ehr";
import type { EhrChart, EhrScope, EhrVisit } from "../lib/ehr";
import { EhrAllergies, EhrVitals } from "./ehr-observations";
import { admissionPath, inpatientPath, requestPath } from "../lib/inpatient";
import { EhrNotes } from "./ehr-notes";
import { ResultInbox } from "./ehr-diagnostics";
import { EhrOrders } from "./ehr-orders";
import { EhrConfirmation } from "./ehr-confirmation";
import { WorkspaceUnavailable } from "./module-workspace";
import "./ehr.css";

const chartViews = {
  overview: "Overview",
  notes: "Clinical notes",
  vitals: "Vitals",
  allergies: "Allergies",
  history: "Visit history",
  orders: "Orders & prescriptions",
  results: "Results",
} as const;

type WorklistStatus = "open" | "completed" | "all";
type ChartView = keyof typeof chartViews;

export function Ehr({ user }: { user: SessionUser }) {
  const scope = [...ehrKey, user.facility.id, user.id];
  return (
    <Routes>
      <Route index element={<Worklist scope={scope} user={user} />} />
      {user.role === "doctor" && <Route path="result-inbox" element={<ResultInbox user={user} scope={scope} />} />}
      <Route path="visits/:visitId" element={<VisitRoute scope={scope} user={user} />} />
      <Route path="*" element={<WorkspaceUnavailable />} />
    </Routes>
  );
}

function Worklist({ scope, user }: { scope: EhrScope; user: SessionUser }) {
  const [status, setStatus] = useState<WorklistStatus>("open");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ status, page: String(page) });
  if (search) params.set("query", search);

  const result = useQuery({
    queryKey: [...scope, "worklist", status, search, page],
    queryFn: ({ signal }) => requestApi<{ visits: EhrVisit[]; total: number }>(`ehr/visits?${params}`, { signal }),
    gcTime: 0,
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = ehrFormText(new FormData(event.currentTarget), "query");
    if (query === search && page === 1) void result.refetch();
    setSearch(query);
    setPage(1);
  }

  return (
    <div className="page-stack">
      <Link className="back-link" to="/"><ArrowLeft size={16} aria-hidden="true" /> Dashboard</Link>
      <header className="page-header"><h1>Clinical worklist</h1>
        {user.role === "doctor" && <Link className="primary-link" to="result-inbox">Results inbox</Link>}</header>
      <section className="panel identity-panel" aria-labelledby="ehr-worklist">
        <div className="panel-header">
          <h2 id="ehr-worklist">Patient visits</h2>
          <button className="secondary-action" type="button" onClick={() => void result.refetch()} disabled={result.isFetching}>Refresh</button>
        </div>
        <form className="identity-form ehr-filters" onSubmit={submit}>
          <label>Search visits
            <input name="query" type="search" maxLength={128} placeholder="Patient name, MRN, or visit number" autoComplete="off" />
          </label>
          <label>Visit status
            <select value={status} onChange={(event) => {
              setStatus(event.currentTarget.value as WorklistStatus);
              setPage(1);
            }}>
              <option value="open">Open</option>
              <option value="completed">Clinically complete</option>
              <option value="all">All visits</option>
            </select>
          </label>
          <button className="primary-link" type="submit">Search</button>
        </form>
        {result.isPending && <p role="status">Loading visits…</p>}
        {result.isError && <p className="form-error" role="alert">{requestError(result.error)}</p>}
        {!result.isError && result.data && (
          <>
            {result.data.visits.length > 0
              ? <VisitsTable visits={result.data.visits} timezone={user.facility.timezone} />
              : <p className="ehr-help">{search ? "No visits match your search." : "No visits match this status. Check a patient in through Appointments & Queues to open a new visit."}</p>}
            <Pagination page={page} total={result.data.total} onPageChange={setPage} />
          </>
        )}
      </section>
    </div>
  );
}

function VisitStatus({ visit }: { visit: EhrVisit }) {
  const style = visit.status === "cancelled" ? "status-disabled" : visit.clinicalCompletedAt ? "status-active" : "neutral";
  return <span className={`pill ${style}`}>{ehrVisitStatus(visit)}</span>;
}

function VisitsTable({ visits, timezone, history = false }: { visits: EhrVisit[]; timezone: string; history?: boolean }) {
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={history ? "Patient visit history" : "Patient visits"}>
      <table className="identity-table">
        <thead><tr>
          {!history && <th scope="col">Patient</th>}
          <th scope="col">Visit</th><th scope="col">Department</th><th scope="col">Opened</th>
          <th scope="col">Status</th><th scope="col">Chart</th>
        </tr></thead>
        <tbody>{visits.map((visit) => (
          <tr key={visit.id}>
            {!history && <td>
              <strong>{ehrPatientName(visit.patient)}</strong>
              <span className="identity-table-detail">MRN {visit.patient.mrn} · DOB {displayBirthDate(visit.patient.dob)}</span>
              {visit.patient.identityStatus === "temporary" && <span className="pill status-locked">Temporary identity</span>}
            </td>}
            <td>{visit.visitNo}<span className="identity-table-detail">{ehrVisitType[visit.type]}</span></td>
            <td>{visit.departmentName ?? "—"}</td>
            <td><time dateTime={visit.openedAt}>{ehrDateTime(visit.openedAt, timezone)}</time></td>
            <td><VisitStatus visit={visit} /></td>
            <td><Link className="text-link" to={ehrVisitPath(visit.id)} aria-label={`Open chart for ${ehrPatientName(visit.patient)}, ${visit.visitNo}`}>Open chart</Link></td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function VisitRoute({ scope, user }: { scope: EhrScope; user: SessionUser }) {
  const { visitId } = useParams();
  return visitId ? <VisitChart key={visitId} visitId={visitId} scope={scope} user={user} /> : <WorkspaceUnavailable />;
}

function VisitChart({ visitId, scope, user }: { visitId: string; scope: EhrScope; user: SessionUser }) {
  const [params] = useSearchParams();
  const requestedView = params.get("view");
  const view: ChartView = requestedView && Object.hasOwn(chartViews, requestedView) ? requestedView as ChartView : "overview";
  const [notePage, setNotePage] = useState(1);
  const [vitalPage, setVitalPage] = useState(1);
  const [historyPage, setHistoryPage] = useState(1);
  const [notice, setNotice] = useState("");
  const [completing, setCompleting] = useState(false);
  const client = useQueryClient();
  const chartPages = {
    notePage: view === "notes" ? notePage : 1,
    vitalPage: view === "vitals" ? vitalPage : 1,
    historyPage: view === "history" ? historyPage : 1,
  };
  const pageParams = new URLSearchParams({
    notePage: String(chartPages.notePage), vitalPage: String(chartPages.vitalPage), historyPage: String(chartPages.historyPage),
  });
  const chart = useQuery({
    queryKey: [...scope, "chart", visitId, chartPages.notePage, chartPages.vitalPage, chartPages.historyPage],
    queryFn: ({ signal }) => requestApi<EhrChart>(`${ehrVisitApi(visitId)}?${pageParams}`, { signal }),
    gcTime: 0,
  });
  const visit = chart.data?.visit;
  const timezone = user.facility.timezone;

  async function onRecorded(message: string, page?: "notes" | "vitals") {
    if (page === "notes") setNotePage(1);
    if (page === "vitals") setVitalPage(1);
    setNotice(message);
    await client.invalidateQueries({ queryKey: scope });
  }

  const complete = useMutation({
    gcTime: 0,
    mutationFn: () => requestApi<EhrVisit>(`${ehrVisitApi(visitId)}/complete`, { method: "POST" }),
    onSuccess: async () => {
      setCompleting(false);
      await onRecorded("Clinical visit completed.");
    },
  });

  if (!chart.data || chart.isError || !visit) {
    return (
      <section className="panel identity-panel">
        <Link className="back-link" to={ehrPath}><ArrowLeft size={16} aria-hidden="true" /> Clinical worklist</Link>
        <h1>Patient chart</h1>
        {chart.isPending && <p role="status">Loading patient chart…</p>}
        {chart.isError && <>
          <p className="form-error" role="alert">{requestError(chart.error)}</p>
          <div><button className="secondary-action" type="button" onClick={() => void chart.refetch()}>Retry</button></div>
        </>}
      </section>
    );
  }

  const { allergies, notes, history, vitals } = chart.data;
  const activeAllergies = allergies.filter((allergy) => allergy.status === "active");
  const SafetyIcon = activeAllergies.length ? ShieldAlert : Info;
  return (
    <div className="page-stack">
      <Link className="back-link" to={ehrPath}><ArrowLeft size={16} aria-hidden="true" /> Clinical worklist</Link>
      <header className="panel ehr-context">
        <div className="page-header">
          <div><h1>{ehrPatientName(visit.patient)}</h1><p className="page-subtitle">{ehrVisitType[visit.type]} visit · {visit.visitNo}</p></div>
          <div className="form-actions">
            {visit.patient.identityStatus === "temporary" && <span className="pill status-locked">Temporary identity</span>}
            <VisitStatus visit={visit} />
            {user.permissions.includes("adt") && visit.admissionId &&
              <Link className="secondary-action" to={admissionPath(visit.admissionId)}>Open inpatient admission</Link>}
            {user.permissions.includes("adt") && visit.admissionRequestId &&
              <Link className="secondary-action" to={requestPath(visit.admissionRequestId)}>Open admission request</Link>}
            {user.role === "doctor" && user.permissions.includes("adt") && visit.type !== "ipd"
              && !visit.admissionRequestId && isEhrVisitWritable(visit) &&
              <Link className="secondary-action" to={`${inpatientPath}/requests/new/${visit.id}`}>Request admission</Link>}
          </div>
        </div>
        <dl className="ehr-identifiers">
          <div><dt>Medical record number</dt><dd>{visit.patient.mrn}</dd></div>
          <div><dt>Date of birth</dt><dd>{displayBirthDate(visit.patient.dob)}</dd></div>
          <div><dt>Department</dt><dd>{visit.departmentName ?? "—"}</dd></div>
          <div><dt>Opened</dt><dd><time dateTime={visit.openedAt}>{ehrDateTime(visit.openedAt, timezone)}</time></dd></div>
          {visit.clinicalCompletedAt && <div><dt>Clinical completion</dt>
            <dd><time dateTime={visit.clinicalCompletedAt}>{ehrDateTime(visit.clinicalCompletedAt, timezone)}</time></dd>
          </div>}
        </dl>
        <div className={`ehr-allergy-banner ${activeAllergies.length ? "has-allergies" : ""}`}>
          <SafetyIcon size={19} aria-hidden="true" />
          <div>
            <strong>{activeAllergies.length ? "Active allergies on file" : "No active allergies documented"}</strong>
            {activeAllergies.length > 0 && <p>{activeAllergies.map(({ substance, severity }) => `${substance} (${severity})`).join(" · ")}</p>}
          </div>
          <Link className="text-link" to="?view=allergies">Review allergies</Link>
        </div>
      </header>
      <nav className="view-nav" aria-label="Patient chart">
        {(Object.keys(chartViews) as ChartView[]).map((tab) => (
          <Link key={tab} to={tab === "overview" ? "?" : `?view=${tab}`} aria-current={view === tab ? "page" : undefined}>
            {chartViews[tab]}
          </Link>
        ))}
      </nav>
      {notice && <p role="status" className="form-success">{notice}</p>}
      {view === "overview" && <VisitOverview chart={chart.data} timezone={timezone} />}
      {view === "notes" && <>
        <EhrNotes visit={visit} notes={notes} total={chart.data.noteTotal} page={notePage} onPage={setNotePage} user={user}
          onRecorded={(message) => onRecorded(message, "notes")} />
        {user.role === "doctor" && visit.type !== "ipd" && !visit.admissionRequestId && isEhrVisitWritable(visit) && (
          <section className="panel identity-panel" aria-labelledby="ehr-visit-complete">
            <div className="panel-header">
              <div><h2 id="ehr-visit-complete">Clinical completion</h2><p>Complete the encounter after signing a clinical note.</p></div>
              <button className="secondary-action" type="button" onClick={() => { complete.reset(); setCompleting(true); }}>
                Complete clinical visit
              </button>
            </div>
          </section>
        )}
      </>}
      {view === "vitals" && <EhrVitals visit={visit} vitals={vitals} total={chart.data.vitalTotal} page={vitalPage} onPage={setVitalPage}
        timezone={timezone} onRecorded={(message) => onRecorded(message, "vitals")} />}
      {view === "allergies" && <EhrAllergies visit={visit} allergies={allergies} timezone={timezone} onRecorded={onRecorded} />}
      {view === "history" && (
        <section className="panel identity-panel" aria-labelledby="ehr-visit-history">
          <h2 id="ehr-visit-history">Visit history</h2>
          {history.length ? <VisitsTable visits={history} timezone={timezone} history /> : <p className="ehr-help">There are no other visits to display.</p>}
          <Pagination page={historyPage} total={chart.data.historyTotal} onPageChange={setHistoryPage} />
        </section>
      )}
      {(view === "orders" || view === "results") && <EhrOrders user={user} visit={visit} allergies={allergies} view={view} />}
      {completing && <EhrConfirmation visit={visit} title="Complete this clinical visit?" action="Complete visit"
        pending={complete.isPending} error={complete.isError ? requestError(complete.error) : undefined}
        onClose={() => setCompleting(false)} onConfirm={() => complete.mutate()}>
        <p>This records clinical completion. Existing drafts can still be signed, and signed notes can receive addenda.</p>
      </EhrConfirmation>}
    </div>
  );
}

function VisitOverview({ chart, timezone }: { chart: EhrChart; timezone: string }) {
  const latestVitals = chart.vitals[0];
  const recentNotes = chart.notes.slice(0, 3);
  const recentVisits = chart.history.slice(0, 3);
  return (
    <div className="ehr-panel-grid">
      <section className="panel identity-panel" aria-labelledby="overview-vitals">
        <div className="panel-header">
          <div>
            <h2 id="overview-vitals">Latest vitals for this visit</h2>
            {latestVitals && <p>
              <time dateTime={latestVitals.takenAt}>{ehrDateTime(latestVitals.takenAt, timezone)}</time>
              {latestVitals.recordedBy && ` · ${latestVitals.recordedBy}`}
            </p>}
          </div>
          <Link to="?view=vitals" className="text-link">Open vitals</Link>
        </div>
        {latestVitals ? <dl className="ehr-overview-measurements">
          {vitalFields.filter(({ key }) => latestVitals[key] !== null).map(({ key, label, unit }) => (
            <div key={key}><dt>{label}</dt><dd>{latestVitals[key]} {unit}</dd></div>
          ))}
        </dl> : <p className="ehr-help">No measurements recorded for this visit.</p>}
      </section>
      <section className="panel identity-panel" aria-labelledby="overview-notes">
        <div className="panel-header">
          <h2 id="overview-notes">Recent clinical notes</h2>
          <Link to="?view=notes" className="text-link">Open notes</Link>
        </div>
        {recentNotes.length ? <ul className="ehr-overview-list">
          {recentNotes.map((note) => <li key={note.id}>
            <div>
              <strong>{note.kind === "nursing" ? "Nursing note" : "SOAP note"}{note.addendum && " · Addendum"}</strong>
              <p className="ehr-help">
                <time dateTime={note.createdAt}>{ehrDateTime(note.createdAt, timezone)}</time>
                {note.authorName && ` · ${note.authorName}`}
              </p>
            </div>
            <span className={`pill ${note.signedAt && note.latestVersion ? "status-active" : "neutral"}`}>
              {note.signedAt ? (note.latestVersion ? "Signed" : "Superseded") : "Draft"}
            </span>
          </li>)}
        </ul> : <p className="ehr-help">No clinical notes to display for this visit.</p>}
      </section>
      <section className="panel identity-panel" aria-labelledby="overview-visits">
        <div className="panel-header">
          <h2 id="overview-visits">Other recent visits</h2>
          <Link to="?view=history" className="text-link">View full history</Link>
        </div>
        {recentVisits.length ? <ul className="ehr-overview-list">
          {recentVisits.map((visit) => <li key={visit.id}>
            <div>
              <Link to={ehrVisitPath(visit.id)} className="text-link">{visit.visitNo}</Link>
              <p className="ehr-help">
                <time dateTime={visit.openedAt}>{ehrDateTime(visit.openedAt, timezone)}</time> · {ehrVisitType[visit.type]}
                {visit.departmentName && visit.departmentName !== ehrVisitType[visit.type] && ` · ${visit.departmentName}`}
              </p>
            </div>
            <VisitStatus visit={visit} />
          </li>)}
        </ul> : <p className="ehr-help">There are no other visits to display.</p>}
      </section>
    </div>
  );
}
