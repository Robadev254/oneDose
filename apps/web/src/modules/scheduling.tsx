import { useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CalendarPlus, ListOrdered, UserRoundPlus } from "lucide-react";
import { Link, Navigate, NavLink, Route, Routes, useLocation, useSearchParams } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import { ehrVisitPath } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import {
  appointmentStatus, canManageBookings, canRunClinicalQueue, facilityDateTime, queueStatus,
  schedulingKey, schedulingPath, schedulingTime,
} from "../lib/scheduling";
import type {
  Appointment, AppointmentAction, QueueAction, QueueTicket, SchedulingOptions, SchedulingScope,
} from "../lib/scheduling";
import { WorkspaceUnavailable } from "./module-workspace";
import { BookingFields, DepartmentSelect, SchedulingIntake, bookingFields } from "./scheduling-intake";
import "./scheduling.css";

const appointmentActions: Record<AppointmentAction, string> = {
  "check-in": "Check in", reschedule: "Reschedule", cancel: "Cancel appointment",
  no_show: "Mark no-show", complete: "Complete appointment",
};

const queueActions: Record<QueueAction, string> = {
  call: "Call patient", start: "Start service", complete: "Complete service", skip: "Skip",
  recall: "Return to waiting", cancel: "Cancel ticket", route: "Route to another department",
};

function appointmentChoices(record: Appointment, user: SessionUser, today: string): AppointmentAction[] {
  const actions: AppointmentAction[] = [];
  if (record.status === "booked" && canManageBookings(user)) {
    const day = facilityDateTime(new Date(record.startAt), user.facility.timezone).slice(0, 10);
    if (day === today) actions.push("check-in");
    actions.push("reschedule", "cancel");
    if (Date.parse(record.startAt) <= Date.now()) actions.push("no_show");
  }
  if (record.status === "arrived") {
    if (canRunClinicalQueue(user)) actions.push("complete");
    if (canManageBookings(user)) actions.push("cancel");
  }
  return actions;
}

function queueChoices(ticket: QueueTicket, user: SessionUser): QueueAction[] {
  const frontDesk = canManageBookings(user);
  const clinical = canRunClinicalQueue(user);
  switch (ticket.status) {
    case "waiting": return frontDesk ? ["call", "route", "cancel"] : ["call", "route"];
    case "called": return [...(clinical ? ["start" as const] : []), "skip", "route", ...(frontDesk ? ["cancel" as const] : [])];
    case "in_service": return clinical ? ["complete", "route"] : [];
    case "skipped": return frontDesk ? ["recall", "cancel"] : ["recall"];
    default: return [];
  }
}

type Selection =
  | { kind: "appointment"; record: Appointment; actions: AppointmentAction[] }
  | { kind: "ticket"; record: QueueTicket; actions: QueueAction[] };

