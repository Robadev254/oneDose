import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Info, PackageCheck, ShieldAlert, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { ApiError, commandFor, requestApi, requestError } from "../lib/api";
import { ehrDateTime } from "../lib/ehr";
import {
  pharmacyFormText, pharmacyPath, pharmacyPatientName, pharmacyPrescriptionApi, pharmacyQuantity, prescriptionStatus,
} from "../lib/pharmacy";
import type { Dispense, PharmacyScope, PrescriptionDetail, StockBatch } from "../lib/pharmacy";
import { displayBirthDate } from "../lib/registration";

type ReviewAction = "verify" | "hold" | "resume";
const reviewActionLabel: Record<ReviewAction, string> = {
  verify: "Prescription verified",
  hold: "Prescription put on hold",
  resume: "Prescription returned to review",
};

export function PharmacyReview({ id, scope, timezone }: { id: string; scope: PharmacyScope; timezone: string }) {
  const detail = useQuery({
    queryKey: [...scope, "prescription", id],
    queryFn: ({ signal }) => requestApi<PrescriptionDetail>(pharmacyPrescriptionApi(id), { signal }),
    gcTime: 0,
  });
  const [notice, setNotice] = useState("");
  const client = useQueryClient();

  async function saved(message: string) {
    setNotice(message);
    await client.invalidateQueries({ queryKey: scope });
  }

  return (
    <div className="page-stack">
      <Link className="back-link" to={pharmacyPath}><ArrowLeft size={16} aria-hidden="true" /> Prescription queue</Link>
      {detail.isPending && <p role="status">Loading prescription…</p>}
      {detail.isError && <section className="panel identity-panel">
        <p role="alert" className="form-error">{requestError(detail.error)}</p>
        <div><button className="secondary-action" type="button" onClick={() => void detail.refetch()}>Retry</button></div>
      </section>}
      {notice && <p role="status" className="form-success">{notice}</p>}
      {detail.isSuccess && <>
        <PrescriptionContext rx={detail.data} timezone={timezone} />
        <div className="pharmacy-review-layout">
          <div className="pharmacy-detail-stack">
            <ReviewActions rx={detail.data} scope={scope} onSaved={saved} />
            <ReviewHistory rx={detail.data} timezone={timezone} />
          </div>
          <div className="pharmacy-detail-stack">
            <DispenseForm rx={detail.data} scope={scope} onSaved={saved} />
            <DispenseHistory rx={detail.data} scope={scope} timezone={timezone} />
          </div>
        </div>
      </>}
    </div>
  );
}

function PrescriptionContext({ rx, timezone }: { rx: PrescriptionDetail; timezone: string }) {
  const AllergyIcon = rx.allergies.length ? ShieldAlert : Info;
  return (
    <section className="panel identity-panel" aria-labelledby="pharmacy-prescription-title">
      <div className="panel-header">
        <div>
          <h2 id="pharmacy-prescription-title">{rx.item.name}</h2>
          <p>{[rx.item.code, rx.item.form, rx.item.strength].filter(Boolean).join(" · ")}</p>
        </div>
        <span className={`pill ${rx.status === "held" ? "status-locked" : "neutral"}`}>{prescriptionStatus[rx.status]}</span>
      </div>
      <dl className="pharmacy-identifiers">
        <div><dt>Patient</dt><dd>{pharmacyPatientName(rx.patient)}</dd></div>
        <div><dt>Medical record number</dt><dd>{rx.patient.mrn}</dd></div>
        <div><dt>Date of birth</dt><dd>{displayBirthDate(rx.patient.dob)}</dd></div>
        <div><dt>Visit</dt><dd>{rx.visitNo}</dd></div>
      </dl>
      {rx.patient.identityStatus === "temporary" && <div><span className="pill status-locked">Temporary identity</span></div>}
      <div className={`pharmacy-allergies ${rx.allergies.length ? "has-allergies" : ""}`}>
        <AllergyIcon size={19} aria-hidden="true" />
        <div>
          <strong>{rx.allergies.length ? "Active allergies on file" : "No active allergies documented"}</strong>
          {rx.allergies.length > 0 && <ul>{rx.allergies.map((allergy) => (
            <li key={allergy.id}>{allergy.substance}{allergy.reaction && ` · ${allergy.reaction}`} · {allergy.severity}</li>
          ))}</ul>}
        </div>
      </div>
      <div>
        <h3>Signed prescription</h3>
        <p className="page-subtitle">{rx.prescriber} · <time dateTime={rx.signedAt}>{ehrDateTime(rx.signedAt, timezone)}</time> · Version {rx.version}</p>
      </div>
      <dl className="pharmacy-identifiers">
        <div><dt>Dose</dt><dd>{rx.dose}</dd></div>
        <div><dt>Route</dt><dd>{rx.route}</dd></div>
        <div><dt>Frequency</dt><dd>{rx.frequency}</dd></div>
        {rx.durationDays !== null && <div><dt>Duration</dt><dd>{rx.durationDays} {rx.durationDays === 1 ? "day" : "days"}</dd></div>}
        <div><dt>Prescribed</dt><dd>{pharmacyQuantity(rx.quantity)} {rx.item.unit}</dd></div>
        <div><dt>Dispensed</dt><dd>{pharmacyQuantity(rx.dispensedQuantity)} {rx.item.unit}</dd></div>
        <div><dt>Remaining</dt><dd>{pharmacyQuantity(rx.remainingQuantity)} {rx.item.unit}</dd></div>
      </dl>
    </section>
  );
}

