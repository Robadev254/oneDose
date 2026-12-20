import { ArrowLeft } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import { identityKey, useRoles } from "../lib/identity";
import type { AuditEntry, Facility, SessionUser } from "../lib/identity";
import { StaffUsers } from "./identity-users";

const views = ["Users", "Roles and permissions", "Facility settings", "Audit history"] as const;

export function Administration({ user, onFacilityChange }: {
  user: SessionUser;
  onFacilityChange: (facility: Facility) => void;
}) {
  const [params] = useSearchParams();
  const view = params.get("view");
  const active = views.find((label) => label === view) ?? views[0];
  const scope = [...identityKey, user.facility.id, user.id];

  return (
    <div className="page-stack">
      <Link className="back-link" to="/"><ArrowLeft size={16} aria-hidden="true" /> Dashboard</Link>
      <div className="page-header">
        <div>
          <p className="eyebrow">System</p>
          <h1>Administration</h1>
          <p className="page-subtitle">Manage staff access and review activity at {user.facility.name}.</p>
        </div>
      </div>
      <nav className="view-nav" aria-label="Administration views">
        {views.map((label) => (
          <Link key={label} to={`?${new URLSearchParams({ view: label })}`} aria-current={label === active ? "page" : undefined}>
            {label}
          </Link>
        ))}
      </nav>
      {active === "Users" && <StaffUsers scope={scope} currentUserId={user.id} />}
      {active === "Roles and permissions" && <RoleCatalogue scope={scope} />}
      {active === "Facility settings" && <FacilitySettings scope={scope} onFacilityChange={onFacilityChange} />}
      {active === "Audit history" && <AuditHistory scope={scope} timezone={user.facility.timezone} />}
    </div>
  );
}

