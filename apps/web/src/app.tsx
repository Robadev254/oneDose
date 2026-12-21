import { canReportTechnicalIssue } from "@onedose/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { WorkspaceShell } from "./components/workspace-shell";
import { requestApi, requestError } from "./lib/api";
import { getSession, identityKey, sessionKey, visibleModules } from "./lib/identity";
import type { Facility, SessionUser } from "./lib/identity";
import { techKey } from "./lib/tech-services";
import { billingKey } from "./lib/billing";
import { diagnosticsKey } from "./lib/diagnostics";
import { inpatientKey } from "./lib/inpatient";
import { ehrKey } from "./lib/ehr";
import { pharmacyKey } from "./lib/pharmacy";
import { registrationKey } from "./lib/registration";
import { schedulingKey } from "./lib/scheduling";
import { Dashboard } from "./modules/dashboard";
import { Billing } from "./modules/billing";
import { Diagnostics } from "./modules/diagnostics";
import { Ehr } from "./modules/ehr";
import { Administration } from "./modules/identity";
import { WorkspaceUnavailable } from "./modules/module-workspace";
import { DemoPortal, demoPortalKey, demoPortalRoute } from "./modules/demo-portal";
import { Notifications, notificationsKey } from "./modules/notifications";
import { inventoryKey, reportsKey } from "./lib/inventory";
import { InventoryWorkspace } from "./modules/inventory";
import { LiveReports } from "./modules/live-reports";
import { InpatientWorkspace } from "./modules/inpatient";
import { TasksWorkspace } from "./modules/inpatient-tasks";
import { Pharmacy } from "./modules/pharmacy";
import { Registration } from "./modules/registration";
import { TechWorkspace } from "./modules/tech-services";
import { Scheduling } from "./modules/scheduling";
import { PasswordChange, SessionScreen, SignIn } from "./modules/sign-in";
import { ForgotPassword, ResetPassword } from "./modules/password-recovery";

