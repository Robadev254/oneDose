import { canTriageTechnicalIssue, techAreas } from "@onedose/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { ApiError, commandFor, requestApi, requestError } from "../lib/api";
import { ehrDateTime, ehrFormText } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import { techArea, techKey, techReference, techRoute, techServicesRoute, techTicketsRoute, ticketActions, ticketApi, ticketImpacts, ticketStatuses } from "../lib/tech-services";
import type { TechFailure, TechTicket, TechTicketDetails, TicketAction } from "../lib/tech-services";
import { WorkspaceUnavailable } from "./module-workspace";
import { SupportHome, SupportServices } from "./support-portal";
import "./tech-services.css";

const scopeLabels = { mine: "My reports", queue: "Facility queue", assigned: "Assigned to me" };
const historyActions: Record<TicketAction, string> = {
  claim: "Claimed ticket", release: "Returned to queue", comment: "Added an update",
  resolve: "Recorded resolution", close: "Closed ticket", reopen: "Reopened ticket",
};

type Scope = readonly string[];
type Command = ReturnType<typeof commandFor>;

function isUnclaimed(ticket: TechTicket) {
  return ticket.status === "open" && ticket.assigneeId === null;
}

function TicketStatus({ ticket, pulse }: { ticket: TechTicket; pulse: boolean }) {
  if (isUnclaimed(ticket)) {
    return <span className={`pill support-unclaimed-status${pulse ? " support-pulse-status" : ""}`}>Unclaimed</span>;
  }
  const tone = ticket.status === "resolved" || ticket.status === "closed" ? "status-active" : "neutral";
  return <span className={`pill ${tone}`}>{ticketStatuses[ticket.status]}</span>;
}

function TicketAssignee({ ticket, pulse }: { ticket: TechTicket; pulse: boolean }) {
  return pulse
    ? <span className="support-pulse-assignee">Unassigned</span>
    : (ticket.assignee ?? "Unassigned");
}

export function TechWorkspace({ user }: { user: SessionUser }) {
  const scope = [...techKey, user.facility.id, user.id];
  const canTriage = canTriageTechnicalIssue(user.role, user.permissions);
  const location = useLocation();
  const [params] = useSearchParams();
  const requestedStatus = params.get("status");
  const status = requestedStatus === "unclaimed" ? "unclaimed" : requestedStatus === "active" || canTriage ? "active" : "all";
  return <Routes>
    <Route index element={requestedStatus
      ? <Navigate replace to={`${techTicketsRoute}${location.search}`} />
      : <SupportHome canTriage={canTriage} />} />
    <Route path="services" element={<SupportServices canTriage={canTriage} />} />
    <Route path="tickets" element={<Worklist key={location.key} scope={scope} user={user} canTriage={canTriage} initialStatus={status} />} />
    <Route path="new" element={<ReportIssue />} />
    <Route path="tickets/:ticketId" element={<TicketRoute scope={scope} user={user} canTriage={canTriage} />} />
    <Route path="*" element={<WorkspaceUnavailable />} />
  </Routes>;
}