function RoleCatalogue({ scope }: { scope: string[] }) {
  const catalogue = useRoles(scope);

  return (
    <section className="panel identity-panel" aria-labelledby="roles-heading">
      <h2 id="roles-heading">Roles and permissions</h2>
      {catalogue.isPending && <p role="status">Loading roles…</p>}
      {catalogue.isError && <p className="form-error" role="alert">{requestError(catalogue.error)}</p>}
      {catalogue.data && (
        <div className="role-list">
          {catalogue.data.map((role) => (
            <article key={role.code} className="role-card">
              <h3>{role.name}</h3>
              <ul aria-label={`${role.name} permissions`}>
                {role.permissions.map((permission) => <li key={permission} className="pill neutral">{permission}</li>)}
              </ul>
              {role.permissions.length === 0 && <p>No workspace permissions assigned</p>}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function FacilitySettings({ scope, onFacilityChange }: {
  scope: string[];
  onFacilityChange: (facility: Facility) => void;
}) {
  const client = useQueryClient();
  const queryKey = [...scope, "facility"];
  const facility = useQuery({
    queryKey,
    queryFn: ({ signal }) => requestApi<Facility>("identity/facility", { signal }),
  });
  const save = useMutation({
    mutationFn: (body: { name: string; timezone: string }) => requestApi<Facility>("identity/facility", { method: "PATCH", body }),
    onSuccess: (updated) => {
      client.setQueryData(queryKey, updated);
      onFacilityChange(updated);
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    const form = new FormData(event.currentTarget);
    save.mutate({ name: String(form.get("name")).trim(), timezone: String(form.get("timezone")).trim() });
  }

  return (
    <section className="panel identity-panel" aria-labelledby="facility-heading">
      <h2 id="facility-heading">Facility settings</h2>
      {facility.isPending && <p role="status">Loading facility settings…</p>}
      {facility.isError && <p className="form-error" role="alert">{requestError(facility.error)}</p>}
      {facility.data && (
        <form className="identity-form" onSubmit={handleSubmit} onInput={() => { if (!save.isPending) save.reset(); }}>
          <label>Facility name<input name="name" defaultValue={facility.data.name} maxLength={120} required /></label>
          <label>Timezone<input name="timezone" defaultValue={facility.data.timezone} maxLength={100} aria-describedby="timezone-help" required /></label>
          <small id="timezone-help">Use an IANA timezone such as Africa/Nairobi.</small>
          <button type="submit" className="primary-link" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save facility settings"}</button>
          {save.isSuccess && <p role="status" className="form-success">Facility settings saved.</p>}
          {save.isError && <p role="alert" className="form-error">{requestError(save.error)}</p>}
        </form>
      )}
    </section>
  );
}

function AuditHistory({ scope, timezone }: { scope: string[]; timezone: string }) {
  const [params, setParams] = useSearchParams();
  const userId = (params.get("userId") ?? "").trim();
  const patientId = (params.get("patientId") ?? "").trim();
  const requestedPage = Number(params.get("page") ?? 1);
  const page = Number.isInteger(requestedPage) && requestedPage >= 1 ? requestedPage : 1;
  const pattern = "[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}";
  const apiParams = new URLSearchParams({ page: String(page) });
  if (userId) apiParams.set("userId", userId);
  if (patientId) apiParams.set("patientId", patientId);

  const audit = useQuery({
    queryKey: [...scope, "audit", userId, patientId, page],
    queryFn: ({ signal }) =>
      requestApi<{ entries: AuditEntry[]; total: number }>(`identity/audit?${apiParams}`, { signal }),
  });
  const date = new Intl.DateTimeFormat("en-KE", { dateStyle: "medium", timeStyle: "short", timeZone: timezone });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next = new URLSearchParams({ view: "Audit history" });
    for (const name of ["userId", "patientId"]) {
      const value = String(form.get(name)).trim();
      if (value) next.set(name, value);
    }
    setParams(next);
  }

  return (
    <section className="panel identity-panel" aria-labelledby="audit-heading">
      <div className="panel-header"><h2 id="audit-heading">Audit history</h2><span className="timezone-label">{timezone}</span></div>
      <form className="identity-form audit-filters" key={`${userId}:${patientId}`} onSubmit={handleSubmit}>
        <label>User ID<input name="userId" defaultValue={userId} pattern={pattern} title="Enter a UUID" maxLength={36} /></label>
        <label>Patient ID<input name="patientId" defaultValue={patientId} pattern={pattern} title="Enter a UUID" maxLength={36} /></label>
        <div className="form-actions">
          <button type="submit" className="secondary-action">Apply filters</button>
          {(userId || patientId) && <Link className="secondary-action" to="?view=Audit+history">Clear</Link>}
        </div>
      </form>
      {audit.isPending && <p role="status">Loading audit history…</p>}
      {audit.isError && <p role="alert" className="form-error">{requestError(audit.error)}</p>}
      {audit.data?.entries.length === 0 && <p>No matching audit entries.</p>}
      {audit.data && audit.data.entries.length > 0 && (
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Audit entries">
          <table className="identity-table">
            <thead><tr><th scope="col">Time</th><th scope="col">User</th><th scope="col">Action</th><th scope="col">Record</th></tr></thead>
            <tbody>
              {audit.data.entries.map((entry) => (
                <tr key={`${entry.id}:${entry.at}`}>
                  <td><time dateTime={entry.at}>{date.format(new Date(entry.at))}</time></td>
                  <td>{entry.userId
                    ? <Link className="text-link" to={`?${new URLSearchParams({ view: "Audit history", userId: entry.userId })}`}>{entry.username ?? entry.userId}</Link>
                    : (entry.username ?? "—")}</td>
                  <td>{entry.action === "identity.user_deleted" ? "User deleted" : entry.action}
                    {entry.deletionReason && <small className="identity-table-detail">{entry.deletionReason}</small>}
                  </td>
                  <td>{entry.deletionUsername ?? entry.entity}{entry.entityId && <small className="identity-table-detail">{entry.entityId}</small>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {audit.data && (
        <Pagination page={page} total={audit.data.total} onPageChange={(next) => {
          const query = new URLSearchParams(params);
          query.set("page", String(next));
          setParams(query);
        }} />
      )}
    </section>
  );
}
