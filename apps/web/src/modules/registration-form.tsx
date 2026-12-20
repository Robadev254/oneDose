import { useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { ApiError, requestApi, requestError } from "../lib/api";
import {
  displayBirthDate, fullName, patientPath, registrationPath, usePatientAction, usePayers,
} from "../lib/registration";
import type { ConsentDecision, DuplicateMatch, PatientDetail, PatientSummary, RegistrationScope } from "../lib/registration";

const identityFields = new Set([
  "firstName", "lastName", "dob", "identityStatus", "nationalId", "birthCertificate",
  "removeNationalId", "removeBirthCertificate",
]);

function duplicateConflict(error: unknown): DuplicateMatch[] | undefined {
  if (!(error instanceof ApiError) || error.status !== 409 || typeof error.payload !== "object" || !error.payload) return;
  const payload = error.payload as { code?: string; matches?: DuplicateMatch[] };
  if (payload.code === "possible_duplicate" || payload.code === "exact_duplicate") {
    return Array.isArray(payload.matches) ? payload.matches : undefined;
  }
}

export function RegistrationForm({ scope, patient }: {
  scope: RegistrationScope;
  patient?: PatientDetail;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const payers = usePayers(scope);
  const action = usePatientAction();
  const [version] = useState(patient?.version);
  const [identityStatus, setIdentityStatus] = useState<PatientSummary["identityStatus"]>(patient?.identityStatus ?? "verified");
  const [decision, setDecision] = useState<ConsentDecision["status"] | "">("");
  const [removeNationalId, setRemoveNationalId] = useState(false);
  const [removeBirthCertificate, setRemoveBirthCertificate] = useState(false);
  const [matches, setMatches] = useState<DuplicateMatch[] | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const exact = matches?.some(({ strength }) => strength === "exact");
  const requiresReview = matches?.some(({ strength }) => strength === "possible") && !acknowledged;
  const cancelPath = patient ? patientPath(patient.id) : registrationPath;

  function onChange(event: ChangeEvent<HTMLFormElement>) {
    if (event.target instanceof HTMLElement && identityFields.has(event.target.getAttribute("name") ?? "")) {
      setMatches(null);
      setAcknowledged(false);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const read = (name: string) => String(form.get(name) ?? "").trim();
    const firstName = read("firstName");
    const lastName = read("lastName");
    const dob = read("dob") || null;
    const nationalId = read("nationalId");
    const birthCertificate = read("birthCertificate");
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const reviewOnly = submitter?.getAttribute("value") === "review";

    void action.run(async (signal) => {
      let currentMatches = matches;
      if (reviewOnly || currentMatches === null) {
        const result = await requestApi<{ matches: DuplicateMatch[] }>("patients/duplicates", {
          method: "POST",
          body: {
            firstName, lastName,
            ...(dob ? { dob } : {}),
            ...(nationalId ? { nationalId } : {}),
            ...(birthCertificate ? { birthCertificate } : {}),
            ...(patient ? { excludePatientId: patient.id } : {}),
          },
          signal,
        });
        if (signal.aborted) return;
        currentMatches = result.matches.filter(({ patient: candidate }) => candidate.id !== patient?.id);
        setMatches(currentMatches);
        setAcknowledged(false);
        if (reviewOnly || currentMatches.length) return;
      }
      if (currentMatches.some(({ strength }) => strength === "exact") || (currentMatches.length && !acknowledged)) return;

      const kin = { name: read("kinName"), relationship: read("kinRelationship"), phone: read("kinPhone") || null };
      const hasKin = kin.name || kin.relationship || kin.phone;
      if (hasKin && (!kin.name || !kin.relationship)) {
        throw new ApiError(400, "Enter the next of kin's name and relationship.");
      }
      try {
        const saved = await requestApi<PatientDetail>(patient ? `patients/${encodeURIComponent(patient.id)}` : "patients", {
          method: patient ? "PATCH" : "POST",
          body: {
            firstName, lastName, dob,
            sex: read("sex"),
            identityStatus,
            phone: read("phone") || null,
            address: read("address") || null,
            county: read("county") || null,
            ...(removeNationalId ? { nationalId: null } : nationalId ? { nationalId } : {}),
            ...(removeBirthCertificate ? { birthCertificate: null } : birthCertificate ? { birthCertificate } : {}),
            shaMemberNo: read("shaMemberNo") || null,
            payerId: read("payerId") || null,
            nextOfKin: hasKin ? kin : null,
            ...(decision ? { consent: { status: decision, policyVersion: read("policyVersion") } } : {}),
            ...(acknowledged ? { duplicateAcknowledged: true } : {}),
            ...(patient ? { version } : {}),
          },
          signal,
        });
        if (signal.aborted) return;
        if (patient) client.setQueryData([...scope, "patient", saved.id], saved);
        void client.invalidateQueries({ queryKey: [...scope, "search"] });
        navigate(patientPath(saved.id), { replace: true });
      } catch (error) {
        const latestMatches = duplicateConflict(error);
        if (!signal.aborted && latestMatches) {
          setMatches(latestMatches);
          setAcknowledged(false);
        }
        throw error;
      }
    });
  }

  return (
    <div className="page-stack">
      <Link className="back-link" to={cancelPath}>{patient ? "Patient profile" : "Patient directory"}</Link>
      <div className="page-header">
        <div><h1>{patient ? "Edit patient" : "New patient"}</h1>
          {patient && <p className="page-subtitle">{fullName(patient)} · {patient.mrn}</p>}
        </div>
      </div>
      <form className="identity-form registration-editor" aria-busy={action.busy} onChange={onChange} onSubmit={onSubmit}>
        <fieldset className="panel registration-fieldset" disabled={action.busy}>
          <legend>Patient identity</legend>
          <div className="registration-fields">
            <label>Identity status<select name="identityStatus" aria-label="Identity status" value={identityStatus}
              onChange={(event) => setIdentityStatus(event.target.value as PatientSummary["identityStatus"])}>
              <option value="verified">Verified identity</option><option value="temporary">Temporary identity</option>
            </select></label>
            <label>First name<input name="firstName" defaultValue={patient?.firstName} maxLength={100} autoComplete="off" required /></label>
            <label>Last name<input name="lastName" defaultValue={patient?.lastName} maxLength={100} autoComplete="off" required /></label>
            <label>Date of birth<input name="dob" type="date" defaultValue={patient?.dob ?? ""} required={identityStatus === "verified"} /></label>
            <label>Sex<select name="sex" aria-label="Sex" defaultValue={patient?.sex ?? "unknown"}>
              <option value="unknown">Unknown</option><option value="female">Female</option>
              <option value="male">Male</option><option value="other">Other</option>
            </select></label>
            <label>National ID<input name="nationalId" maxLength={80} autoComplete="off" disabled={removeNationalId}
              placeholder={patient?.hasNationalId ? "On file" : undefined} /></label>
            <label>Birth certificate number<input name="birthCertificate" maxLength={80} autoComplete="off"
              disabled={removeBirthCertificate} placeholder={patient?.hasBirthCertificate ? "On file" : undefined} /></label>
          </div>
          {(patient?.hasNationalId || patient?.hasBirthCertificate) && (
            <div className="registration-fields">
              {patient.hasNationalId && <label className="form-checkbox">
                <input name="removeNationalId" type="checkbox" checked={removeNationalId} onChange={(event) => setRemoveNationalId(event.target.checked)} />
                Remove saved national ID
              </label>}
              {patient.hasBirthCertificate && <label className="form-checkbox">
                <input name="removeBirthCertificate" type="checkbox" checked={removeBirthCertificate}
                  onChange={(event) => setRemoveBirthCertificate(event.target.checked)} /> Remove saved birth certificate
              </label>}
            </div>
          )}
          {identityStatus === "temporary" && <p className="registration-help">If the birth date is unknown, leave it blank and verify the identity later.</p>}
          <div className="form-actions">
            <button className="secondary-action" type="submit" value="review">Check duplicates</button>
          </div>
          {matches && (
            <section className="registration-review" aria-labelledby="duplicate-title">
              <h2 id="duplicate-title">Duplicate review</h2>
              {matches.length === 0 ? <p role="status">No matching patient records found.</p> : (
                <>
                  <p>{exact
                    ? "An identifier already belongs to a patient record. Open that profile to review it."
                    : "Compare these records before registering or updating this patient."}</p>
                  <ul className="registration-matches">
                    {matches.map(({ patient: candidate, strength }) => (
                      <li key={candidate.id}>
                        <Link className="text-link" to={patientPath(candidate.id)}>{fullName(candidate)}</Link>
                        <span>{candidate.mrn} · DOB {displayBirthDate(candidate.dob)}</span>
                        <span className={`pill ${strength === "exact" ? "status-disabled" : "status-locked"}`}>
                          {strength === "exact" ? "Exact match" : "Possible match"}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {!exact && <label className="form-checkbox">
                    <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
                    I reviewed the possible matches and confirmed this is a different patient.
                  </label>}
                </>
              )}
            </section>
          )}
        </fieldset>
        <fieldset className="panel registration-fieldset" disabled={action.busy}>
          <legend>Contact and coverage</legend>
          <div className="registration-fields">
            <label>Phone<input name="phone" type="tel" defaultValue={patient?.phone ?? ""} maxLength={32} autoComplete="off" /></label>
            <label>Address<input name="address" defaultValue={patient?.address ?? ""} maxLength={250} autoComplete="off" /></label>
            <label>County<input name="county" defaultValue={patient?.county ?? ""} maxLength={100} autoComplete="off" /></label>
            <label>Payer<select name="payerId" aria-label="Payer" defaultValue={patient?.payerId ?? ""} disabled={!payers.data}>
              <option value="">No payer assigned</option>
              {patient?.payerId && !payers.data?.some(({ id }) => id === patient.payerId) &&
                <option value={patient.payerId}>Payer on file</option>}
              {payers.data?.map((payer) => <option key={payer.id} value={payer.id}>{payer.name}</option>)}
            </select></label>
            <label>SHA member number<input name="shaMemberNo" defaultValue={patient?.shaMemberNo ?? ""} maxLength={80} autoComplete="off" /></label>
          </div>
          {payers.isPending && <p role="status">Loading payers…</p>}
          {payers.isError && <div className="form-actions">
            <p role="alert" className="form-error">{requestError(payers.error)}</p>
            <button className="secondary-action" type="button" onClick={() => void payers.refetch()}>Retry payers</button>
          </div>}
        </fieldset>
        <fieldset className="panel registration-fieldset" disabled={action.busy}>
          <legend>Next of kin</legend>
          <div className="registration-fields">
            <label>Next of kin name<input name="kinName" defaultValue={patient?.nextOfKin?.name} maxLength={150} autoComplete="off" /></label>
            <label>Relationship<input name="kinRelationship" defaultValue={patient?.nextOfKin?.relationship} maxLength={100} autoComplete="off" /></label>
            <label>Next of kin phone<input name="kinPhone" type="tel" defaultValue={patient?.nextOfKin?.phone ?? ""}
              maxLength={32} autoComplete="off" /></label>
          </div>
        </fieldset>
        <fieldset className="panel registration-fieldset" disabled={action.busy}>
          <legend>Data processing consent</legend>
          <div className="registration-fields">
            <label>Consent decision<select name="consent" aria-label="Consent decision" value={decision}
              onChange={(event) => setDecision(event.target.value as ConsentDecision["status"] | "")}>
              <option value="">{patient ? "No new decision" : "Record later"}</option>
              <option value="granted">Granted</option><option value="declined">Declined</option>
              {patient && <option value="withdrawn">Withdrawn</option>}
            </select></label>
            {decision && <label>Policy version<input name="policyVersion" maxLength={64} autoComplete="off" required /></label>}
          </div>
        </fieldset>
        {action.error && <p role="alert" className="form-error">{action.error}</p>}
        <div className="form-actions">
          <button className="primary-link" type="submit" value="save"
            disabled={action.busy || !payers.data || exact || requiresReview}>
            {patient ? "Save changes" : "Save registration"}
          </button>
          <Link className="secondary-action" to={cancelPath}>Cancel</Link>
          {action.busy && <span role="status">Working…</span>}
        </div>
      </form>
    </div>
  );
}
