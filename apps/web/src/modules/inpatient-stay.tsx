import { useState } from "react";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import { ehrDateTime, ehrFormText, ehrVisitPath } from "../lib/ehr";
import { inpatientPath, requestPath } from "../lib/inpatient";
import type { Admission, PendingCustody, WardAdmission, WardScope } from "../lib/inpatient";
import type { SessionUser } from "../lib/identity";
import { PatientIdentityFields, patientConfirmation } from "./diagnostics-actions";
import { BedPicker, InpatientAction, PatientContext, PlacementStatus, selectedBed, StaffPicker, useWardBoard, useWardStaff } from "./inpatient-actions";
import { AdmissionTasks } from "./inpatient-tasks";
import { WorkspaceUnavailable } from "./module-workspace";

type Save = (message: string) => void;

export function StayRoute({ user, scope }: { user: SessionUser; scope: WardScope }) {
  const { admissionId } = useParams();
  return admissionId ? <StayDetail key={admissionId} admissionId={admissionId} user={user} scope={scope} /> : <WorkspaceUnavailable />;
}

function StayDetail({ admissionId, user, scope }: { admissionId: string; user: SessionUser; scope: WardScope }) {
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState("");
  const result = useQuery({
    queryKey: [...scope, "admission", admissionId, page], gcTime: 0,
    queryFn: ({ signal }) => requestApi<WardAdmission>(`adt/admissions/${admissionId}?page=${page}`, { signal }),
  });
  const stay = result.data?.admission;
  const clinical = user.role !== "registrar";
  const time = (value: string) => ehrDateTime(value, user.facility.timezone);
  const saved = (message: string) => { setNotice(message); setPage(1); };
  return <div className="page-stack">
    <Link className="back-link" to={`${inpatientPath}/admissions`}>Back to admissions</Link>
    {result.isPending && <p role="status">Loading admission…</p>}
    {result.isError && <p role="alert" className="form-error">{requestError(result.error)}</p>}
    {!result.isError && result.data && stay && <>
      <PatientContext person={stay}><PlacementStatus status={stay.dischargedAt ? "departed" : "admitted"} /></PatientContext>
      {notice && <p role="status" className="form-success">{notice}</p>}
      <section className="panel identity-panel inpatient-stack">
        <div className="panel-header"><h2>Ward and custody</h2>
          <button className="secondary-action" type="button" disabled={result.isFetching} onClick={() => void result.refetch()}>Refresh</button></div>
        <dl className="inpatient-grid inpatient-facts">
          <div><dt>Bed</dt><dd>{stay.wardName} · {stay.bedCode}</dd></div>
          <div><dt>Responsible nurse</dt><dd>{stay.owner ?? "Unassigned"}</dd></div>
          <div><dt>Admitted</dt><dd>{time(stay.admittedAt)}{stay.admittedBy && ` · ${stay.admittedBy}`}</dd></div>
          {stay.dischargedAt && <div><dt>Departed</dt><dd>{time(stay.dischargedAt)}{stay.departedBy && ` · ${stay.departedBy}`}</dd></div>}
        </dl>
        <div className="inpatient-actions">
          {stay.requestId && <Link className="back-link" to={requestPath(stay.requestId)}>Admission request</Link>}
          {clinical && <Link className="back-link" to={ehrVisitPath(stay.visitId)}>Open clinical chart</Link>}
        </div>
        {clinical && !stay.dischargedAt && <CustodyActions detail={result.data} user={user} scope={scope} onSaved={saved} />}
      </section>
      {clinical && <>
        <DischargePanel detail={result.data} user={user} onSaved={saved} />
        <AdmissionTasks stay={stay} user={user} scope={scope} />
        <section className="panel identity-panel inpatient-stack">
          <h2>Admission history</h2>
          {!result.data.history?.length && <p>No completed transfers, handoffs or custody changes yet.</p>}
          {result.data.history?.map((event) => <article className="inpatient-record" key={event.id}>
            <div className="panel-header"><h3>{event.kind}{event.destination && ` · ${event.destination}`}</h3><PlacementStatus status={event.status} /></div>
            <p>{event.sender ?? "Prior record"}{event.receiver && ` → ${event.receiver}`} · {time(event.at)}</p>
            {event.decidedAt && event.kind !== "Prior bed transfer" && <p>Recorded decision · {time(event.decidedAt)}</p>}
            <p className="inpatient-narrative">{event.note}</p>
            {event.outcome && <p className="inpatient-narrative">Decision note · {event.outcome}</p>}
          </article>)}
          <Pagination page={page} total={result.data.total ?? 0} onPageChange={setPage} />
        </section>
      </>}
    </>}
  </div>;
}

