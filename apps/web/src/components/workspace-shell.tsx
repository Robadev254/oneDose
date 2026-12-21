import { useState } from "react";
import { Building2, KeyRound, LayoutDashboard, LogOut, Menu, Wrench, X } from "lucide-react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { canReportTechnicalIssue } from "@onedose/shared";
import type { Module, ModuleGroup } from "@onedose/shared";
import { roleTitle, visibleModules } from "../lib/identity";
import type { SessionUser } from "../lib/identity";
import { moduleIcons } from "./module-icons";
import { techArea, techReportRoute } from "../lib/tech-services";
import { PlatformStatus } from "./platform-status";
import { TicketAttention } from "./ticket-attention";
import { demoPortalRoute, useDemoPortal } from "../modules/demo-portal";
import { StaffWorkspaceBoundary, TechnicalFailureNotice } from "./technical-failure";

const groups: readonly ModuleGroup[] = ["Front office", "Clinical", "Departments", "Operations", "System"];

function ModuleLink({ module, onNavigate }: { module: Module; onNavigate: () => void }) {
  const Icon = moduleIcons[module.id];
  return (
    <NavLink className="nav-link" to={`/modules/${module.id}`} onClick={onNavigate}>
      <Icon size={17} strokeWidth={1.6} aria-hidden="true" />
      {module.title}
    </NavLink>
  );
}

export function WorkspaceShell({ user, signingOut, onSignOut, signOutError }: {
  user: SessionUser;
  signingOut: boolean;
  onSignOut: () => void;
  signOutError?: string;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const currentModules = visibleModules(user);
  const canReport = canReportTechnicalIssue(user.role);
  const { data: portal } = useDemoPortal(user);
  const { pathname } = useLocation();
  const issue = { area: techArea(pathname.split("/")[2] ?? ""), reference: null };
  const closeMenu = () => setMenuOpen(false);

  return (
    <div className={`workspace ${menuOpen ? "menu-open" : ""}`}>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <aside className="sidebar" id="workspace-navigation">
        <Link className="brand" to="/" onClick={closeMenu}>
          <img src="/onedose-mark.svg" alt="" width="38" height="38" />
          <span>OneDose<small>Hospital management</small></span>
        </Link>
        <nav aria-label="Workspace navigation" className="sidebar-nav">
          {user.role !== "patient" && <NavLink end className="nav-link" to="/" onClick={closeMenu}>
            <LayoutDashboard size={17} strokeWidth={1.6} aria-hidden="true" />
            Dashboard
          </NavLink>}
          {groups.map((group) => {
            const entries = currentModules.filter((module) => module.group === group);
            return entries.length === 0 ? null : (
              <section className="nav-group" key={group} aria-label={group}>
                <p>{group}</p>
                {entries.map((module) => <ModuleLink key={module.id} module={module} onNavigate={closeMenu} />)}
                {group === "System" && portal?.snapshot && <NavLink className="nav-link" to={demoPortalRoute} onClick={closeMenu}>
                  <moduleIcons.portal size={17} strokeWidth={1.6} aria-hidden="true" /> Patient Portal preview
                </NavLink>}
              </section>
            );
          })}
        </nav>
        <div className="account-nav">
          <NavLink className="nav-link" to="/change-password" onClick={closeMenu}>
            <KeyRound size={17} strokeWidth={1.6} aria-hidden="true" /> Change password
          </NavLink>
          <button type="button" className="nav-link account-sign-out" onClick={onSignOut} disabled={signingOut}>
            <LogOut size={17} strokeWidth={1.6} aria-hidden="true" /> {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>
      </aside>
      <div className="workspace-main">
        <header className="topbar">
          <div className="topbar-start">
            <button
              type="button"
              className="menu-toggle"
              aria-label={menuOpen ? "Close workspace navigation" : "Open workspace navigation"}
              aria-expanded={menuOpen}
              aria-controls="workspace-navigation"
              onClick={() => setMenuOpen(!menuOpen)}
            >
              {menuOpen ? <X size={22} /> : <Menu size={22} />}
            </button>
            <div className="facility">
              <Building2 size={17} strokeWidth={1.7} aria-hidden="true" />
              <span>{user.facility.name}</span>
            </div>
          </div>
          <div className="topbar-end">
            {canReport && <TicketAttention user={user} />}
            {canReport && <Link className="secondary-action support-topbar-link" to={techReportRoute} state={issue}
              aria-label="Report a problem" title="Report a problem">
              <Wrench size={17} aria-hidden="true" /><span>Report a problem</span>
            </Link>}
            <PlatformStatus />
            <div className="signed-in-user">
              <strong>{user.username}</strong>
              <span>{roleTitle(user.role)}</span>
            </div>
          </div>
        </header>
        <main id="main-content" tabIndex={-1} className="main-content">
          {signOutError && <p role="alert" className="form-error page-error">{signOutError}</p>}
          {canReport && <TechnicalFailureNotice />}
          <StaffWorkspaceBoundary canReport={canReport}><Outlet /></StaffWorkspaceBoundary>
        </main>
      </div>
    </div>
  );
}
