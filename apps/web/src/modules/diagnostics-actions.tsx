import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError, requestApi, requestError } from "../lib/api";
import { diagnosticsKey, diagnosticStatus } from "../lib/diagnostics";
import type { DiagnosticPatient, Specimen } from "../lib/diagnostics";
import { ehrFormText, ehrKey } from "../lib/ehr";

export type DiagnosticScope = readonly string[];

export function DiagnosticStatus({ status }: { status: string }) {
  const style = ["released", "verified", "reported", "received", "closed"].includes(status) ? "status-active"
    : ["rejected", "cancelled"].includes(status) ? "status-disabled" : "neutral";
  return <span className={`pill ${style}`}>{diagnosticStatus[status] ?? status}</span>;
}

export function DiagnosticAction({ label, submit, api, method = "POST", body, children, onSaved, disabled = false, canSubmit = true }: {
  label: string;
  submit?: string;
  api: string;
  method?: "POST" | "PATCH";
  body: (form: FormData) => object;
  children?: ReactNode;
  onSaved: (message: string) => void;
  disabled?: boolean;
  canSubmit?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: (data: FormData) => requestApi(api, { method, body: body(data) }),
    onSuccess: async () => {
      await Promise.all([diagnosticsKey, ehrKey].map((queryKey) => client.invalidateQueries({ queryKey })));
      onSaved(`${submit ?? label} completed.`);
      setOpen(false);
    },
  });
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSubmit) mutation.mutate(new FormData(event.currentTarget));
  }
  if (!open) return <button type="button" className="secondary-action" disabled={disabled} onClick={() => setOpen(true)}>{label}</button>;
  return <form className="identity-form diagnostics-action" onSubmit={onSubmit} aria-label={label}>
    <fieldset disabled={mutation.isPending}>
      <legend>{label}</legend>
      {children}
      <div className="diagnostics-actions">
        <button type="submit" disabled={!canSubmit} className="primary-link">{mutation.isPending ? "Saving…" : submit ?? label}</button>
        <button type="button" className="secondary-action" onClick={() => { setOpen(false); mutation.reset(); }}>Cancel</button>
      </div>
    </fieldset>
    {mutation.isError && <p role="alert" className="form-error">{requestError(mutation.error)}</p>}
    {mutation.error instanceof ApiError && mutation.error.status === 409 && <button type="button" className="secondary-action" onClick={() => {
      setOpen(false); mutation.reset();
      void Promise.all([diagnosticsKey, ehrKey].map((queryKey) => client.invalidateQueries({ queryKey })));
    }}>Reload current record</button>}
  </form>;
}

export function PatientIdentityFields({ patient }: { patient: DiagnosticPatient }) {
  return <>
    <p className="ehr-help">Compare both identifiers with the patient or wristband before recording the action.</p>
    <div className="diagnostics-fields">
      <label>Confirm MRN<input name="mrn" required maxLength={100} autoComplete="off" /></label>
      <label>{patient.dateOfBirth ? "Confirm date of birth" : "Confirm full name"}
        <input name="identityCheck" type={patient.dateOfBirth ? "date" : "text"} required maxLength={300} autoComplete="off" />
      </label>
    </div>
  </>;
}

export function patientConfirmation(form: FormData) {
  return { mrn: ehrFormText(form, "mrn"), identityCheck: ehrFormText(form, "identityCheck") };
}

export function CollectSpecimen({ patient, api, onSaved, replaces }: {
  patient: DiagnosticPatient; api: string; onSaved: (message: string) => void; replaces?: Specimen;
}) {
  return <DiagnosticAction label={replaces ? "Recollect specimen" : "Collect specimen"} submit="Record collection"
    api={api} onSaved={onSaved} body={(form) => ({
      ...patientConfirmation(form), label: ehrFormText(form, "label"), type: ehrFormText(form, "type"),
      ...(replaces ? { replacesId: replaces.id } : {}),
    })}>
    {replaces && <p>Replacement for <strong>{replaces.label}</strong></p>}
    <PatientIdentityFields patient={patient} />
    <div className="diagnostics-fields">
      <label>Specimen label<input name="label" required maxLength={64} autoComplete="off" /></label>
      <label>Specimen type<input name="type" defaultValue={replaces?.type} required maxLength={80} /></label>
    </div>
  </DiagnosticAction>;
}
