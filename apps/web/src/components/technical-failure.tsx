import { Component, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { techArea, techReportRoute, technicalFailureEvent } from "../lib/tech-services";
import type { TechFailure } from "../lib/tech-services";

export function TechnicalFailureNotice() {
  const [issue, setIssue] = useState<TechFailure | null>(null);
  const location = useLocation();

  useEffect(() => {
    function onFailure(event: Event) {
      setIssue((event as CustomEvent<TechFailure>).detail);
    }
    window.addEventListener(technicalFailureEvent, onFailure);
    return () => window.removeEventListener(technicalFailureEvent, onFailure);
  }, []);

  if (!issue || location.pathname === techReportRoute) return null;
  return <section className="form-error support-alert" aria-label="Technical error">
    <p role="status">OneDose encountered a technical error.{issue.reference && <> Error reference <span>{issue.reference}</span></>}</p>
    <div>
      <Link className="secondary-action" to={techReportRoute} state={issue} onClick={() => setIssue(null)}>Report this error</Link>
      <button type="button" className="secondary-action" onClick={() => setIssue(null)}>Dismiss</button>
    </div>
  </section>;
}

type BoundaryProps = { children: ReactNode; issue: TechFailure | null; pathname: string };
type BoundaryState = { failed: boolean; pathname: string };

class TechnicalErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state = { failed: false, pathname: this.props.pathname };

  static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState) {
    return props.pathname === state.pathname ? null : { failed: false, pathname: props.pathname };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { issue } = this.props;
    return <section className="panel identity-panel">
      <h1>This page could not load</h1>
      <p role="alert">Try opening the page again. Contact your facility’s Tech Services if the problem continues.</p>
      <div className="support-actions">
        <button type="button" className="secondary-action" onClick={() => this.setState({ failed: false })}>Try again</button>
        {issue && <Link className="primary-link" to={techReportRoute} state={issue}>Report a problem</Link>}
      </div>
    </section>;
  }
}

export function StaffWorkspaceBoundary({ children, canReport }: { children: ReactNode; canReport: boolean }) {
  const { pathname } = useLocation();
  const area = techArea(pathname.split("/")[2] ?? "");
  const issue = canReport && pathname !== techReportRoute ? { area, reference: null } : null;
  return <TechnicalErrorBoundary pathname={pathname} issue={issue}>{children}</TechnicalErrorBoundary>;
}
