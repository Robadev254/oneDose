import { Link } from "react-router-dom";

export function WorkspaceUnavailable() {
  return (
    <section className="panel workspace-panel">
      <h1>Workspace unavailable</h1>
      <p>Choose a module available to your account.</p>
      <Link className="primary-link" to="/">Return to dashboard</Link>
    </section>
  );
}
