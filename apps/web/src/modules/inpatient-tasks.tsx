import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, Route, Routes, useParams } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import { ehrDateTime, ehrFormText } from "../lib/ehr";
import { admissionPath, inpatientKey, taskPriorities, tasksPath } from "../lib/inpatient";
import type { Admission, CareTask, WardScope } from "../lib/inpatient";
import type { SessionUser } from "../lib/identity";
import { InpatientAction, PlacementStatus, StaffPicker, useWardStaff } from "./inpatient-actions";
import { WorkspaceUnavailable } from "./module-workspace";

const isActive = (task: CareTask) => ["assigned","in_progress"].includes(task.status);
const eventLabels: Record<string,string> = { created: "Created", started: "Started", completed: "Completed", cancelled: "Cancelled", reassigned: "Reassigned" };

export function TasksWorkspace({ user }: { user: SessionUser }) {
  const scope = [...inpatientKey, user.facility.id, user.id];
  return <Routes>
    <Route index element={<div className="page-stack">
      <header className="page-header"><h1>My care tasks</h1></header><TaskList scope={scope} user={user} />
    </div>} />
    <Route path=":taskId" element={<TaskRoute scope={scope} user={user} />} />
    <Route path="*" element={<WorkspaceUnavailable />} />
  </Routes>;
}

export function AdmissionTasks({ stay, scope, user }: { stay: Admission; scope: WardScope; user: SessionUser }) {
  return <TaskList scope={scope} user={user} stay={stay} />;
}

function TaskList({ scope, user, stay }: { scope: WardScope; user: SessionUser; stay?: Admission }) {
  const [status, setStatus] = useState("active");
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState("");
  const params = new URLSearchParams({ status, page: String(page) });
  if (stay) params.set("admissionId", stay.id);
  const result = useQuery({
    queryKey: [...scope, "tasks", stay?.id, status, page], gcTime: 0,
    queryFn: ({ signal }) => requestApi<{ items: CareTask[]; total: number }>(`tasks?${params}`, { signal }),
  });
  const staff = useWardStaff(scope, Boolean(stay && !stay.dischargedAt));
  return <section className="panel identity-panel inpatient-stack">
    <div className="panel-header"><h2>{stay ? "Admission care tasks" : "Assigned to me"}</h2>
      <button className="secondary-action" type="button" disabled={result.isFetching} onClick={() => void result.refetch()}>Refresh</button>
    </div>
    {stay && !stay.dischargedAt && <InpatientAction label="New care task" submit="Create task" api={`tasks/admissions/${stay.id}`}
      disabled={!staff.data?.staff.length} body={(form) => ({
        title: ehrFormText(form, "title"), assigneeId: ehrFormText(form, "staff"), priority: ehrFormText(form, "priority"),
        due: ehrFormText(form, "due") || null,
      })} onSaved={() => { setNotice("Care task created."); setStatus("active"); setPage(1); }}>
      <label>Task<input name="title" required maxLength={160} /></label>
      <StaffPicker staff={staff.data?.staff ?? []} label="Task owner" selected={stay.ownerActive ? stay.ownerId ?? user.id : user.id} />
      <div className="inpatient-grid">
        <label>Priority<select name="priority" defaultValue="routine"><option value="routine">Routine</option>
          <option value="priority">Priority</option><option value="urgent">Urgent</option></select></label>
        <label>Due time ({user.facility.timezone})<input name="due" type="datetime-local" /></label>
      </div>
    </InpatientAction>}
    {notice && <p role="status" className="form-success">{notice}</p>}
    {staff.isError && <p role="alert" className="form-error">{requestError(staff.error)}</p>}
    <label className="inpatient-filter">Task status<select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
      <option value="active">Active</option><option value="ended">Ended</option><option value="all">All</option>
    </select></label>
    {result.isPending && <p role="status">Loading care tasks…</p>}
    {result.isError && <p role="alert" className="form-error">{requestError(result.error)}</p>}
    {result.data && !result.isError && <>
      {result.data.items.length > 0 ? <div className="table-scroll" tabIndex={0} role="region" aria-label="Care tasks">
        <table className="identity-table"><thead><tr><th scope="col">Task</th><th scope="col">Owner</th><th scope="col">Priority</th>
          <th scope="col">Due</th><th scope="col">Status</th></tr></thead><tbody>
          {result.data.items.map((task) => <tr key={task.id}>
            <td><Link className="back-link" to={`${tasksPath}/${task.id}`}>{task.title}</Link>
              {!stay && <small className="identity-table-detail">{task.patientName} · {task.mrn}</small>}</td>
            <td>{task.assignee}</td><td>{taskPriorities[task.priority]}</td>
            <td>{task.dueAt ? ehrDateTime(task.dueAt, user.facility.timezone) : "—"}
              {task.dueAt && isActive(task) && Date.parse(task.dueAt) < Date.now() && <small className="identity-table-detail">Overdue</small>}</td>
            <td><PlacementStatus status={task.status} /></td>
          </tr>)}
        </tbody></table>
      </div> : <p>No care tasks match this view.</p>}
      <Pagination page={page} total={result.data.total} onPageChange={setPage} />
    </>}
  </section>;
}

