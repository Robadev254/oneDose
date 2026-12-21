import { facilityDefaults } from "@onedose/shared";
import type { DemoPortalSnapshot } from "@onedose/shared";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { ApiError, requestApi, requestError } from "../lib/api";
import { ehrDateTime } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import { WorkspaceUnavailable } from "./module-workspace";

export const demoPortalKey = ["demo-portal"] as const;
export const demoPortalRoute = "/modules/portal/preview";

export function useDemoPortal(user: SessionUser) {
  return useQuery({
    queryKey: [...demoPortalKey, user.facility.id, user.id],
    enabled: user.role === "admin" && user.permissions.includes("admin"),
    queryFn: async ({ signal }) => {
      try {
        return await requestApi<{ snapshot: DemoPortalSnapshot | null }>("portal/preview", { signal });
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return { snapshot: null };
        throw error;
      }
    },
    staleTime: Infinity,
    retry: false,
  });
}

const views = { appointments: "Appointments", results: "Released results", invoices: "Invoices", account: "Account and access" };

export function DemoPortal({ user }: { user: SessionUser }) {
  const preview = useDemoPortal(user);
  const [params] = useSearchParams();
  const requested = params.get("view") ?? "appointments";
  const view = Object.hasOwn(views, requested) ? requested as keyof typeof views : "appointments";
  if (preview.isPending) return <p role="status">Loading patient portal preview…</p>;
  if (preview.isError) return <p role="alert" className="form-error">{requestError(preview.error)}</p>;
  const data = preview.data.snapshot;
  if (!data) return <WorkspaceUnavailable />;
  const date = (value: string) => ehrDateTime(value, user.facility.timezone);

  return <div className="page-stack">
    <header className="page-header"><div>
      <h1>Patient Portal preview</h1>
      <p className="page-subtitle">Fictional patient · {data.patient.name}</p>
    </div></header>
    <nav className="view-nav" aria-label="Patient Portal views">
      {Object.entries(views).map(([key, label]) =>
        <Link key={key} to={`?view=${key}`} aria-current={view === key ? "page" : undefined}>{label}</Link>)}
    </nav>
    <section className="panel identity-panel support-stack">
      <h2>{views[view]}</h2>
      {view === "appointments" && data.appointments.map((appointment) =>
        <article className="support-update" key={appointment.startsAt}>
          <h3>{appointment.department}</h3>
          <p>{date(appointment.startsAt)} · {appointment.status}</p>
        </article>)}
      {view === "results" && data.results.map((result) =>
        <article className="support-update" key={result.title}>
          <h3>{result.title}</h3><p>{date(result.releasedAt)}</p><p>{result.summary}</p>
        </article>)}
      {view === "invoices" && data.invoices.map((invoice) => {
        const money = new Intl.NumberFormat(facilityDefaults.locale, { style: "currency", currency: invoice.currency });
        return <article className="support-update" key={invoice.reference}>
          <h3>{invoice.reference}</h3><p>{invoice.status}</p>
          <dl className="registration-data">
            <div><dt>Invoice total</dt><dd>{money.format(invoice.total)}</dd></div>
            <div><dt>Paid</dt><dd>{money.format(invoice.paid)}</dd></div>
            <div><dt>Balance</dt><dd>{money.format(invoice.total - invoice.paid)}</dd></div>
          </dl>
        </article>;
      })}
      {view === "account" && <dl className="registration-data">
        <div><dt>Patient name</dt><dd>{data.patient.name}</dd></div>
        <div><dt>Patient number</dt><dd>{data.patient.reference}</dd></div>
        <div><dt>Email</dt><dd>{data.patient.email}</dd></div>
        <div><dt>Access</dt><dd>Read-only staff preview</dd></div>
      </dl>}
    </section>
  </div>;
}
