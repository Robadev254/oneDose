import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import { reviewStatuses } from "../lib/diagnostics";
import type { ReleaseReview, ReviewStatus, Specimen } from "../lib/diagnostics";
import { ehrDateTime, ehrFormText, ehrPatientName, ehrVisitApi } from "../lib/ehr";
import type { EhrVisit } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import { CollectSpecimen, DiagnosticAction, DiagnosticStatus } from "./diagnostics-actions";
import type { DiagnosticScope } from "./diagnostics-actions";

type DiagnosticKind = "lab" | "imaging";

interface LabResult extends ReleaseReview {
  orderName: string; specimenLabel: string; analyte: string; value: string; unit: string | null;
  refLow: string | null; refHigh: string | null; flag: string | null; version: number; verifiedAt: string; verifiedBy: string;
}

interface ImagingReport extends ReleaseReview {
  orderName: string; accessionNo: string; modality: string | null; studyReference: string | null; findings: string;
  impression: string | null; version: number; signedAt: string; signedBy: string;
}

interface ResultGroup { lab: LabResult[]; imaging: ImagingReport[] }
interface Results extends ResultGroup { history: ResultGroup }

interface InboxItem {
  id: string; kind: DiagnosticKind; version: number; latest: boolean; critical: boolean; reviewStatus: ReviewStatus; releasedAt: string;
  visitId: string; visitNumber: string; orderName: string; source: string; patientName: string; mrn: string;
}

