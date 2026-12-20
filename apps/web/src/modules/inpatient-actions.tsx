import { useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, commandFor, requestApi, requestError } from "../lib/api";
import { ehrFormText, ehrKey } from "../lib/ehr";
import { inpatientKey, inpatientStatuses } from "../lib/inpatient";
import type { InpatientPerson, StaffOption, Ward, WardScope } from "../lib/inpatient";
import { schedulingKey } from "../lib/scheduling";
import { billingKey } from "../lib/billing";

export function useWardBoard(scope: WardScope) {
  return useQuery({
    queryKey: [...scope, "board"], queryFn: ({ signal }) => requestApi<{ wards: Ward[] }>("adt/board", { signal }), gcTime: 0,
  });
}

export function useWardStaff(scope: WardScope, enabled = true) {
  return useQuery({
    queryKey: [...scope, "staff"], enabled,
    queryFn: ({ signal }) => requestApi<{ staff: StaffOption[] }>("adt/staff", { signal }), gcTime: 0,
  });
}

export function PlacementStatus({ status }: { status: string }) {
  const type = ["free","accepted","done","departed"].includes(status) ? "status-active"
    : ["cleaning","pending","reserved"].includes(status) ? "status-locked"
    : ["cancelled","declined","out_of_service"].includes(status) ? "status-disabled" : "neutral";
  return <span className={`pill ${type}`}>{inpatientStatuses[status] ?? status}</span>;
}

export function PatientContext({ person, children }: { person: InpatientPerson; children?: ReactNode }) {
  return <header className="panel identity-panel inpatient-stack">
    <div className="panel-header"><div><h1>{person.patientName}</h1><p>{person.visitNumber}</p></div>{children}</div>
    <dl className="inpatient-grid inpatient-facts">
      <div><dt>Medical record number</dt><dd>{person.mrn}</dd></div>
      <div><dt>Date of birth</dt><dd>{person.dateOfBirth ?? "Unknown"}</dd></div>
    </dl>
  </header>;
}

export function BedPicker({ wards }: { wards: Ward[] }) {
  return <label>Choose available bed<select name="bed" required defaultValue="">
    <option value="">Select a bed</option>
    {wards.filter((ward) => ward.beds.some(({ status }) => status === "free")).map((ward) => <optgroup key={ward.id} label={ward.name}>
      {ward.beds.filter(({ status }) => status === "free").map((bed) => <option key={bed.id} value={`${bed.id}:${bed.revision}`}>{bed.code}</option>)}
    </optgroup>)}
  </select></label>;
}

export function selectedBed(form: FormData) {
  const [bedId, revision] = ehrFormText(form, "bed").split(":");
  return { bedId, revision: Number(revision) };
}

export function StaffPicker({ staff, label, selected, name = "staff" }: {
  staff: StaffOption[]; label: string; selected?: string; name?: string;
}) {
  return <label>{label}<select name={name} required defaultValue={selected ?? ""}>
    <option value="">Select a staff member</option>
    {staff.map((item) => <option key={item.id} value={item.id}>{item.username} · {item.role === "doctor" ? "Doctor" : "Nurse"}</option>)}
  </select></label>;
}

export function InpatientAction({ label, submit = label, api, body, children, onSaved, method = "POST", disabled = false }: {
  label: string; submit?: string; api: string; body: (form: FormData) => object; children?: ReactNode;
  method?: "POST" | "PATCH"; disabled?: boolean; onSaved: (result: { id: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!open) return <button type="button" className="secondary-action" disabled={disabled} onClick={() => setOpen(true)}>{label}</button>;
  return <InpatientForm label={label} submit={submit} api={api} body={body} method={method}
    onCancel={() => setOpen(false)} onSaved={(result) => { setOpen(false); onSaved(result); }}>{children}</InpatientForm>;
}

export function InpatientForm({ label, submit, api, method = "POST", body, children, onSaved, onCancel }: {
  label: string; submit: string; api: string; method?: "POST" | "PATCH"; body: (form: FormData) => object; children?: ReactNode;
  onSaved: (result: { id: string }) => void; onCancel: () => void;
}) {
  const client = useQueryClient();
  const command = useRef<ReturnType<typeof commandFor> | null>(null);
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: (fields: object) => {
      command.current = commandFor(command.current, fields);
      return requestApi<{ id: string }>(api, { method, body: { ...fields, commandId: command.current.commandId } });
    },
    onSuccess: async (result) => {
      await Promise.all([inpatientKey, ehrKey, schedulingKey, billingKey].map((queryKey) => client.invalidateQueries({ queryKey })));
      onSaved(result);
    },
  });
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!mutation.isPending) mutation.mutate(body(new FormData(event.currentTarget)));
  }
  return <form className="identity-form inpatient-form" aria-label={label} onSubmit={save}>
    <fieldset disabled={mutation.isPending}>
      <legend>{label}</legend>
      {children}
      <div className="inpatient-actions">
        <button className="primary-link" type="submit">{mutation.isPending ? "Saving…" : submit}</button>
        <button className="secondary-action" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </fieldset>
    {mutation.isError && <p role="alert" className="form-error">{requestError(mutation.error)}</p>}
    {mutation.error instanceof ApiError && mutation.error.status === 409 &&
      <button className="secondary-action" type="button" onClick={() => {
        onCancel(); void client.invalidateQueries({ queryKey: inpatientKey });
      }}>Reload current record</button>}
  </form>;
}