function RecordAction({ selection, options, timezone, today, onDone, onClose }: {
  selection: Selection;
  options: SchedulingOptions;
  timezone: string;
  today: string;
  onDone: (notice: string) => void;
  onClose: () => void;
}) {
  const { record } = selection;
  const [action, setAction] = useState<AppointmentAction | QueueAction>(selection.actions[0]!);
  const choices = selection.kind === "appointment"
    ? selection.actions.map((choice) => ({ choice, label: appointmentActions[choice] }))
    : selection.actions.map((choice) => ({ choice, label: queueActions[choice] }));
  const needsReason = ["cancel", "no_show", "reschedule", "skip", "route"].includes(action);
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: async (form: FormData) => {
      const reason = needsReason ? String(form.get("reason") ?? "").trim() : undefined;
      if (selection.kind === "ticket") {
        await requestApi<QueueTicket>(`scheduling/queue/${record.id}`, {
          method: "PATCH",
          body: {
            action, reason, version: record.version,
            departmentId: action === "route" ? form.get("departmentId") : undefined,
          },
        });
        return action === "route" ? "Patient routed to the next department." : "Queue ticket updated.";
      }
      if (action === "check-in") {
        const { ticket } = await requestApi<{ appointment: Appointment; ticket: QueueTicket }>(`scheduling/appointments/${record.id}/check-in`, {
          method: "POST", body: { version: record.version },
        });
        return `Check-in confirmed. Ticket ${ticket.number}.`;
      }
      await requestApi<Appointment>(`scheduling/appointments/${record.id}`, {
        method: "PATCH",
        body: { action, reason, version: record.version, ...(action === "reschedule" ? bookingFields(form) : {}) },
      });
      return "Appointment updated.";
    },
    onSuccess: onDone,
  });
  const appointment = selection.kind === "appointment" ? selection.record : undefined;
  const name = `${record.firstName} ${record.lastName}`;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!mutation.isPending) mutation.mutate(new FormData(event.currentTarget));
  }

  return (
    <section className="panel identity-panel scheduling-selection" aria-labelledby="scheduling-action-heading">
      <div className="panel-header">
        <div>
          <h3 id="scheduling-action-heading">{selection.kind === "appointment" ? "Manage appointment" : `Manage ticket ${selection.record.number}`}</h3>
          <p>{name} · {record.mrn} · {record.departmentName}</p>
        </div>
      </div>
      <form className="identity-form" onSubmit={submit}>
        <label>Action
          <select autoFocus value={action} onChange={(event) => {
            setAction(event.target.value as typeof action);
            mutation.reset();
          }} disabled={mutation.isPending}>
            {choices.map(({ choice, label }) => <option key={choice} value={choice}>{label}</option>)}
          </select>
        </label>
        {action === "reschedule" && appointment && (
          <BookingFields options={options} date={today} initial={{
            departmentId: appointment.departmentId,
            staffId: appointment.staffId,
            startAt: facilityDateTime(new Date(appointment.startAt), timezone),
            endAt: facilityDateTime(new Date(appointment.endAt), timezone),
          }} />
        )}
        {action === "route" && <DepartmentSelect options={options} exclude={record.departmentId} />}
        {needsReason && <label>Reason<textarea key={action} name="reason" required maxLength={500} rows={3} /></label>}
        {mutation.isError && <p role="alert" className="form-error">{requestError(mutation.error)}</p>}
        <div className="form-actions">
          <button className="primary-link" type="submit" disabled={mutation.isPending}>{mutation.isPending ? "Saving…" : "Confirm action"}</button>
          <button className="secondary-action" type="button" onClick={onClose} disabled={mutation.isPending}>Close</button>
        </div>
      </form>
    </section>
  );
}

