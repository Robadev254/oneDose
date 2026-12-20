import { useState } from "react";
import type { FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import { ehrDateTime, ehrFormText, ehrVisitApi, isEhrVisitWritable, vitalFields } from "../lib/ehr";
import type { EhrAllergy, EhrVisit, EhrVital } from "../lib/ehr";

interface ObservationSection {
  visit: EhrVisit;
  timezone: string;
  onRecorded: (message: string) => Promise<void>;
}

export function EhrVitals({ visit, timezone, vitals, page, total, onPage, onRecorded }: ObservationSection & {
  vitals: EhrVital[];
  page: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [validation, setValidation] = useState("");
  const save = useMutation({
    gcTime: 0,
    mutationFn: (measurements: Record<string, number>) => requestApi<EhrVital>(`${ehrVisitApi(visit.id)}/vitals`, {
      method: "POST", body: measurements,
    }),
    onSuccess: async () => {
      setEditing(false);
      await onRecorded("Vitals recorded.");
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    const values = new FormData(event.currentTarget);
    const measurements: Record<string, number> = {};
    for (const { key } of vitalFields) {
      const value = ehrFormText(values, key);
      if (value) measurements[key] = Number(value);
    }
    if (!Object.keys(measurements).length) {
      setValidation("Enter at least one measurement.");
      return;
    }
    setValidation("");
    save.mutate(measurements);
  }

  return (
    <section className="panel identity-panel" aria-labelledby="ehr-vitals">
      <div className="panel-header">
        <h2 id="ehr-vitals">Vitals</h2>
        {isEhrVisitWritable(visit) && !editing && <button className="primary-link" type="button" onClick={() => {
          save.reset();
          setValidation("");
          setEditing(true);
        }}><Plus size={16} aria-hidden="true" /> Record vitals</button>}
      </div>
      {editing && isEhrVisitWritable(visit) && (
        <form className="identity-form ehr-vital-form" onSubmit={submit}>
          <fieldset className="ehr-input-grid" disabled={save.isPending}>
            <legend className="ehr-sr-only">Observations</legend>
            {vitalFields.map(({ key, label, unit, step }) => (
              <label key={key}>{label} ({unit})<input type="number" name={key} step={step} inputMode="decimal" /></label>
            ))}
          </fieldset>
          {validation && <p role="alert" className="form-error">{validation}</p>}
          {save.isError && <p role="alert" className="form-error">{requestError(save.error)}</p>}
          <div className="form-actions">
            <button className="primary-link" type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save vitals"}</button>
            <button className="secondary-action" type="button" disabled={save.isPending} onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </form>
      )}
      {vitals.length ? (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Recorded vitals">
          <table className="identity-table">
            <thead><tr><th scope="col">Recorded</th><th scope="col">Recorded by</th>
              {vitalFields.map(({ key, label, unit }) => <th key={key} scope="col">{label} ({unit})</th>)}
            </tr></thead>
            <tbody>{vitals.map((vital) => (
              <tr key={vital.id}>
                <td><time dateTime={vital.takenAt}>{ehrDateTime(vital.takenAt, timezone)}</time></td>
                <td>{vital.recordedBy ?? "—"}</td>
                {vitalFields.map(({ key }) => <td key={key}>{vital[key] ?? "—"}</td>)}
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <p className="ehr-help">No measurements recorded for this visit.</p>}
      {!editing && <Pagination page={page} total={total} onPageChange={onPage} />}
    </section>
  );
}

const severityLabels: Record<EhrAllergy["severity"], string> = {
  mild: "Mild", moderate: "Moderate", severe: "Severe", unknown: "Unknown",
};
const allergyStatusLabels: Record<EhrAllergy["status"], string> = {
  active: "Active", inactive: "Inactive", entered_in_error: "Entered in error",
};

export function EhrAllergies({ visit, timezone, allergies, onRecorded }: ObservationSection & {
  allergies: EhrAllergy[];
}) {
  const [editing, setEditing] = useState<"new" | EhrAllergy | null>(null);
  const writable = isEhrVisitWritable(visit);
  return (
    <section className="panel identity-panel" aria-labelledby="ehr-allergies">
      <div className="panel-header">
        <h2 id="ehr-allergies">Allergy record</h2>
        {writable && !editing && <button className="primary-link" type="button" onClick={() => setEditing("new")}>
          <Plus size={16} aria-hidden="true" /> Record allergy
        </button>}
      </div>
      {editing && writable && <AllergyEditor key={editing === "new" ? editing : editing.id} visit={visit} editing={editing}
        onClose={() => setEditing(null)} onRecorded={async (message) => { setEditing(null); await onRecorded(message); }} />}
      {allergies.length ? (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Allergy history">
          <table className="identity-table">
            <thead><tr><th scope="col">Substance</th><th scope="col">Reaction</th><th scope="col">Severity</th>
              <th scope="col">Status</th><th scope="col">Recorded</th>{writable && <th scope="col">Actions</th>}
            </tr></thead>
            <tbody>{allergies.map((allergy) => (
              <tr key={allergy.id}>
                <td><strong>{allergy.substance}</strong></td>
                <td>{allergy.reaction ?? "—"}</td>
                <td>{severityLabels[allergy.severity]}</td>
                <td>
                  <span className={`pill ${allergy.status === "active" ? "status-locked" : "neutral"}`}>{allergyStatusLabels[allergy.status]}</span>
                  {allergy.statusReason && <span className="identity-table-detail">{allergy.statusReason}</span>}
                </td>
                <td>
                  <time dateTime={allergy.recordedAt}>{ehrDateTime(allergy.recordedAt, timezone)}</time>
                  {allergy.recordedBy && <span className="identity-table-detail">{allergy.recordedBy}</span>}
                </td>
                {writable && <td>{allergy.status !== "entered_in_error" && (
                  <button className="secondary-action" type="button" aria-label={`Correct ${allergy.substance} allergy`}
                    disabled={!!editing} onClick={() => setEditing(allergy)}>Correct</button>
                )}</td>}
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <p className="ehr-help">No allergy entries documented.</p>}
    </section>
  );
}

function AllergyEditor({ visit, editing, onRecorded, onClose }: {
  visit: EhrVisit;
  editing: "new" | EhrAllergy;
  onRecorded: (message: string) => Promise<void>;
  onClose: () => void;
}) {
  const existing = editing === "new" ? null : editing;
  const save = useMutation({
    gcTime: 0,
    mutationFn: (values: FormData) => existing
      ? requestApi<EhrAllergy>(`${ehrVisitApi(visit.id)}/allergies/${existing.id}`, {
        method: "PATCH", body: { status: ehrFormText(values, "status"), reason: ehrFormText(values, "reason") },
      })
      : requestApi<EhrAllergy>(`${ehrVisitApi(visit.id)}/allergies`, {
        method: "POST", body: {
          substance: ehrFormText(values, "substance"),
          reaction: ehrFormText(values, "reaction") || undefined,
          severity: ehrFormText(values, "severity"),
        },
      }),
    onSuccess: () => onRecorded(existing ? "Allergy status updated." : "Allergy recorded."),
  });
  return (
    <form className="identity-form" onSubmit={(event) => {
      event.preventDefault();
      if (!save.isPending) save.mutate(new FormData(event.currentTarget));
    }}>
      {existing ? <>
        <h3>Correct allergy · {existing.substance}</h3>
        <label>Status
          <select name="status" required defaultValue="" disabled={save.isPending}>
            <option value="" disabled>Choose a status</option>
            {existing.status === "active" && <option value="inactive">Mark inactive</option>}
            <option value="entered_in_error">Mark entered in error</option>
          </select>
        </label>
        <label>Reason<textarea name="reason" required rows={3} maxLength={500} disabled={save.isPending} /></label>
      </> : <>
        <label>Substance<input name="substance" required maxLength={150} disabled={save.isPending} /></label>
        <label>Reaction<textarea name="reaction" rows={3} maxLength={500} disabled={save.isPending} /></label>
        <label>Severity
          <select name="severity" defaultValue="unknown" disabled={save.isPending}>
            {Object.entries(severityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </>}
      {save.isError && <p role="alert" className="form-error">{requestError(save.error)}</p>}
      <div className="form-actions">
        <button className="primary-link" type="submit" disabled={save.isPending}>
          {save.isPending ? "Saving…" : existing ? "Save correction" : "Save allergy"}
        </button>
        <button className="secondary-action" type="button" onClick={onClose} disabled={save.isPending}>Cancel</button>
      </div>
    </form>
  );
}