export function App() {
  const client = useQueryClient();
  const location = useLocation();
  const session = useQuery({
    queryKey: sessionKey,
    queryFn: ({ signal }) => getSession(signal),
    refetchOnWindowFocus: "always",
  });

  async function setSession(user: SessionUser | null) {
    await client.cancelQueries({ queryKey: sessionKey });
    await Promise.all([identityKey, registrationKey, schedulingKey, ehrKey, pharmacyKey, billingKey, diagnosticsKey, techKey, inpatientKey, inventoryKey, reportsKey, notificationsKey, demoPortalKey].map(async (queryKey) => {
      await client.cancelQueries({ queryKey });
      client.removeQueries({ queryKey });
    }));
    client.setQueryData(sessionKey, user);
  }

  const logout = useMutation({
    mutationFn: () => requestApi<void>("auth/logout", { method: "POST" }),
    onSuccess: () => setSession(null),
  });

  if (location.pathname === "/reset-password") {
    return <ResetPassword key={location.key} onReset={() => setSession(null)} />;
  }
  if (location.pathname === "/forgot-password") return <ForgotPassword />;

  if (session.isPending) {
    return <SessionScreen title="Checking your session"><p role="status">Connecting to OneDose…</p></SessionScreen>;
  }
  if (session.isError) {
    return (
      <SessionScreen title="OneDose is unavailable">
        <p role="alert">{requestError(session.error)}</p>
        <p>If you cannot sign in, contact your facility’s Tech Services desk and share the error reference if one appears.</p>
        <button className="primary-link" onClick={() => void session.refetch()}>Retry</button>
      </SessionScreen>
    );
  }

  const user = session.data;
  if (!user) {
    return (
      <Routes>
        <Route path="/sign-in" element={<SignIn onSignedIn={setSession} />} />
        <Route path="*" element={<Navigate to="/sign-in" replace />} />
      </Routes>
    );
  }

  function onFacilityChange(facility: Facility) {
    client.setQueryData<SessionUser | null>(sessionKey, (current) => current ? { ...current, facility } : current);
  }

  const signOut = () => logout.mutate();
  const signOutError = logout.isError ? requestError(logout.error) : undefined;
  if (user.mustChangePassword) {
    return (
      <Routes>
        <Route path="/change-password" element={
          <PasswordChange
            requiredChange
            onChanged={() => setSession(null)}
            onSignOut={signOut}
            signingOut={logout.isPending}
            signOutError={signOutError}
          />
        } />
        <Route path="*" element={<Navigate to="/change-password" replace />} />
      </Routes>
    );
  }

  const available = visibleModules(user);
  const canManage = available.some((module) => module.id === "admin");
  const canRegister = available.some((module) => module.id === "registration");
  const canSchedule = available.some((module) => module.id === "scheduling");
  const canChart = available.some((module) => module.id === "ehr") && ["doctor", "nurse"].includes(user.role);
  const canInpatient = available.some((module) => module.id === "adt") && ["doctor", "nurse", "registrar"].includes(user.role);
  const canTasks = available.some((module) => module.id === "tasks") && ["doctor","nurse"].includes(user.role);
  const canDispense = available.some((module) => module.id === "pharmacy") && user.role === "pharmacist";
  const canBill = available.some((module) => module.id === "billing") && ["billing", "admin"].includes(user.role);

  return (
    <Routes>
      <Route path="/sign-in" element={<Navigate to="/" replace />} />
      <Route element={<WorkspaceShell key={`${user.facility.id}:${user.id}`} user={user} signingOut={logout.isPending} onSignOut={signOut} signOutError={signOutError} />}>
        <Route index element={<Dashboard user={user} />} />
        <Route path="/change-password" element={<PasswordChange onChanged={() => setSession(null)} />} />
        <Route path="/modules/admin" element={canManage
          ? <Administration user={user} onFacilityChange={onFacilityChange} />
          : <WorkspaceUnavailable />} />
        <Route path="/modules/registration/*" element={canRegister
          ? <Registration key={`${user.facility.id}:${user.id}`} user={user} />
          : <WorkspaceUnavailable />} />
        <Route path="/modules/scheduling/*" element={canSchedule
          ? <Scheduling key={`${user.facility.id}:${user.id}`} user={user} />
          : <WorkspaceUnavailable />} />
        <Route path="/modules/ehr/*" element={canChart
          ? <Ehr key={`${user.facility.id}:${user.id}`} user={user} />
          : <WorkspaceUnavailable />} />
        <Route path="/modules/adt/*" element={canInpatient ? <InpatientWorkspace key={`${user.facility.id}:${user.id}`} user={user} /> : <WorkspaceUnavailable />} />
        <Route path="/modules/tasks/*" element={canTasks ? <TasksWorkspace key={`${user.facility.id}:${user.id}`} user={user} /> : <WorkspaceUnavailable />} />
        <Route path="/modules/inventory/*" element={available.some(({id}) => id === "inventory") && ["inventory","pharmacist","admin","manager"].includes(user.role)
          ? <InventoryWorkspace key={`${user.facility.id}:${user.id}`} user={user} /> : <WorkspaceUnavailable />} />
        <Route path="/modules/reports" element={available.some(({id}) => id === "reports") && ["doctor","admin","manager"].includes(user.role)
          ? <LiveReports key={`${user.facility.id}:${user.id}`} user={user} /> : <WorkspaceUnavailable />} />
        <Route path="/modules/pharmacy/*" element={canDispense
          ? <Pharmacy key={`${user.facility.id}:${user.id}`} user={user} />
          : <WorkspaceUnavailable />} />
        <Route path="/modules/billing/*" element={canBill
          ? <Billing key={`${user.facility.id}:${user.id}`} user={user} />
          : <WorkspaceUnavailable />} />
        {(["lab", "radiology"] as const).map((module) => <Route key={module} path={`/modules/${module}/*`}
          element={user.role === module && available.some(({ id }) => id === module)
            ? <Diagnostics key={`${user.facility.id}:${user.id}:${module}`} user={user} module={module} />
            : <WorkspaceUnavailable />} />)}
        <Route path="/modules/tech-services/*" element={canReportTechnicalIssue(user.role)
          ? <TechWorkspace key={`${user.facility.id}:${user.id}`} user={user} />
          : <WorkspaceUnavailable />} />
        <Route path="/modules/notifications" element={available.some(({ id }) => id === "notifications") && ["admin", "manager"].includes(user.role)
          ? <Notifications key={`${user.facility.id}:${user.id}`} user={user} /> : <WorkspaceUnavailable />} />
        <Route path={demoPortalRoute} element={canManage ? <DemoPortal user={user} /> : <WorkspaceUnavailable />} />
        <Route path="*" element={<WorkspaceUnavailable />} />
      </Route>
    </Routes>
  );
}
