import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, UserPlus } from "lucide-react";
import { Pagination } from "../components/pagination";
import { ApiError, requestApi, requestError } from "../lib/api";
import type { SessionUser } from "../lib/identity";
import {
  displayBirthDate, fullName, patientPath, registrationKey, registrationPath,
  usePatientAction, usePatientSearch, usePayers,
} from "../lib/registration";
import type { PatientDetail, PatientSummary, RegistrationScope } from "../lib/registration";
import { canManageBookings, schedulingPath } from "../lib/scheduling";
import { RegistrationForm } from "./registration-form";
import { WorkspaceUnavailable } from "./module-workspace";

const patientStatuses = { active: "Active", merged: "Merged alias", deceased: "Deceased" };

export function Registration({ user }: { user: SessionUser }) {
  const scope = [...registrationKey, user.facility.id, user.id];
  const canStartIntake = user.permissions.includes("scheduling") && canManageBookings(user);
  return (
    <Routes>
      <Route index element={<PatientDirectory scope={scope} />} />
      <Route path="new" element={<RegistrationForm scope={scope} />} />
      <Route path=":patientId" element={<PatientRecord scope={scope} timezone={user.facility.timezone} canStartIntake={canStartIntake} />} />
      <Route path=":patientId/edit" element={<PatientRecord scope={scope} timezone={user.facility.timezone} mode="edit" />} />
      <Route path=":patientId/merge" element={<PatientRecord scope={scope} timezone={user.facility.timezone} mode="merge" />} />
      <Route path="*" element={<WorkspaceUnavailable />} />
    </Routes>
  );
}

