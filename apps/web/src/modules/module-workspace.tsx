import { ArrowLeft } from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { moduleIcons } from "../components/module-icons";
import { visibleModules } from "../lib/identity";
import type { SessionUser } from "../lib/identity";

export function ModuleWorkspace({ user }: { user: SessionUser }) {
  const { id } = useParams();
  const [params] = useSearchParams();
  const module = visibleModules(user).find((entry) => entry.id === id);
  if (!module) return <WorkspaceUnavailable />;

  const Icon = moduleIcons[module.id];
  const views: readonly string[] = module.views;
  const requested = params.get("view");
  const selected = requested && views.includes(requested) ? requested : module.views[0];

  return (
    <div className="page-stack">
      {user.role !== "patient" && <Link className="back-link" to="/"><ArrowLeft size={16} /> Dashboard</Link>}
      <div className="page-header">
        <div>
          <p className="eyebrow">{module.group}</p>
          <h1>{module.title}</h1>
          <p className="page-subtitle">{module.description}</p>
        </div>
        <span className="pill neutral">Phase {module.phase}</span>
      </div>
      <nav className="view-nav" aria-label={`${module.title} views`}>
        {views.map((view) => (
          <Link
            key={view}
            to={`?${new URLSearchParams({ view })}`}
            aria-current={view === selected ? "page" : undefined}
          >{view}</Link>
        ))}
      </nav>
      <section className="panel workspace-panel" aria-labelledby="selected-view">
        <span className="metric-icon teal"><Icon size={22} aria-hidden="true" /></span>
        <div>
          <h2 id="selected-view">{selected}</h2>
          <p>This view is ready for feature development.</p>
        </div>
        <p className="workspace-path">API module <code>apps/api/src/modules/{module.id === "admin" ? "identity" : module.id}</code></p>
      </section>
    </div>
  );
}

export function WorkspaceUnavailable() {
  return (
    <section className="panel workspace-panel">
      <h1>Workspace unavailable</h1>
      <p>Choose a module available to your account.</p>
      <Link className="primary-link" to="/">Return to dashboard</Link>
    </section>
  );
}