function CustodyActions({ detail, user, scope, onSaved }: { detail: WardAdmission; user: SessionUser; scope: WardScope; onSaved: Save }) {
  const { admission: stay, handoff, transfer } = detail;
  const isNurse = user.role === "nurse";
  const isOwner = isNurse && user.id === stay.ownerId;
  const staff = useWardStaff(scope, isOwner && !handoff && !transfer);
  const receivers = staff.data?.staff.filter(({ id, role }) => role === "nurse" && id !== user.id) ?? [];
  const board = useWardBoard(scope);
  const wards = board.data?.wards ?? [];
  const freeBed = wards.some((ward) => ward.beds.some(({ status }) => status === "free"));
  const api = `adt/admissions/${stay.id}`;

  return <>
    {!stay.ownerActive && <p className="ehr-help">This admission needs an available responsible nurse.</p>}
    {transfer && <CustodyDecision offer={transfer} kind="transfer" stay={stay} user={user} onSaved={onSaved}>
      <p>Destination · {transfer.wardName} · {transfer.bedCode}</p>
      <p className="inpatient-narrative">{transfer.reason}</p>
    </CustodyDecision>}
    {handoff && <CustodyDecision offer={handoff} kind="handoff" stay={stay} user={user} onSaved={onSaved}>
      <p className="inpatient-narrative"><strong>Current situation</strong><br />{handoff.situation}</p>
      <p className="inpatient-narrative"><strong>Next actions</strong><br />{handoff.nextActions}</p>
    </CustodyDecision>}
    {!transfer && !handoff && <div className="inpatient-actions">
      {isOwner && <>
        <InpatientAction label="Propose transfer" submit="Reserve destination and send" api={`${api}/transfers`}
          disabled={!receivers.length || !freeBed}
          body={(form) => ({ ...selectedBed(form), receiverId: ehrFormText(form, "staff"), reason: ehrFormText(form, "reason") })}
          onSaved={() => onSaved("Destination reserved. Transfer awaits the receiving nurse.")}>
          <BedPicker wards={wards} />
          <StaffPicker staff={receivers} label="Receiving nurse" />
          <label>Transfer reason<textarea name="reason" required maxLength={1000} /></label>
        </InpatientAction>
        <InpatientAction label="Send shift handoff" submit="Send to receiving nurse" api={`${api}/handoffs`}
          disabled={!receivers.length} body={(form) => ({
            receiverId: ehrFormText(form, "staff"), situation: ehrFormText(form, "situation"), nextActions: ehrFormText(form, "nextActions"),
          })} onSaved={() => onSaved("Handoff sent. Current custody stays with you until acceptance.")}>
          <StaffPicker staff={receivers} label="Receiving nurse" />
          <label>Current situation<textarea name="situation" required maxLength={1500} /></label>
          <label>Next actions<textarea name="nextActions" required maxLength={1500} /></label>
        </InpatientAction>
        {staff.data && !receivers.length && <p>No other active nurse is available for transfer or handoff.</p>}
        {board.data && !freeBed && <p>No destination bed is available.</p>}
      </>}
      {isNurse && !stay.ownerActive && <InpatientAction label="Claim nursing custody" api={`${api}/claim`}
        body={(form) => ({ ...patientConfirmation(form), reason: ehrFormText(form, "reason") })}
        onSaved={() => onSaved("Nursing custody recorded.")}>
        <PatientIdentityFields patient={stay} />
        <label>Custody reason<textarea name="reason" required maxLength={1000} /></label>
      </InpatientAction>}
    </div>}
    {(staff.isError || board.isError) && <p role="alert" className="form-error">{requestError(staff.error ?? board.error)}</p>}
  </>;
}