function TaskRoute({ scope, user }: { scope: WardScope; user: SessionUser }) {
  const { taskId } = useParams();
  return taskId ? <TaskDetail key={taskId} id={taskId} scope={scope} user={user} /> : <WorkspaceUnavailable />;
}

function TaskDetail({ id, scope, user }: { id: string; scope: WardScope; user: SessionUser }) {
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState("");
  const api = `tasks/${id}`;
  const detail = useQuery({
    queryKey: [...scope, "task", id, page], gcTime: 0,
    queryFn: ({ signal }) => requestApi<{ task: CareTask; events: {
      id: string; action: string; note: string | null; actor: string; previousOwner: string | null; newOwner: string | null; recordedAt: string;
    }[]; total: number }>(`${api}?page=${page}`, { signal }),
  });
  const task = detail.data?.task;
  const owner = user.id === task?.assigneeId;
  const canManage = owner || user.id === task?.creatorId;
  const staff = useWardStaff(scope, Boolean(task && isActive(task) && canManage));
  return <div className="page-stack">
    <Link className="back-link" to={tasksPath}>Back to my care tasks</Link>
    {detail.isPending && <p role="status">Loading care task…</p>}
    {detail.isError && <p role="alert" className="form-error">{requestError(detail.error)}</p>}
    {detail.data && !detail.isError && task && <>
      <section className="panel identity-panel inpatient-stack">
        <div className="panel-header"><h1>{task.title}</h1><PlacementStatus status={task.status} />
          <button className="secondary-action" type="button" disabled={detail.isFetching} onClick={() => void detail.refetch()}>Refresh</button></div>
        <Link className="back-link" to={admissionPath(task.admissionId)}>{task.patientName} · {task.mrn} · {task.visitNumber}</Link>
        <dl className="inpatient-grid inpatient-facts">
          <div><dt>Owner</dt><dd>{task.assignee}</dd></div><div><dt>Created by</dt><dd>{task.creator}</dd></div>
          <div><dt>Priority</dt><dd>{taskPriorities[task.priority]}</dd></div>
          <div><dt>Due</dt><dd>{task.dueAt ? ehrDateTime(task.dueAt, user.facility.timezone) : "Unscheduled"}</dd></div>
        </dl>
        {notice && <p role="status" className="form-success">{notice}</p>}
        {staff.isError && <p role="alert" className="form-error">{requestError(staff.error)}</p>}
        {isActive(task) && canManage && <div className="inpatient-actions">
          {(["start","complete","assign","cancel"] as const)
            .filter((action) => action === "start" ? owner && task.status === "assigned" : action !== "complete" || owner)
            .map((action) => {
              const label = { start:"Start task",complete:"Complete task",assign:"Change task owner",cancel:"Cancel task" }[action];
              const choices = staff.data?.staff.filter((choice) => choice.id !== task.assigneeId) ?? [];
              return <InpatientAction key={`${action}-${task.revision}`} label={label} api={api} method="PATCH"
                disabled={action === "assign" && !choices.length}
                body={(form) => ({ action, revision: task.revision, note: ehrFormText(form, "note") || null,
                  ...(action === "assign" ? { assigneeId: ehrFormText(form, "staff") } : {}) })}
                onSaved={() => { setNotice("Task updated."); setPage(1); }}>
                {action === "assign" && <StaffPicker staff={choices} label="New task owner" />}
                {action !== "start" && <label>{action === "cancel" ? "Cancellation reason" : "Update (optional)"}
                  <textarea name="note" maxLength={1000} required={action === "cancel"} />
                </label>}
              </InpatientAction>;
            })}
        </div>}
      </section>
      <section className="panel identity-panel inpatient-stack">
        <h2>Task history</h2>
        {detail.data.events.map((event) => <article key={event.id} className="inpatient-record">
          <h3>{eventLabels[event.action]}</h3><p>{event.actor} · {ehrDateTime(event.recordedAt, user.facility.timezone)}</p>
          {event.previousOwner && <p>Previous owner · {event.previousOwner}</p>}
          {event.newOwner && <p>Assigned to · {event.newOwner}</p>}
          {event.note && <p className="inpatient-narrative">{event.note}</p>}
        </article>)}
        <Pagination page={page} total={detail.data.total} onPageChange={setPage} />
      </section>
    </>}
  </div>;
}
