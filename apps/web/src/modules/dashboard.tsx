import { Activity, ArrowRight, CalendarDays, CircleDollarSign, DoorOpen, Users } from "lucide-react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { facilityDefaults } from "@onedose/shared";
import { moduleIcons } from "../components/module-icons";
import { requestApi, requestError } from "../lib/api";
import { visibleModules } from "../lib/identity";
import type { SessionUser } from "../lib/identity";
import { schedulingPath } from "../lib/scheduling";

interface DashboardSummary {
  operations: {
    arrivals: number;
    booked: number;
    flow: { day: string; count: number }[];
    queues: { departmentId: string; name: string; count: number; oldestTicketAt: string }[];
  } | null;
  beds: { total: number; occupied: number } | null;
  collections: { currency: string; amount: string }[] | null;
}

const number = new Intl.NumberFormat(facilityDefaults.locale);
const weekday = new Intl.DateTimeFormat(facilityDefaults.locale, { weekday: "short", timeZone: "UTC" });
const duration = new Intl.NumberFormat(facilityDefaults.locale, { style: "unit", unit: "minute" });

export function Dashboard({ user }: { user: SessionUser }) {
  const catalogue = visibleModules(user);
  const canOpenQueues = catalogue.some(({ id }) => id === "scheduling");
  const summary = useQuery({
    queryKey: ["dashboard", user.facility.id, user.id],
    queryFn: ({ signal }) => requestApi<DashboardSummary>("dashboard/summary", { signal }),
    refetchInterval: 30_000,
    gcTime: 0,
  });
  const { operations, beds, collections } = summary.data ?? {};
  const metrics = [];
  if (operations) {
    metrics.push(
      { label: "Arrivals today", value: number.format(operations.arrivals), detail: "Visits opened", icon: Users, color: "teal" },
      { label: "Bookings remaining today", value: number.format(operations.booked), detail: "Awaiting check-in", icon: CalendarDays, color: "blue" },
    );
  }
  if (beds) metrics.push({ label: "Beds in use", value: `${number.format(beds.occupied)} of ${number.format(beds.total)}`, detail: "Occupied beds", icon: DoorOpen, color: "coral" });
  if (collections) metrics.push({
    label: "Collections today",
    value: collections.map(({ currency, amount }) => new Intl.NumberFormat(facilityDefaults.locale, { style: "currency", currency }).format(Number(amount))).join(" · ") || "0",
    detail: "Settled payments", icon: CircleDollarSign, color: "mint",
  });
  const peakArrivals = Math.max(1, ...(operations?.flow.map(({ count }) => count) ?? []));
  const peakQueue = Math.max(1, ...(operations?.queues.map(({ count }) => count) ?? []));

  return (
    <div className="page-stack">
      <div className="page-header">
        <div>
          <h1>Dashboard</h1>
          <p className="page-subtitle">{user.facility.name}</p>
        </div>
      </div>
      {summary.isPending && <p role="status">Loading facility activity…</p>}
      {summary.isError && <p role="alert" className="form-error">{requestError(summary.error)}</p>}
      {metrics.length > 0 && <section className="metric-grid" aria-label="Facility activity">
        {metrics.map(({ label, value, detail, icon: Icon, color }) => (
          <div className="metric-card" key={label}>
            <span className={`metric-icon ${color}`}><Icon size={19} strokeWidth={1.75} aria-hidden="true" /></span>
            <dl><dt>{label}</dt><dd>{value}</dd></dl>
            <span className="metric-detail">{detail}</span>
          </div>
        ))}
      </section>}
      {operations && <div className="dashboard-grid">
        <section className="panel" aria-labelledby="patient-flow">
          <div className="panel-header">
            <div><h2 id="patient-flow">Patient flow</h2><p>Visits opened over the past seven days</p></div>
            <Activity size={19} strokeWidth={1.6} aria-hidden="true" />
          </div>
          <ol className="patient-flow">
            {operations.flow.map(({ day, count }) => (
              <li key={day}>
                <span className="flow-count">{number.format(count)}</span>
                <div className="flow-bar" aria-hidden="true" style={{ height: `${count / peakArrivals * 100}px` }} />
                <time dateTime={day}>{weekday.format(new Date(day))}</time>
              </li>
            ))}
          </ol>
        </section>
        <section className="panel" aria-labelledby="department-queues">
          <div className="panel-header"><div><h2 id="department-queues">Department queues</h2><p>Waiting tickets today</p></div></div>
          {operations.queues.length === 0 ? <p>No patients are waiting.</p> : <ul className="queue-bars">
            {operations.queues.map(({ departmentId, name, count, oldestTicketAt }) => (
              <li key={departmentId}>
                <div>
                  {canOpenQueues
                    ? <Link className="text-link" to={`${schedulingPath}/queues?departmentId=${encodeURIComponent(departmentId)}`}>{name}</Link>
                    : <span>{name}</span>}
                  <strong>{number.format(count)}</strong>
                </div>
                <div className="queue-track" aria-hidden="true">
                  <span className="teal" style={{ width: `${count / peakQueue * 100}%` }} />
                </div>
                <p className="queue-age">Oldest ticket {duration.format(Math.max(0, Math.floor((summary.dataUpdatedAt - Date.parse(oldestTicketAt)) / 60_000)))}</p>
              </li>
            ))}
          </ul>}
        </section>
      </div>}
      <section aria-labelledby="module-directory">
        <div className="section-header"><h2 id="module-directory">Workspaces</h2><span>{catalogue.length} available for your role</span></div>
        <div className="module-grid">
          {catalogue.map((module) => {
            const Icon = moduleIcons[module.id];
            return (
              <Link className="module-card" key={module.id} to={`/modules/${module.id}`}>
                <span className="metric-icon teal"><Icon size={19} aria-hidden="true" /></span>
                <div><strong>{module.title}</strong><small>{module.views[0]}</small></div>
                <ArrowRight className="module-arrow" size={17} aria-hidden="true" />
              </Link>
            );
          })}
        </div>
      </section>
    </div>
  );
}