function SchedulingBoard({ user, scope, options, queue = false }: {
  user: SessionUser;
  scope: SchedulingScope;
  options: SchedulingOptions;
  queue?: boolean;
}) {
  const client = useQueryClient();
  const location = useLocation();
  const [search, setSearch] = useSearchParams();
  const selectedDepartment = search.get("departmentId");
  const department = options.departments.find(({ id }) => id === selectedDepartment)?.id ?? "";
  const [page, setPage] = useState(1);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [notice, setNotice] = useState("");
  const today = facilityDateTime(new Date(), user.facility.timezone).slice(0, 10);
  const selectedDate = search.get("date");
  const date = selectedDate && /^\d{4}-\d{2}-\d{2}$/.test(selectedDate) ? selectedDate : today;
  const type = queue ? "queue" : "appointments";
  const canChart = ["doctor", "nurse"].includes(user.role) && user.permissions.includes("ehr");
  const params = new URLSearchParams({ date, page: String(page) });
  if (department) params.set("departmentId", department);
  const query = useQuery({
    queryKey: [...scope, type, date, department, page],
    queryFn: ({ signal }) => requestApi<{ appointments?: Appointment[]; tickets?: QueueTicket[]; total: number }>(
      `scheduling/${type}?${params}`, { signal },
    ),
    gcTime: 0,
    refetchInterval: queue && date === today ? 10000 : false,
  });

  function refresh(message: string) {
    setSelection(null);
    setNotice(message);
    void client.invalidateQueries({ queryKey: scope });
  }

  const calling = useMutation({
    gcTime: 0,
    mutationFn: () => requestApi<QueueTicket>("scheduling/queue/call-next", { method: "POST", body: { departmentId: department } }),
    onSuccess: (ticket) => refresh(`Called ticket ${ticket.number}.`),
  });

  function resetFilters() {
    setPage(1);
    setSelection(null);
    setNotice("");
    calling.reset();
  }

  function updateFilter(key: "date" | "departmentId", value: string) {
    const next = new URLSearchParams(search);
    if (value) next.set(key, value);
    else next.delete(key);
    setSearch(next);
    resetFilters();
  }

  const time = (value: string) => schedulingTime(value, user.facility.timezone);
  const addPath = queue ? `${schedulingPath}/walk-in` : `${schedulingPath}/book?date=${date}`;
  const transitionNotice = (location.state as { notice?: string } | null)?.notice;

  return (
    <div className="scheduling-board">
      <div className="page-header">
        <div><h2>{queue ? "Service queues" : "Daily appointments"}</h2><p className="page-subtitle">Times in {user.facility.timezone}</p></div>
        {canManageBookings(user) && <Link className="primary-link" to={addPath}>
          {queue ? <UserRoundPlus size={17} aria-hidden="true" /> : <CalendarPlus size={17} aria-hidden="true" />}
          {queue ? "Walk-in check-in" : "Book appointment"}
        </Link>}
      </div>
      <section className="panel identity-panel" aria-label={queue ? "Department queue" : "Appointment list"}>
        <div className="scheduling-toolbar">
          <div className="identity-form scheduling-filters">
            <label>Date<input type="date" value={date} onChange={(event) => {
              updateFilter("date", event.target.value || today);
            }} /></label>
            <DepartmentSelect options={options} value={department} any onChange={(id) => updateFilter("departmentId", id)} />
          </div>
          <div className="form-actions">
            <button className="secondary-action" type="button" onClick={() => updateFilter("date", today)}>Today</button>
            <button className="secondary-action" type="button" disabled={query.isFetching} onClick={() => void query.refetch()}>Refresh</button>
            {queue && date === today && <button className="primary-link" type="button"
              title={!department ? "Choose a department first" : undefined}
              disabled={!department || calling.isPending}
              onClick={() => calling.mutate()}><ListOrdered size={16} aria-hidden="true" /> Call next</button>}
          </div>
        </div>
        {(notice || transitionNotice) && <p role="status" className="form-success">{notice || transitionNotice}</p>}
        {calling.isError && <p role="alert" className="form-error">{requestError(calling.error)}</p>}
        {query.isPending && <p role="status">{queue ? "Loading queue…" : "Loading appointments…"}</p>}
        {query.isError && <p role="alert" className="form-error">{requestError(query.error)}</p>}
        {query.data?.total === 0 && (
          <p className="scheduling-empty">{queue ? "No queue tickets for this date and department." : "No appointments for this date and department."}</p>
        )}
        {query.data && query.data.total > 0 && (
          <>
            <div className="table-scroll" tabIndex={0} role="region" aria-label={queue ? "Queue tickets" : "Appointments"}>
              <table className="identity-table scheduling-table">
                <thead><tr>
                  <th scope="col">{queue ? "Ticket" : "Time"}</th><th scope="col">Patient</th><th scope="col">Department</th>
                  <th scope="col">{queue ? "Checked in" : "Clinician"}</th><th scope="col">Status</th><th scope="col">Actions</th>
                </tr></thead>
                <tbody>
                  {query.data.appointments?.map((record) => {
                    const actions = appointmentChoices(record, user, today);
                    return <tr key={record.id}>
                      <td className="scheduling-time">{time(record.startAt)}–{time(record.endAt)}</td>
                      <td>{record.firstName} {record.lastName}<small className="identity-table-detail">{record.mrn}</small></td>
                      <td>{record.departmentName}</td><td>{record.staffName ?? "Department booking"}</td>
                      <td><span className={`pill scheduling-status ${record.status}`}>{appointmentStatus[record.status]}</span></td>
                      <td>{actions.length > 0 && <button type="button" className="secondary-action"
                        aria-label={`Manage appointment for ${record.firstName} ${record.lastName}`}
                        onClick={() => setSelection({ kind: "appointment", record, actions })}>Manage</button>}</td>
                    </tr>;
                  })}
                  {query.data.tickets?.map((record) => {
                    const actions = queueChoices(record, user);
                    return <tr key={record.id}>
                      <td className="scheduling-time"><strong>{record.number}</strong></td>
                      <td>{record.firstName} {record.lastName}<small className="identity-table-detail">{record.mrn}</small></td>
                      <td>{record.departmentName}</td><td className="scheduling-time">{time(record.createdAt)}</td>
                      <td><span className={`pill scheduling-status ${record.status}`}>{queueStatus[record.status]}</span></td>
                      <td><div className="table-actions">{actions.length > 0 && <button type="button" className="secondary-action"
                        aria-label={`Manage ticket ${record.number} for ${record.firstName} ${record.lastName}`}
                        onClick={() => setSelection({ kind: "ticket", record, actions })}>Manage</button>}
                        {canChart && <Link className="text-link" to={ehrVisitPath(record.visitId)}
                          aria-label={`Open chart for ${record.firstName} ${record.lastName}`}>Open chart</Link>}
                      </div></td>
                    </tr>;
                  })}
                </tbody>
              </table>
            </div>
            <Pagination page={page} total={query.data.total} onPageChange={(next) => { setPage(next); setSelection(null); }} />
          </>
        )}
      </section>
      {selection && <RecordAction key={`${selection.record.id}:${selection.record.version}`} selection={selection}
        options={options} timezone={user.facility.timezone} today={today} onDone={refresh} onClose={() => setSelection(null)} />}
    </div>
  );
}

