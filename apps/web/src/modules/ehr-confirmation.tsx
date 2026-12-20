import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { ehrPatientName } from "../lib/ehr";
import type { EhrVisit } from "../lib/ehr";
import { displayBirthDate } from "../lib/registration";

export function EhrConfirmation({ visit, title, action, children, pending, error, onClose, onConfirm }: {
  visit: EhrVisit;
  title: string;
  action: string;
  children?: ReactNode;
  pending: boolean;
  error?: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const patientId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    cancel.current?.focus();
    return () => element.close();
  }, []);

  return (
    <dialog className="panel ehr-confirmation" ref={dialog} aria-labelledby={titleId} aria-describedby={patientId}
      onCancel={(event) => { event.preventDefault(); if (!pending) onClose(); }}>
      <div className="ehr-review">
        <h2 id={titleId}>{title}</h2>
        <p id={patientId}><strong>{ehrPatientName(visit.patient)}</strong> · MRN {visit.patient.mrn} · DOB {displayBirthDate(visit.patient.dob)} · {visit.visitNo}</p>
        {children}
        {error && <p role="alert" className="form-error">{error}</p>}
        <div className="form-actions">
          <button ref={cancel} className="secondary-action" type="button" disabled={pending} onClick={onClose}>Cancel</button>
          <button className="primary-link" type="button" disabled={pending} onClick={onConfirm}>{pending ? "Saving…" : action}</button>
        </div>
      </div>
    </dialog>
  );
}