function ReviewActions({ rx, scope, onSaved }: { rx: PrescriptionDetail; scope: PharmacyScope; onSaved: (notice: string) => Promise<void> }) {
  const [action, setAction] = useState<ReviewAction | null>(null);
  const client = useQueryClient();
  const allergies = rx.allergies.map(({ id }) => id).sort();
  const canVerify = !rx.verificationCurrent && ["ordered", "verified", "partially_dispensed"].includes(rx.status);
  const canHold = ["ordered", "verified", "partially_dispensed"].includes(rx.status);
  const canResume = rx.status === "held";

  const review = useMutation({
    gcTime: 0,
    mutationFn: ({ action, values }: { action: ReviewAction; values: FormData }) => requestApi<PrescriptionDetail>(pharmacyPrescriptionApi(rx.id), {
      method: "PATCH",
      body: action === "verify" ? {
        action, revision: rx.revision, allergiesReviewed: values.has("allergiesReviewed"), reviewedAllergyIds: allergies,
      } : { action, revision: rx.revision, reason: pharmacyFormText(values, "reason") },
    }),
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) void client.invalidateQueries({ queryKey: scope });
    },
    onSuccess: async (_, { action }) => {
      setAction(null);
      await onSaved(`${reviewActionLabel[action]}.`);
    },
  });

  function open(next: ReviewAction) {
    review.reset();
    setAction(next);
  }

  return (
    <section className="panel identity-panel" aria-labelledby="pharmacy-review-heading">
      <div className="panel-header">
        <h3 id="pharmacy-review-heading">Pharmacist review</h3>
        {rx.verificationCurrent && <span className="pill status-active">Verification current</span>}
      </div>
      {rx.verifiedAt && !rx.verificationCurrent && canVerify && <p role="status" className="pharmacy-muted">
        Review the current allergy list and verify again before dispensing.
      </p>}
      {rx.verificationCurrent && rx.verifiedBy && <p>Verified by {rx.verifiedBy}</p>}
      {action === null && <div className="form-actions">
        {canVerify && <button className="primary-link" type="button" disabled={review.isPending} onClick={() => open("verify")}>
          <ShieldCheck size={16} aria-hidden="true" /> Verify prescription
        </button>}
        {canHold && <button className="secondary-action" type="button" disabled={review.isPending} onClick={() => open("hold")}>Place on hold</button>}
        {canResume && <button className="primary-link" type="button" disabled={review.isPending} onClick={() => open("resume")}>Resume review</button>}
      </div>}
      {((action === "verify" && canVerify) || (action === "hold" && canHold) || (action === "resume" && canResume)) && (
        <form className="identity-form" key={action} onSubmit={(event) => {
          event.preventDefault();
          if (action && !review.isPending) review.mutate({ action, values: new FormData(event.currentTarget) });
        }}>
          {action === "verify" ? <label className="form-checkbox" key={allergies.join()}>
            <input type="checkbox" name="allergiesReviewed" required disabled={review.isPending} />
            I reviewed the signed instructions and current allergy list.
          </label> : <label>{action === "hold" ? "Reason for the hold" : "Reason for resuming review"}
            <textarea name="reason" required rows={3} maxLength={500} readOnly={review.isPending} />
          </label>}
          {review.isError && <p role="alert" className="form-error">{requestError(review.error)}</p>}
          <div className="form-actions">
            <button className="primary-link" type="submit" disabled={review.isPending}>
              {review.isPending ? "Saving…" : action === "verify" ? "Confirm verification" : action === "hold" ? "Confirm hold" : "Confirm resumption"}
            </button>
            <button className="secondary-action" type="button" disabled={review.isPending} onClick={() => setAction(null)}>Cancel</button>
          </div>
        </form>
      )}
      {action !== null && review.isError && (
        (action === "verify" && !canVerify) || (action === "hold" && !canHold) || (action === "resume" && !canResume)
      ) && <div className="form-actions">
        <p role="alert" className="form-error">{requestError(review.error)}</p>
        <button className="secondary-action" type="button" onClick={() => setAction(null)}>Close</button>
      </div>}
    </section>
  );
}