function Worklist({ scope, user, canTriage, initialStatus }: { scope: Scope; user: SessionUser; canTriage: boolean; initialStatus: string }) {
  const [mode, setMode] = useState<keyof typeof scopeLabels>(canTriage ? "queue" : "mine");
  const [status, setStatus] = useState(initialStatus);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ scope: mode, status, query: search, page: String(page) });
  const result = useQuery({
    queryKey: [...scope, "list", mode, status, search, page],
    queryFn: ({ signal }) => requestApi<{ tickets: TechTicket[]; total: number }>(`${ticketApi}?${params}`, { signal }),
    gcTime: 0,
  });
  const pulsingTicketId = result.data?.tickets.find(isUnclaimed)?.id;
  function onSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = ehrFormText(new FormData(event.currentTarget), "query");
    if (search === value && page === 1) void result.refetch();
    setSearch(value);
    setPage(1);
  }

  return <div className="page-stack">
    <Link className="back-link" to={techRoute}>Back to ICT Support</Link>
    <header className="page-header"><h1>Support tickets</h1><Link to={techServicesRoute} className="primary-link">Create now</Link></header>
    <section className="panel identity-panel support-stack">
      <div className="panel-header"><h2>{scopeLabels[mode]}</h2>
        <button type="button" className="secondary-action" disabled={result.isFetching} onClick={() => void result.refetch()}>Refresh</button></div>
      <form className="identity-form support-filters" onSubmit={onSearch}>
        <label>Find a ticket<input name="query" type="search" maxLength={120} placeholder="Ticket number, summary or error reference" /></label>
        {canTriage && <label>Ticket view<select value={mode} onChange={(event) => { setMode(event.currentTarget.value as keyof typeof scopeLabels); setPage(1); }}>
          {Object.entries(scopeLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select></label>}
        <label>Status<select value={status} onChange={(event) => { setStatus(event.currentTarget.value); setPage(1); }}>
          <option value="active">Active</option><option value="all">All statuses</option>
          <option value="unclaimed">Unclaimed</option>
          {Object.entries(ticketStatuses).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select></label>
        <button type="submit" className="primary-link">Search</button>
      </form>
      {result.isPending && <p role="status">Loading tickets…</p>}
      {result.isError && <p role="alert" className="form-error">{requestError(result.error)}</p>}
      {!result.isError && result.data?.tickets.length === 0 && <p>No tickets match these filters.</p>}
      {!result.isError && result.data && result.data.tickets.length > 0 && <div className="table-scroll" tabIndex={0} role="region" aria-label="Support tickets">
        <table className="identity-table">
          <thead><tr><th scope="col">Ticket</th><th scope="col">Impact</th><th scope="col">Status</th><th scope="col">Assigned to</th><th scope="col">Updated</th></tr></thead>
          <tbody>{result.data.tickets.map((ticket) => <tr key={ticket.id}>
            <td><Link className="back-link" to={`${techTicketsRoute}/${ticket.id}`}>{ticket.title}</Link>
              <small className="identity-table-detail">{ticket.reference} · {techAreas[ticket.area]}{canTriage && ` · ${ticket.reporter}`}</small></td>
            <td>{ticketImpacts[ticket.impact]}</td><td><TicketStatus ticket={ticket} pulse={ticket.id === pulsingTicketId} /></td>
            <td><TicketAssignee ticket={ticket} pulse={ticket.id === pulsingTicketId} /></td>
            <td>{ehrDateTime(ticket.updatedAt, user.facility.timezone)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {result.data && <Pagination page={page} total={result.data.total} onPageChange={setPage} />}
    </section>
  </div>;
}

function ReportIssue() {
  const location = useLocation();
  const [params] = useSearchParams();
  const issue = location.state as Partial<TechFailure> | null;
  return <ReportForm key={location.key} issue={issue} selectedArea={params.get("area")} />;
}

function ReportForm({ issue, selectedArea }: { issue: Partial<TechFailure> | null; selectedArea: string | null }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const command = useRef<Command | null>(null);
  const mutation = useMutation({
    mutationFn: (fields: object) => {
      command.current = commandFor(command.current, fields);
      return requestApi<{ id: string }>(ticketApi, { method: "POST", body: { ...fields, requestId: command.current.commandId } });
    },
    onSuccess: ({ id }) => {
      void client.invalidateQueries({ queryKey: techKey });
      navigate(`${techTicketsRoute}/${id}`, { replace: true, state: { reported: true } });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    mutation.mutate({
      title: ehrFormText(form, "title"), area: ehrFormText(form, "area"), impact: ehrFormText(form, "impact"),
      description: ehrFormText(form, "description"), errorReference: ehrFormText(form, "errorReference") || null,
    });
  }

  return <div className="page-stack">
    <Link className="back-link" to={techServicesRoute}>Back to support services</Link>
    <header className="page-header"><h1>Report a problem</h1></header>
    <section className="panel identity-panel">
      <form className="identity-form support-stack" onSubmit={submit}>
        <fieldset className="support-fields" disabled={mutation.isPending}>
          <label>Summary<input name="title" required maxLength={120} /></label>
          <div className="support-grid">
            <label>Affected area<select name="area" defaultValue={techArea(selectedArea ?? issue?.area ?? "")}>
              {Object.entries(techAreas).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></label>
            <label>Impact<select name="impact" defaultValue="routine">
              {Object.entries(ticketImpacts).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></label>
          </div>
          <label>What happened?
            <textarea name="description" maxLength={1500} rows={5} required aria-describedby="support-privacy" />
          </label>
          <p className="ehr-help" id="support-privacy">Describe the steps, what you expected and what happened. Leave out patient identifiers, passwords and access tokens.</p>
          <label>Error reference (optional)<input name="errorReference" maxLength={36} spellCheck={false} autoComplete="off"
            defaultValue={techReference(issue?.reference ?? null) ?? ""} /></label>
          <div className="support-actions">
            <button className="primary-link" type="submit">{mutation.isPending ? "Submitting…" : "Submit report"}</button>
            <Link className="secondary-action" to={techServicesRoute}>Cancel</Link>
          </div>
        </fieldset>
        {mutation.isError && <p role="alert" className="form-error">{requestError(mutation.error)}</p>}
        {mutation.error instanceof ApiError && (mutation.error.status === 0 || mutation.error.status >= 500) &&
          <p>Keep this page open and retry when service returns. Contact your facility’s Tech Services desk if OneDose is unavailable.</p>}
      </form>
    </section>
  </div>;
}

function TicketRoute({ scope, user, canTriage }: { scope: Scope; user: SessionUser; canTriage: boolean }) {
  const { ticketId } = useParams();
  return ticketId ? <TicketDetail key={ticketId} ticketId={ticketId} scope={scope} user={user} canTriage={canTriage} /> : <WorkspaceUnavailable />;
}

function allowedActions(ticket: TechTicket, user: SessionUser, canTriage: boolean): TicketAction[] {
  const actions: TicketAction[] = [];
  if (canTriage && ticket.status === "open") actions.push("claim");
  if (canTriage && ticket.status === "in_progress") {
    if (ticket.assigneeId === user.id) actions.push("resolve");
    actions.push("release");
  }
  if (ticket.status === "resolved") actions.push("close", "reopen");
  if (ticket.status === "closed") actions.push("reopen");
  else actions.push("comment");
  return actions;
}

function TicketDetail({ ticketId, scope, user, canTriage }: {
  ticketId: string; scope: Scope; user: SessionUser; canTriage: boolean;
}) {
  const location = useLocation();
  const [notice, setNotice] = useState(location.state?.reported ? "Report submitted." : "");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<{ action: TicketAction; revision: number } | null>(null);
  const detail = useQuery({
    queryKey: [...scope, "ticket", ticketId, page],
    queryFn: ({ signal }) => requestApi<TechTicketDetails>(`${ticketApi}/${ticketId}?page=${page}`, { signal }),
    gcTime: 0,
  });
  const { ticket, events, total } = detail.data ?? {};
  const pulse = Boolean(ticket && isUnclaimed(ticket));
  const formatTime = (time: string) => ehrDateTime(time, user.facility.timezone);

  return <div className="page-stack">
    <Link className="back-link" to={techTicketsRoute}>Back to support tickets</Link>
    {detail.isPending && <p role="status">Loading ticket…</p>}
    {detail.isError && <p role="alert" className="form-error">{requestError(detail.error)}</p>}
    {!detail.isError && ticket && <>
      <section className="panel identity-panel support-stack">
        <header className="panel-header"><div><p className="ehr-help">{ticket.reference}</p><h1>{ticket.title}</h1></div>
          <TicketStatus ticket={ticket} pulse={pulse} />
          <button type="button" className="secondary-action" disabled={detail.isFetching} onClick={() => void detail.refetch()}>Refresh</button>
        </header>
        <dl className="support-grid support-facts">
          <div><dt>Affected area</dt><dd>{techAreas[ticket.area]}</dd></div>
          <div><dt>Impact</dt><dd>{ticketImpacts[ticket.impact]}</dd></div>
          <div><dt>Reported by</dt><dd>{ticket.reporter} · {formatTime(ticket.createdAt)}</dd></div>
          <div><dt>Assigned to</dt><dd><TicketAssignee ticket={ticket} pulse={pulse} /></dd></div>
        </dl>
        <p className="support-text">{ticket.description}</p>
        {ticket.errorReference && <p>Error reference <span className="support-reference">{ticket.errorReference}</span></p>}
        {notice && <p role="status" className="form-success">{notice}</p>}
        {editing ? <UpdateTicket ticketId={ticketId} editing={editing} onCancel={() => setEditing(null)} onSaved={(message) => {
          setNotice(message); setEditing(null); setPage(1);
        }} /> : <div className="support-actions">
          {allowedActions(ticket, user, canTriage).map((action) => <button key={action} type="button" className="secondary-action"
            onClick={() => { setNotice(""); setEditing({ action, revision: ticket.revision }); }}>{ticketActions[action]}</button>)}
        </div>}
      </section>
      <section className="panel identity-panel support-stack">
        <h2>Ticket history</h2>
        {!events?.length && <p>No updates yet.</p>}
        {events?.map((event) => <article key={event.id} className="support-update">
          <h3>{historyActions[event.action]}</h3>
          <p className="ehr-help">{event.actor} · {formatTime(event.recordedAt)}</p>
          {event.message && <p className="support-text">{event.message}</p>}
        </article>)}
        <Pagination page={page} total={total ?? 0} onPageChange={setPage} />
      </section>
    </>}
  </div>;
}

function UpdateTicket({ ticketId, editing, onCancel, onSaved }: {
  ticketId: string; editing: { action: TicketAction; revision: number }; onCancel: () => void;
  onSaved: (notice: string) => void;
}) {
  const client = useQueryClient();
  const command = useRef<Command | null>(null);
  const { action, revision } = editing;
  const requiresMessage = ["comment", "resolve", "reopen"].includes(action);
  const mutation = useMutation({
    mutationFn: (message: string | null) => {
      const fields = { action, revision, message };
      command.current = commandFor(command.current, fields);
      return requestApi(`${ticketApi}/${ticketId}`, { method: "PATCH", body: { ...fields, commandId: command.current.commandId } });
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: techKey });
      onSaved("Ticket updated.");
    },
  });
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    mutation.mutate(ehrFormText(new FormData(event.currentTarget), "message") || null);
  }
  return <form className="identity-form support-stack" aria-label={ticketActions[action]} onSubmit={save}>
    <fieldset className="support-fields" disabled={mutation.isPending}>
      <legend>{ticketActions[action]}</legend>
      {requiresMessage && <label>{action === "resolve" ? "Resolution" : action === "reopen" ? "Reason for reopening" : "Update"}
        <textarea name="message" rows={4} maxLength={1500} required aria-describedby="support-update-privacy" />
      </label>}
      {requiresMessage && <p className="ehr-help" id="support-update-privacy">Keep patient and account secrets out of ticket updates.</p>}
      <div className="support-actions">
        <button type="submit" className="primary-link">{mutation.isPending ? "Saving…" : ticketActions[action]}</button>
        <button type="button" className="secondary-action" onClick={onCancel}>Cancel</button>
      </div>
    </fieldset>
    {mutation.isError && <p role="alert" className="form-error">{requestError(mutation.error)}</p>}
    {mutation.error instanceof ApiError && mutation.error.status === 409 &&
      <button type="button" className="secondary-action" onClick={() => { void client.invalidateQueries({ queryKey: techKey }); onCancel(); }}>Reload current ticket</button>}
  </form>;
}
