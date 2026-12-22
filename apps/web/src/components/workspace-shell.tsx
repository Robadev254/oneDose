import { useEffect, useRef, useState, useSyncExternalStore } from "react";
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
const narrowWorkspace = "(max-width: 760px)";

function subscribeToViewport(onChange: () => void) {
  const media = window.matchMedia(narrowWorkspace);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function isNarrowWorkspace() {
  return window.matchMedia(narrowWorkspace).matches;
}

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
  const narrow = useSyncExternalStore(subscribeToViewport, isNarrowWorkspace, () => false);
  const [menuChoice, setMenuChoice] = useState<boolean | null>(null);
  const menuOpen = menuChoice ?? !narrow;
  const openMenuButton = useRef<HTMLButtonElement>(null);
  const closeMenuButton = useRef<HTMLButtonElement>(null);
  const mainContent = useRef<HTMLElement>(null);
  const focusMenuControl = useRef(false);
  const currentModules = visibleModules(user);
  const canReport = canReportTechnicalIssue(user.role);
  const { data: portal } = useDemoPortal(user);
  const { pathname } = useLocation();
  const issue = { area: techArea(pathname.split("/")[2] ?? ""), reference: null };
  useEffect(() => {
    if (focusMenuControl.current) {
      focusMenuControl.current = false;
      (menuOpen ? closeMenuButton : openMenuButton).current?.focus();
    }
  }, [menuOpen]);

  function setMenu(open: boolean) {
    focusMenuControl.current = true;
    setMenuChoice(open);
  }

  function onNavigate() {
    if (narrow) {
      setMenuChoice(false);
      mainContent.current?.focus();
    }
  }

  return (
    <div className={`workspace ${menuOpen ? "menu-open" : ""}`}>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <aside className="sidebar" id="workspace-navigation" hidden={!menuOpen}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            setMenu(false);
          }
        }}>
        <div className="sidebar-header">
          <Link className="brand" to="/" onClick={onNavigate}>
            <img src="/onedose-mark.svg" alt="" width="38" height="38" />
            <span>OneDose<small>Hospital management</small></span>
          </Link>
          <button
            type="button"
            className="menu-toggle sidebar-close"
            ref={closeMenuButton}
            aria-label="Close workspace navigation"
            aria-expanded={menuOpen}
            aria-controls="workspace-navigation"
            onClick={() => setMenu(false)}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <nav aria-label="Workspace navigation" className="sidebar-nav">
          {user.role !== "patient" && <NavLink end className="nav-link" to="/" onClick={onNavigate}>
            <LayoutDashboard size={17} strokeWidth={1.6} aria-hidden="true" />
            Dashboard
          </NavLink>}
          {groups.map((group) => {
            const entries = currentModules.filter((module) => module.group === group);
            return entries.length === 0 ? null : (
              <section className="nav-group" key={group} aria-label={group}>
                <p>{group}</p>
                {entries.map((module) => <ModuleLink key={module.id} module={module} onNavigate={onNavigate} />)}
                {group === "System" && portal?.snapshot && <NavLink className="nav-link" to={demoPortalRoute} onClick={onNavigate}>
                  <moduleIcons.portal size={17} strokeWidth={1.6} aria-hidden="true" /> Patient Portal preview
                </NavLink>}
              </section>
            );
          })}
        </nav>
        <div className="account-nav">
          <NavLink className="nav-link" to="/change-password" onClick={onNavigate}>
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
            {!menuOpen && <button
              type="button"
              className="menu-toggle"
              ref={openMenuButton}
              aria-label="Open workspace navigation"
              aria-expanded={false}
              aria-controls="workspace-navigation"
              onClick={() => setMenu(true)}
            >
              <Menu size={22} aria-hidden="true" />
            </button>}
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
        <main id="main-content" ref={mainContent} tabIndex={-1} className="main-content">
          {signOutError && <p role="alert" className="form-error page-error">{signOutError}</p>}
          {canReport && <TechnicalFailureNotice />}
          <StaffWorkspaceBoundary canReport={canReport}><Outlet /></StaffWorkspaceBoundary>
        </main>
      </div>
    </div>
  );
}