function ReviewHistory({ rx, timezone }: { rx: PrescriptionDetail; timezone: string }) {
  return (
    <section className="panel identity-panel" aria-labelledby="pharmacy-review-history">
      <h3 id="pharmacy-review-history">Review history</h3>
      {rx.reviewHistory.length ? <ul className="pharmacy-history">
        {rx.reviewHistory.map((entry) => <li key={entry.id}>
          <div><strong>{reviewActionLabel[entry.action]}</strong>
            <small>{entry.actor ?? "—"} · <time dateTime={entry.at}>{ehrDateTime(entry.at, timezone)}</time></small>
          </div>
          {entry.reason && <p>{entry.reason}</p>}
        </li>)}
      </ul> : <p className="pharmacy-muted">No pharmacist review recorded.</p>}
    </section>
  );
}

function DispenseForm({ rx, scope, onSaved }: {
  rx: PrescriptionDetail;
  scope: PharmacyScope;
  onSaved: (notice: string) => Promise<void>;
}) {
  const [selected, setSelected] = useState("");
  const client = useQueryClient();
  const command = useRef<{ payload: string; commandId: string } | null>(null);
  const canDispense = rx.verificationCurrent && rx.remainingQuantity > 0 && ["verified", "partially_dispensed"].includes(rx.status);
  const stock = useQuery({
    queryKey: [...scope, "batches", rx.id],
    queryFn: ({ signal }) => requestApi<{ batches: StockBatch[] }>(`${pharmacyPrescriptionApi(rx.id)}/batches`, { signal }),
    enabled: canDispense,
    gcTime: 0,
  });
  const available = stock.data?.batches ?? [];
  const batch = available.find(({ id }) => id === selected);
  const pick = useMutation({
    gcTime: 0,
    mutationFn: (body: { batchId: string; quantity: number; revision: number; mrn: string; patientName: string }) => {
      command.current = commandFor(command.current, body);
      return requestApi<Dispense>(`${pharmacyPrescriptionApi(rx.id)}/dispenses`, { method: "POST", body: { ...body, commandId: command.current.commandId } });
    },
    onSuccess: async ({ remainingQuantity }) => {
      setSelected("");
      command.current = null;
      const remaining = remainingQuantity ? ` ${pharmacyQuantity(remainingQuantity)} ${rx.item.unit} remaining.` : "";
      await onSaved(`Dispense recorded.${remaining}`);
    },
    onError: (error) => {
      if (error instanceof ApiError && [404, 409].includes(error.status)) void client.invalidateQueries({ queryKey: scope });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!batch || pick.isPending) return;
    const values = new FormData(event.currentTarget);
    pick.mutate({
      batchId: batch.id, quantity: Number(pharmacyFormText(values, "quantity")),
      revision: rx.revision, mrn: pharmacyFormText(values, "mrn"), patientName: pharmacyFormText(values, "patientName"),
    });
  }

  return (
    <section className="panel identity-panel" aria-labelledby="pharmacy-dispense-heading">
      <div className="panel-header">
        <h3 id="pharmacy-dispense-heading">Dispense medication</h3>
        {canDispense && <button className="secondary-action" type="button" onClick={() => void stock.refetch()} disabled={stock.isFetching || pick.isPending}>Refresh batches</button>}
      </div>
      {!canDispense && <p className="pharmacy-muted">{rx.status === "dispensed" || rx.remainingQuantity === 0
        ? "The prescribed quantity has been dispensed."
        : rx.status === "stopped" ? "This prescription was stopped."
          : "A current pharmacist verification is required before dispensing."}</p>}
      {canDispense && stock.isPending && <p role="status">Loading eligible batches…</p>}
      {canDispense && stock.isError && <p role="alert" className="form-error">{requestError(stock.error)}</p>}
      {canDispense && stock.isSuccess && available.length === 0 && <p className="pharmacy-muted">
        No eligible medication batches are available.
      </p>}
      {canDispense && stock.isSuccess && available.length > 0 && (
        <form className="identity-form" onSubmit={submit}>
          <label>Eligible batch
            <select value={batch?.id ?? ""} required disabled={pick.isPending} onChange={(event) => {
              setSelected(event.currentTarget.value);
              pick.reset();
            }}>
              <option value="">Choose a batch</option>
              {available.map((batch) => <option key={batch.id} value={batch.id}>
                {batch.batchNo} · {batch.expiryDate ?? "No expiry recorded"} · {pharmacyQuantity(batch.quantity)} {batch.unit} on hand
              </option>)}
            </select>
          </label>
          <p className="pharmacy-muted">Batches are listed by earliest expiry.</p>
          {batch && <fieldset className="pharmacy-form-grid" key={batch.id} disabled={pick.isPending}>
            <legend>Confirm handover</legend>
            <label>Quantity ({rx.item.unit})
              <input name="quantity" type="number" inputMode="decimal" min="0.001"
                max={Math.min(rx.remainingQuantity, batch.quantity)} step="0.001" required />
            </label>
            <label>Patient full name<input name="patientName" autoComplete="off" maxLength={256} required /></label>
            <label>Patient medical record number<input name="mrn" autoComplete="off" maxLength={128} required /></label>
          </fieldset>}
          {batch && <button className="primary-link" type="submit" disabled={pick.isPending}>
            <PackageCheck size={16} aria-hidden="true" /> {pick.isPending ? "Recording…" : "Confirm handover and dispense"}
          </button>}
        </form>
      )}
      {pick.isError && <p role="alert" className="form-error">{requestError(pick.error)}</p>}
    </section>
  );
}

function DispenseHistory({ rx, scope, timezone }: { rx: PrescriptionDetail; scope: PharmacyScope; timezone: string }) {
  const history = useQuery({
    queryKey: [...scope, "dispenses", rx.id],
    queryFn: ({ signal }) => requestApi<{ dispenses: Dispense[] }>(`${pharmacyPrescriptionApi(rx.id)}/dispenses`, { signal }),
    gcTime: 0,
  });
  return (
    <section className="panel identity-panel" aria-labelledby="prescription-dispense-history">
      <h3 id="prescription-dispense-history">Handover history</h3>
      {history.isPending && <p role="status">Loading handovers…</p>}
      {history.isError && <p role="alert" className="form-error">{requestError(history.error)}</p>}
      {history.isSuccess && (history.data.dispenses.length ? <ul className="pharmacy-history">
        {history.data.dispenses.map((entry) => <li key={entry.id}>
          <div><strong>{pharmacyQuantity(entry.quantity)} {rx.item.unit} · Batch {entry.batchNo}</strong>
            <small>{entry.dispensedBy ?? "—"} · <time dateTime={entry.dispensedAt}>{ehrDateTime(entry.dispensedAt, timezone)}</time></small>
          </div>
          {entry.remainingQuantity !== null && <small>{pharmacyQuantity(entry.remainingQuantity)} {rx.item.unit} remaining after handover</small>}
        </li>)}
      </ul> : <p className="pharmacy-muted">No handovers recorded.</p>)}
    </section>
  );
}