export function ResultInbox({ user, scope }: { user: SessionUser; scope: DiagnosticScope }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<ReviewStatus | "all">("pending");
  const [critical, setCritical] = useState(false);
  const [page, setPage] = useState(1);
  const filters = new URLSearchParams({ status, critical: String(critical), query, page: String(page) });
  const list = useQuery({
    queryKey: [...scope, "result-inbox", query, status, critical, page],
    queryFn: ({ signal }) => requestApi<{ results: InboxItem[]; total: number }>(`ehr/result-inbox?${filters}`, { signal }),
    gcTime: 0, refetchInterval: 30000,
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const search = ehrFormText(new FormData(event.currentTarget), "query");
    if (search === query && page === 1) void list.refetch();
    setQuery(search); setPage(1);
  }
  return <div className="page-stack">
    <Link className="back-link" to="/modules/ehr">Back to clinical worklist</Link>
    <header className="page-header"><h1>Results inbox</h1></header>
    <section className="panel identity-panel diagnostics-stack">
      <div className="panel-header"><h2>Released diagnostic results</h2>
        <button type="button" className="secondary-action" disabled={list.isFetching} onClick={() => void list.refetch()}>Refresh</button></div>
      <form className="identity-form diagnostics-filters" onSubmit={submit}>
        <label>Find a result<input name="query" type="search" placeholder="Name, MRN, visit number, or test" maxLength={128} /></label>
        <label>Review state<select value={status} onChange={(event) => { setStatus(event.target.value as ReviewStatus | "all"); setPage(1); }}>
          {Object.entries(reviewStatuses).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          <option value="all">All</option>
        </select></label>
        <label className="diagnostics-check"><input type="checkbox" checked={critical} onChange={(event) => { setCritical(event.target.checked); setPage(1); }} /> Critical only</label>
        <button type="submit" className="primary-link">Search</button>
      </form>
      {list.isPending && <p role="status">Loading results…</p>}
      {list.isError && <p role="alert" className="form-error">{requestError(list.error)}</p>}
      {list.data?.results.length === 0 && <p>No released results match these filters.</p>}
      {list.data && list.data.results.length > 0 && <div className="table-scroll" tabIndex={0} role="region" aria-label="Released results">
        <table className="identity-table">
          <thead><tr><th scope="col">Result</th><th scope="col">Patient</th><th scope="col">Review</th><th scope="col">Released</th></tr></thead>
          <tbody>{list.data.results.map((result) => <tr key={result.id}>
            <td><Link className="back-link" to={`/modules/ehr/visits/${result.visitId}?view=results#diagnostic-${result.id}`}>{result.orderName}</Link>
              <small className="identity-table-detail">{result.source} · v{result.version}{!result.latest && " · Superseded"}</small></td>
            <td><strong>{result.patientName}</strong><small className="identity-table-detail">{result.mrn} · {result.visitNumber}</small></td>
            <td><span className={`pill ${result.critical ? "status-disabled" : "neutral"}`}>{result.critical ? "Critical · " : ""}{reviewStatuses[result.reviewStatus]}</span></td>
            <td>{ehrDateTime(result.releasedAt, user.facility.timezone)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {list.data && <Pagination page={page} total={list.data.total} onPageChange={setPage} />}
    </section>
  </div>;
}

function ReviewDetails({ release, kind, visit, canReview, current, onSaved, formatTime }: {
  release: ReleaseReview; kind: DiagnosticKind; visit: EhrVisit; canReview: boolean; current: boolean;
  onSaved: (message: string) => void; formatTime: (time: string) => string;
}) {
  const review = release.review;
  const api = `${ehrVisitApi(visit.id)}/results/${kind}/${release.id}/review`;
  return <>
    {release.amendmentReason && <p>Correction reason · {release.amendmentReason}</p>}
    <p><span className="pill neutral">{reviewStatuses[release.reviewStatus]}</span></p>
    {review && <>
      <p>Acknowledged by {review.acknowledgedBy} · {formatTime(review.acknowledgedAt)}</p>
      {review.plan && <p><strong>Follow-up plan</strong> · {review.plan}</p>}
      {review.closedAt && <p><strong>Outcome</strong> · {review.outcome}<br />Closed by {review.closedBy} · {formatTime(review.closedAt)}</p>}
    </>}
    {canReview && current && release.reviewStatus === "pending" && <DiagnosticAction label="Acknowledge result" api={api} method="PATCH"
      onSaved={onSaved} body={(form) => ({ action: "acknowledge", plan: ehrFormText(form, "plan") })}>
      <label>Follow-up plan (optional)<textarea name="plan" maxLength={1000} /></label>
      <p className="ehr-help">Entering a plan assigns its follow-up to your account.</p>
    </DiagnosticAction>}
    {canReview && release.reviewStatus === "follow_up" && <DiagnosticAction label="Close follow-up" api={api} method="PATCH"
      onSaved={onSaved} body={(form) => ({ action: "close", outcome: ehrFormText(form, "outcome") })}>
      <label>Follow-up outcome<textarea name="outcome" maxLength={1000} required /></label>
    </DiagnosticAction>}
  </>;
}

export function DiagnosticResults({ visit, scope, user }: { visit: EhrVisit; scope: DiagnosticScope; user: SessionUser }) {
  const [notice, setNotice] = useState("");
  const { hash } = useLocation();
  const results = useQuery({
    queryKey: [...scope, "results"],
    queryFn: ({ signal }) => requestApi<Results>(`${ehrVisitApi(visit.id)}/results`, { signal }),
    gcTime: 0,
  });
  const [historyOpen, setHistoryOpen] = useState(false);
  useEffect(() => {
    if (/^#diagnostic-[a-f0-9-]+$/.test(hash) && results.data) {
      const target = document.getElementById(hash.slice(1));
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    }
  }, [hash, results.data?.lab.length, results.data?.imaging.length, historyOpen]);
  useEffect(() => {
    const history = results.data?.history;
    if ([...(history?.lab ?? []), ...(history?.imaging ?? [])].some(({ id }) => hash === `#diagnostic-${id}`)) {
      setHistoryOpen(true);
    }
  }, [hash, results.data?.history]);
  const formatTime = (time: string) => ehrDateTime(time, user.facility.timezone);
  const canReview = user.role === "doctor" && visit.status !== "cancelled";

  function render(group: ResultGroup, current: boolean) {
    const reviewProps = { visit, canReview, current, onSaved: setNotice, formatTime };
    return <>
      {group.lab.length > 0 && <div className="diagnostics-stack">
        {current && <h3>Verified lab results</h3>}
        {group.lab.map((result) => <article id={`diagnostic-${result.id}`} tabIndex={-1} key={result.id} className="diagnostics-card">
          <div className="panel-header"><h4>{result.analyte} · v{result.version}</h4>{result.critical && <span className="pill status-disabled">Critical</span>}</div>
          <p>{result.orderName} · {result.specimenLabel}</p>
          <p><strong>{result.value} {result.unit}</strong>{result.flag && ` · Flag ${result.flag}`}</p>
          {(result.refLow !== null || result.refHigh !== null) && <p>Reference {result.refLow ?? "—"} to {result.refHigh ?? "—"}</p>}
          <p>Verified by {result.verifiedBy} · {formatTime(result.verifiedAt)}</p>
          <ReviewDetails release={result} kind="lab" {...reviewProps} />
        </article>)}
      </div>}
      {group.imaging.length > 0 && <div className="diagnostics-stack">
        {current && <h3>Signed imaging reports</h3>}
        {group.imaging.map((report) => <article id={`diagnostic-${report.id}`} tabIndex={-1} key={report.id} className="diagnostics-card">
          <div className="panel-header"><h4>{report.orderName} · v{report.version}</h4>{report.critical && <span className="pill status-disabled">Critical</span>}</div>
          <p>{report.accessionNo}{report.modality && ` · ${report.modality}`}{report.studyReference && ` · Study reference ${report.studyReference}`}</p>
          <p><strong>Findings</strong><br />{report.findings}</p>
          {report.impression && <p><strong>Impression</strong><br />{report.impression}</p>}
          <p>Signed by {report.signedBy} · {formatTime(report.signedAt)}</p>
          <ReviewDetails release={report} kind="imaging" {...reviewProps} />
        </article>)}
      </div>}
    </>;
  }

  return <section className="panel identity-panel diagnostics-stack" aria-labelledby="ehr-results-heading">
    <div className="panel-header"><h2 id="ehr-results-heading">Diagnostic results</h2>
      <button type="button" className="secondary-action" disabled={results.isFetching} onClick={() => void results.refetch()}>Refresh</button></div>
    {notice && <p role="status" className="form-success">{notice}</p>}
    {results.isPending && <p role="status">Loading results…</p>}
    {results.isError && <p role="alert" className="form-error">{requestError(results.error)}</p>}
    {results.data && !results.isError && <>
      {!results.data.lab.length && !results.data.imaging.length && <p>No verified lab results or signed imaging reports for this visit.</p>}
      {render(results.data, true)}
      {(results.data.history.lab.length > 0 || results.data.history.imaging.length > 0) && <details className="diagnostics-stack" open={historyOpen} onToggle={(event) => setHistoryOpen(event.currentTarget.open)}>
        <summary>Previous released versions</summary>
        {render(results.data.history, false)}
      </details>}
    </>}
  </section>;
}

export function NursingSpecimens({ visit, order, scope, onSaved }: {
  visit: EhrVisit; order: { id: string; name: string }; scope: DiagnosticScope; onSaved: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const api = `${ehrVisitApi(visit.id)}/orders/${order.id}/specimens`;
  const list = useQuery({
    queryKey: [...scope, "custody", order.id], enabled: open,
    queryFn: ({ signal }) => requestApi<{ specimens: Specimen[] }>(api, { signal }),
    gcTime: 0,
  });
  const patient = { mrn: visit.patient.mrn, patientName: ehrPatientName(visit.patient), dateOfBirth: visit.patient.dob };
  return <section className="panel identity-panel diagnostics-stack">
    <div className="panel-header"><h3>{order.name} · Specimens</h3>
      <button type="button" className="secondary-action" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide specimens" : "Open specimens"}</button></div>
    {open && <>
      {list.isPending && <p role="status">Loading specimens…</p>}
      {list.isError && <p role="alert" className="form-error">{requestError(list.error)}</p>}
      {list.data && !list.isError && <>
        <p className="ehr-help">MRN {patient.mrn} · {patient.dateOfBirth ? `Date of birth ${patient.dateOfBirth}` : patient.patientName}</p>
        <CollectSpecimen patient={patient} api={api} onSaved={onSaved} />
        {list.data.specimens.map((specimen) => <article className="diagnostics-card" key={specimen.id}>
          <div className="panel-header"><h4>{specimen.label} · {specimen.type}</h4><DiagnosticStatus status={specimen.status} /></div>
          {specimen.rejectionReason && <p>{specimen.rejectionReason}</p>}
          {specimen.status === "rejected" && !list.data.specimens.some(({ replacesId }) => replacesId === specimen.id) &&
            <CollectSpecimen patient={patient} api={api} onSaved={onSaved} replaces={specimen} />}
        </article>)}
      </>}
    </>}
  </section>;
}