function CustodyDecision({ offer, kind, stay, user, children, onSaved }: {
  offer: PendingCustody; kind: "transfer" | "handoff"; stay: Admission; user: SessionUser;
  children: ReactNode; onSaved: Save;
}) {
  const api = `adt/admissions/${stay.id}/custody/${kind}/${offer.id}`;
  const name = kind === "transfer" ? "transfer" : "shift handoff";
  const receiving = user.role === "nurse" && user.id === offer.receiverId;
  const mayCancel = user.role === "nurse" && (user.id === offer.senderId || !stay.ownerActive);
  return <article className="inpatient-record">
    <div className="panel-header"><h3>{kind === "transfer" ? "Pending transfer" : "Pending shift handoff"}</h3><PlacementStatus status="pending" /></div>
    <p>{offer.sender} → {offer.receiver} · {ehrDateTime(offer.offeredAt, user.facility.timezone)}</p>
    {children}
    <p className="ehr-help">Current nursing custody remains with {offer.sender} until acceptance.</p>
    <div className="inpatient-actions">
      {receiving && <InpatientAction label={`Accept ${name}`} api={api} body={(form) => ({
        action: "accept", ...patientConfirmation(form),
      })} onSaved={() => onSaved(kind === "transfer" ? "Transfer accepted. Prior bed moved to cleaning." : "Handoff accepted. Active nursing tasks moved with custody.")}>
        <PatientIdentityFields patient={stay} />
      </InpatientAction>}
      {(["decline","cancel"] as const).filter((action) => action === "decline" ? receiving : mayCancel).map((action) =>
        <InpatientAction key={action} label={`${action === "decline" ? "Decline" : "Cancel"} ${name}`} api={api}
          body={(form) => ({ action, reason: ehrFormText(form, "reason") })}
          onSaved={() => onSaved(kind === "transfer" ? "Transfer ended. Destination bed released." : "Handoff ended. Current nursing custody retained.")}>
          <label>Decision reason<textarea name="reason" required maxLength={1000} /></label>
        </InpatientAction>)}
    </div>
  </article>;
}

function DischargePanel({ detail, user, onSaved }: { detail: WardAdmission; user: SessionUser; onSaved: Save }) {
  const { admission: stay, discharge: plan } = detail;
  const api = `adt/admissions/${stay.id}/discharges`;
  return <section className="panel identity-panel inpatient-stack">
    <h2>Discharge</h2>
    {!plan && <p>No signed discharge plan.</p>}
    {plan && <article className="inpatient-record">
      <div className="panel-header"><h3>Discharge plan</h3><PlacementStatus status={plan.status} /></div>
      <p>Signed by {plan.signedBy} · {ehrDateTime(plan.signedAt, user.facility.timezone)}</p>
      <p className="inpatient-narrative"><strong>Summary</strong><br />{plan.summary}</p>
      <p className="inpatient-narrative"><strong>Follow-up plan</strong><br />{plan.followUp}</p>
      {stay.departureNote && <p className="inpatient-narrative"><strong>Departure record</strong><br />{stay.departureNote}</p>}
    </article>}
    {!stay.dischargedAt && <div className="inpatient-actions">
      {user.role === "doctor" && !plan && <InpatientAction label="Sign discharge plan" api={api}
        body={(form) => ({ summary: ehrFormText(form, "summary"), followUp: ehrFormText(form, "followUp") })}
        onSaved={() => onSaved("Discharge plan signed. The nurse can record departure.")}>
        <label>Discharge summary<textarea name="summary" required rows={5} maxLength={4000} /></label>
        <label>Follow-up plan<textarea name="followUp" required rows={4} maxLength={2000} /></label>
      </InpatientAction>}
      {user.role === "doctor" && plan?.status === "signed" && <InpatientAction label="Withdraw discharge plan" api={`${api}/${plan.id}/withdraw`}
        body={(form) => ({ reason: ehrFormText(form, "reason") })} onSaved={() => onSaved("Discharge plan withdrawn.")}>
        <label>Withdrawal reason<textarea name="reason" required maxLength={1000} /></label>
      </InpatientAction>}
      {user.role === "nurse" && user.id === stay.ownerId && plan?.status === "signed" && <>
        <InpatientAction key={plan.id} label="Confirm departure" api={`${api}/${plan.id}/depart`}
          disabled={Boolean(detail.handoff || detail.transfer)} body={(form) => ({ ...patientConfirmation(form), note: ehrFormText(form, "note") })}
          onSaved={() => onSaved("Departure recorded and bed marked for cleaning.")}>
          <PatientIdentityFields patient={stay} />
          <label>Departure record<textarea name="note" required maxLength={1000} rows={4} /></label>
        </InpatientAction>
        {(detail.transfer || detail.handoff) && <p className="ehr-help">Resolve the pending custody request before departing the patient.</p>}
      </>}
    </div>}
  </section>;
}