export function Scheduling({ user }: { user: SessionUser }) {
  const scope = [...schedulingKey, user.facility.id, user.id] as const;
  const query = useQuery({
    queryKey: [...scope, "options"],
    queryFn: ({ signal }) => requestApi<SchedulingOptions>("scheduling/options", { signal }),
    gcTime: 0,
  });

  return (
    <div className="page-stack">
      <Link className="back-link" to="/"><ArrowLeft size={16} aria-hidden="true" /> Dashboard</Link>
      <div className="page-header">
        <div><p className="eyebrow">Front office</p><h1>Appointments & queues</h1></div>
      </div>
      <nav className="view-nav" aria-label="Appointments and queues">
        <NavLink end to={schedulingPath}>Appointments</NavLink>
        <NavLink to={`${schedulingPath}/queues`}>Service queues</NavLink>
      </nav>
      {query.isPending && <p role="status">Loading departments and clinicians…</p>}
      {query.isError && <div className="panel identity-panel">
        <p role="alert" className="form-error">{requestError(query.error)}</p>
        <div><button type="button" className="secondary-action" onClick={() => void query.refetch()}>Retry</button></div>
      </div>}
      {query.data && <Routes>
        <Route index element={<SchedulingBoard key="appointments" user={user} scope={scope} options={query.data} />} />
        <Route path="queues" element={<SchedulingBoard key="queue" user={user} scope={scope} options={query.data} queue />} />
        <Route path="book" element={canManageBookings(user)
          ? <SchedulingIntake key="book" user={user} scope={scope} options={query.data} />
          : <WorkspaceUnavailable />} />
        <Route path="walk-in" element={canManageBookings(user)
          ? <SchedulingIntake key="walk-in" user={user} scope={scope} options={query.data} walkIn />
          : <WorkspaceUnavailable />} />
        <Route path="*" element={<Navigate to={schedulingPath} replace />} />
      </Routes>}
    </div>
  );
}
