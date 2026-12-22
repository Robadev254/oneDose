import { notificationChannels, notificationStatuses } from "@onedose/shared";
import type { NotificationLogEntry } from "@onedose/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { useTicketAttention } from "../components/ticket-attention";
import { requestApi, requestError } from "../lib/api";
import { ehrDateTime } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import { techTicketsRoute } from "../lib/tech-services";

export const notificationsKey = ["notifications"] as const;

export function Notifications({ user }: { user: SessionUser }) {
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const support = useTicketAttention(user);
  const params = new URLSearchParams({ page: String(page) });
  if (status) params.set("status", status);
  const delivery = useQuery({
    queryKey: [...notificationsKey, user.facility.id, user.id, status, page],
    queryFn: ({ signal }) => requestApi<{ items: NotificationLogEntry[]; total: number }>(`notifications?${params}`, { signal }),
  });
  return <div className="page-stack">
    <header className="page-header"><h1>Notifications</h1></header>
    <section className="panel identity-panel">
      <div className="panel-header">
        <div>
          <h2>Support alerts</h2>
          {support.data && <p>{support.data.total} unresolved {support.data.total === 1 ? "ticket" : "tickets"} in your queue.</p>}
          {support.isPending && <p role="status">Checking for unresolved tickets…</p>}
          {support.isError && <p role="alert">{requestError(support.error)}</p>}
        </div>
        <Link className="secondary-action" to={`${techTicketsRoute}?status=active`}>Open support queue</Link>
      </div>
    </section>
    <section className="panel identity-panel support-stack">
      <div className="panel-header">
        <h2>Delivery queue</h2>
        <button type="button" className="secondary-action" disabled={delivery.isFetching}
          onClick={() => void delivery.refetch()}>Refresh</button>
      </div>
      <div className="identity-form">
        <label>Delivery status
          <select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
            <option value="">All statuses</option>
            {Object.entries(notificationStatuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      {delivery.isPending && <p role="status">Loading deliveries…</p>}
      {delivery.isError && <p role="alert" className="form-error">{requestError(delivery.error)}</p>}
      {!delivery.isError && delivery.data && <>
        {delivery.data.items.length === 0 ? <p>No deliveries match this status.</p> :
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Notification deliveries">
            <table className="identity-table">
              <thead><tr><th scope="col">Template</th><th scope="col">Channel</th><th scope="col">Status</th><th scope="col">Created</th></tr></thead>
              <tbody>{delivery.data.items.map((entry) => <tr key={entry.id}>
                <td>{entry.template}</td><td>{notificationChannels[entry.channel]}</td>
                <td>{notificationStatuses[entry.status]}</td><td>{ehrDateTime(entry.createdAt, user.facility.timezone)}</td>
              </tr>)}</tbody>
            </table>
          </div>}
        <Pagination page={page} total={delivery.data.total} onPageChange={setPage} />
      </>}
    </section>
  </div>;
}