function PatientDirectory({ scope }: { scope: RegistrationScope }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const result = usePatientSearch(scope, query, page);
  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQuery(String(new FormData(event.currentTarget).get("query") ?? "").trim());
    setPage(1);
  }
  return (
    <div className="page-stack">
      <Link className="back-link" to="/"><ArrowLeft size={16} aria-hidden="true" /> Dashboard</Link>
      <div className="page-header">
        <div>
          <p className="eyebrow">Front office</p>
          <h1>Patient Registration</h1>
          <p className="page-subtitle">Find an existing record or register a new patient.</p>
        </div>
        <Link className="primary-link" to={`${registrationPath}/new`}><UserPlus size={17} aria-hidden="true" /> Register patient</Link>
      </div>
      <section className="panel identity-panel" aria-labelledby="patient-directory-heading">
        <h2 id="patient-directory-heading">Patient directory</h2>
        <form className="identity-form compact-search" onSubmit={search}>
          <label>Search patients<input name="query" type="search" placeholder="Name or MRN" maxLength={120} autoComplete="off" /></label>
          <button className="secondary-action" type="submit">Search</button>
        </form>
        {result.isPending && <p role="status">Loading patient records…</p>}
        {result.isError && <p role="alert" className="form-error">{requestError(result.error)}</p>}
        {result.data?.patients.length === 0 && <p>No matching patient records.</p>}
        {result.data && result.data.patients.length > 0 && <>
          <p className="registration-help">{result.data.total.toLocaleString("en-KE")} patient records</p>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Patients">
            <table className="identity-table">
              <thead><tr><th scope="col">Patient</th><th scope="col">MRN</th><th scope="col">Date of birth</th>
                <th scope="col">Identity</th><th scope="col">Status</th></tr></thead>
              <tbody>{result.data.patients.map((patient) => (
                <tr key={patient.id}>
                  <td><Link className="text-link" to={patientPath(patient.id)}>{fullName(patient)}</Link></td>
                  <td>{patient.mrn}</td>
                  <td>{displayBirthDate(patient.dob)}</td>
                  <td>{patient.identityStatus === "temporary" ? "Temporary" : "Verified"}</td>
                  <td>{patientStatuses[patient.status]}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <Pagination page={page} total={result.data.total} onPageChange={setPage} />
        </>}
      </section>
    </div>
  );
}

function PatientRecord({ scope, timezone, canStartIntake = false, mode = "profile" }: {
  scope: RegistrationScope;
  timezone: string;
  canStartIntake?: boolean;
  mode?: "profile" | "edit" | "merge";
}) {
  const { patientId } = useParams();
  const id = patientId ?? "";
  const query = useQuery({
    queryKey: [...scope, "patient", id],
    queryFn: ({ signal }) => requestApi<PatientDetail>(`patients/${encodeURIComponent(id)}`, { signal }),
    gcTime: 0,
    refetchOnWindowFocus: mode === "profile",
  });
  const patient = query.data;
  if (!patient) {
    return <section className="panel identity-panel">
      <Link className="back-link" to={registrationPath}>Patient directory</Link>
      <h1>Patient record</h1>
      {query.isPending && <p role="status">Loading patient record…</p>}
      {query.isError && <p role="alert" className="form-error">{requestError(query.error)}</p>}
    </section>;
  }
  if (patient.status === "active" && mode === "edit") return <RegistrationForm key={id} scope={scope} patient={patient} />;
  if (patient.status === "active" && mode === "merge") return <MergePatient key={id} scope={scope} source={patient} />;
  return <PatientProfile scope={scope} patient={patient} timezone={timezone} canStartIntake={canStartIntake} />;
}

function Data({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children || "—"}</dd></div>;
}

function PatientProfile({ scope, patient, timezone, canStartIntake }: {
  scope: RegistrationScope;
  patient: PatientDetail;
  timezone: string;
  canStartIntake: boolean;
}) {
  const payers = usePayers(scope);
  const payer = payers.data?.find(({ id }) => id === patient.payerId);
  const date = new Intl.DateTimeFormat("en-KE", { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  return (
    <div className="page-stack">
      <Link className="back-link" to={registrationPath}><ArrowLeft size={16} aria-hidden="true" /> Patient directory</Link>
      <div className="page-header">
        <div>
          <p className="eyebrow">{patient.mrn}</p>
          <h1>{fullName(patient)}</h1>
          <div className="form-actions registration-profile-actions">
            <span className={`pill ${patient.identityStatus === "temporary" ? "status-locked" : "neutral"}`}>
              {patient.identityStatus === "temporary" ? "Temporary identity" : "Verified identity"}
            </span>
            <span className={`pill ${patient.status === "active" ? "status-active" : "status-disabled"}`}>{patientStatuses[patient.status]}</span>
          </div>
        </div>
        {patient.status === "active" && <div className="form-actions">
          {canStartIntake && <>
            <Link className="primary-link" to={`${schedulingPath}/walk-in`} state={{ patientId: patient.id }}>Start walk-in check-in</Link>
            <Link className="secondary-action" to={`${schedulingPath}/book`} state={{ patientId: patient.id }}>Book appointment</Link>
          </>}
          <Link className={canStartIntake ? "secondary-action" : "primary-link"} to={`${patientPath(patient.id)}/edit`}>Edit patient</Link>
          <Link className="secondary-action" to={`${patientPath(patient.id)}/merge`}>Merge duplicate</Link>
        </div>}
      </div>
      {patient.mergedInto && <aside className="panel registration-review">
        <p>This MRN is an alias. <Link className="text-link" to={patientPath(patient.mergedInto)}>Open the primary patient record</Link>.</p>
      </aside>}
      <div className="registration-profile-grid">
        <section className="panel identity-panel" aria-labelledby="profile-identity">
          <h2 id="profile-identity">Identity and contact</h2>
          <dl className="registration-data">
            <Data label="Date of birth">{displayBirthDate(patient.dob)}</Data>
            <Data label="Sex">{patient.sex}</Data>
            <Data label="Phone">{patient.phone}</Data>
            <Data label="Address">{patient.address}</Data>
            <Data label="County">{patient.county}</Data>
            <Data label="National ID">{patient.hasNationalId ? "On file" : null}</Data>
            <Data label="Birth certificate">{patient.hasBirthCertificate ? "On file" : null}</Data>
          </dl>
        </section>
        <div className="page-stack">
          <section className="panel identity-panel" aria-labelledby="profile-coverage">
            <h2 id="profile-coverage">Recorded coverage</h2>
            <dl className="registration-data">
              <Data label="Payer">{payer?.name ?? (patient.payerId ? "Payer on file" : "Unassigned")}</Data>
              <Data label="SHA member number">{patient.shaMemberNo}</Data>
            </dl>
          </section>
          <section className="panel identity-panel" aria-labelledby="profile-kin">
            <h2 id="profile-kin">Next of kin</h2>
            {patient.nextOfKin ? <dl className="registration-data">
              <Data label="Name">{patient.nextOfKin.name}</Data>
              <Data label="Relationship">{patient.nextOfKin.relationship}</Data>
              <Data label="Phone">{patient.nextOfKin.phone}</Data>
            </dl> : <p className="registration-help">No contact recorded.</p>}
          </section>
        </div>
      </div>
      <section className="panel identity-panel" aria-labelledby="profile-consent">
        <h2 id="profile-consent">Data processing consent history</h2>
        {patient.consentHistory.length ? (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Consent history">
            <table className="identity-table">
              <thead><tr><th scope="col">Decision</th><th scope="col">Policy version</th><th scope="col">Recorded</th></tr></thead>
              <tbody>{patient.consentHistory.map((event, index) => (
                <tr key={`${event.recordedAt}-${index}`}>
                  <td>{event.status}</td><td>{event.policyVersion}</td>
                  <td><time dateTime={event.recordedAt}>{date.format(new Date(event.recordedAt))}</time></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="registration-help">No consent decisions recorded.</p>}
      </section>
    </div>
  );
}

function MergePatient({ scope, source }: { scope: RegistrationScope; source: PatientDetail }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [target, setTarget] = useState<PatientSummary | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [version] = useState(source.version);
  const result = usePatientSearch(scope, query, page, Boolean(query));
  const action = usePatientAction();
  const candidates = result.data?.patients.filter((candidate) =>
    candidate.id !== source.id && candidate.status === "active" && candidate.identityStatus === "verified");

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQuery(String(new FormData(event.currentTarget).get("query") ?? "").trim());
    setPage(1);
    setTarget(null);
    setConfirmed(false);
  }

  function merge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target || !confirmed) return;
    const reason = String(new FormData(event.currentTarget).get("reason") ?? "").trim();
    void action.run(async (signal) => {
      if (reason.length < 3) throw new ApiError(400, "Enter a reason for merging these patient records.");
      const merged = await requestApi<PatientDetail>(`patients/${encodeURIComponent(source.id)}/merge`, {
        method: "POST", body: { targetId: target.id, reason, version }, signal,
      });
      if (signal.aborted) return;
      client.setQueryData([...scope, "patient", merged.id], merged);
      void client.invalidateQueries({ queryKey: [...scope, "search"] });
      navigate(patientPath(merged.id), { replace: true });
    });
  }

  return (
    <div className="page-stack">
      <Link className="back-link" to={patientPath(source.id)}>Patient profile</Link>
      <div className="page-header">
        <div><h1>Merge duplicate patient</h1>
          <p className="page-subtitle">Merge an unused duplicate into the verified record for the same patient.</p>
        </div>
      </div>
      <section className="panel identity-panel" aria-labelledby="merge-target-heading">
        <h2 id="merge-target-heading">Find the primary patient record</h2>
        <form className="identity-form compact-search" onSubmit={search}>
          <label>Search target patient<input name="query" type="search" placeholder="Name or MRN" required
            maxLength={120} autoComplete="off" disabled={action.busy} /></label>
          <button className="secondary-action" type="submit" disabled={action.busy}>Search</button>
        </form>
        {query && result.isPending && <p role="status">Searching patient records…</p>}
        {query && result.isError && <p role="alert" className="form-error">{requestError(result.error)}</p>}
        {query && candidates?.length === 0 && <p>No eligible patient records on this page.</p>}
        {query && candidates && candidates.length > 0 && <fieldset className="registration-choices" disabled={action.busy}>
          <legend>Select a primary record</legend>
          {candidates.map((candidate) => (
            <label key={candidate.id} className="registration-choice">
              <input type="radio" name="targetRecord" checked={candidate.id === target?.id} onChange={() => {
                setTarget(candidate);
                setConfirmed(false);
              }} />
              <span><strong>{fullName(candidate)}</strong><br />{candidate.mrn} · DOB {displayBirthDate(candidate.dob)}</span>
            </label>
          ))}
        </fieldset>}
        {query && result.data && <Pagination page={page} total={result.data.total} onPageChange={setPage} />}
      </section>
      <section className="panel identity-panel" aria-labelledby="merge-review-heading">
        <h2 id="merge-review-heading">Review merge</h2>
        <div className="registration-profile-grid">
          <article className="registration-review">
            <h3>Duplicate record</h3>
            <p>{fullName(source)} · {source.mrn}</p>
            <p>DOB {displayBirthDate(source.dob)}</p>
          </article>
          <article className="registration-review">
            <h3>Primary record</h3>
            {target ? <><p>{fullName(target)} · {target.mrn}</p><p>DOB {displayBirthDate(target.dob)}</p></>
              : <p>Select a verified record above.</p>}
          </article>
        </div>
        <p className="registration-help">The duplicate MRN becomes an alias for the primary record.</p>
        <form className="identity-form" onSubmit={merge} aria-busy={action.busy}>
          <label>Reason for merge<textarea name="reason" rows={3} required minLength={3} maxLength={250} disabled={!target || action.busy} /></label>
          <label className="form-checkbox"><input type="checkbox" checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)} disabled={!target || action.busy} required />
            Confirm both patient identities</label>
          {action.error && <p role="alert" className="form-error">{action.error}</p>}
          <div className="form-actions">
            <button className="primary-link" type="submit" disabled={!target || !confirmed || action.busy}>
              {action.busy ? "Merging…" : "Merge records"}
            </button>
            <Link className="secondary-action" to={patientPath(source.id)}>Cancel</Link>
          </div>
        </form>
      </section>
    </div>
  );
}
