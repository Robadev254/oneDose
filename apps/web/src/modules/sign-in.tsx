import { ArrowRight } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { staffLoginFailureLimit } from "@onedose/shared";
import type { FormEvent, ReactNode } from "react";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ApiError, requestApi, requestError } from "../lib/api";
import type { SessionUser } from "../lib/identity";

export function SessionScreen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="sign-in">
      <div className="sign-in-brand">
        <img src="/onedose-logo.png" alt="OneDose Hospital Management System" width="300" height="140" />
        <p>Staff workspace</p>
      </div>
      <section className="panel sign-in-panel">
        <h1>{title}</h1>
        {children}
      </section>
    </main>
  );
}

export function SignIn({ onSignedIn }: { onSignedIn: (user: SessionUser) => Promise<void> }) {
  const navigate = useNavigate();
  const failures = useRef(new Map<string, number>());
  const login = useMutation({
    gcTime: 0,
    mutationFn: (body: { username: string; password: string }) =>
      requestApi<SessionUser>("auth/login", { method: "POST", body }),
    onSuccess: onSignedIn,
    onError: (error, { username }) => {
      if (!(error instanceof ApiError) || error.status !== 401) return;
      const key = username.toLowerCase();
      const count = (failures.current.get(key) ?? 0) + 1;
      failures.current.set(key, count);
      if (count >= staffLoginFailureLimit) navigate("/forgot-password", { state: { afterAttempts: true } });
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (login.isPending) return;
    const form = new FormData(event.currentTarget);
    login.mutate({ username: String(form.get("username")).trim(), password: String(form.get("password")) });
  }

  return (
    <SessionScreen title="Sign in to OneDose">
      <form className="identity-form" onSubmit={handleSubmit}>
        <label>Username<input name="username" autoComplete="username" maxLength={128} required /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" maxLength={128} required /></label>
        {login.isError && <p className="form-error" role="alert">{requestError(login.error)}</p>}
        {login.error instanceof ApiError && (login.error.status === 0 || login.error.status >= 500) &&
          <p>If sign-in remains unavailable, contact your facility’s Tech Services desk.</p>}
        <button type="submit" className="primary-link" disabled={login.isPending}>
          {login.isPending ? "Signing in…" : "Sign in"} <ArrowRight size={17} aria-hidden="true" />
        </button>
        <Link className="text-link" to="/forgot-password">Forgot password?</Link>
      </form>
    </SessionScreen>
  );
}

export function PasswordChange({ onChanged, requiredChange = false, onSignOut, signingOut, signOutError }: {
  onChanged: () => Promise<void>;
  requiredChange?: boolean;
  onSignOut?: () => void;
  signingOut?: boolean;
  signOutError?: string;
}) {
  const [mismatch, setMismatch] = useState(false);
  const change = useMutation({
    gcTime: 0,
    mutationFn: (body: { currentPassword: string; newPassword: string }) =>
      requestApi<void>("auth/password", { method: "POST", body }),
    onSuccess: onChanged,
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (change.isPending) return;
    const form = new FormData(event.currentTarget);
    const newPassword = String(form.get("newPassword"));
    const doesNotMatch = newPassword !== form.get("confirmPassword");
    setMismatch(doesNotMatch);
    if (doesNotMatch) return;
    change.mutate({ currentPassword: String(form.get("currentPassword")), newPassword });
  }

  const form = (
    <form className="identity-form" onSubmit={handleSubmit}>
      <p>{requiredChange ? "Replace your temporary password to open your workspace." : "You’ll sign in again after saving your new password."}</p>
      <label>Current password<input name="currentPassword" type="password" autoComplete="current-password" maxLength={128} required /></label>
      <label>New password<input name="newPassword" type="password" autoComplete="new-password" minLength={12} maxLength={128} required aria-describedby="password-length" /></label>
      <small id="password-length">Use at least 12 characters.</small>
      <label>Confirm new password<input name="confirmPassword" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></label>
      {mismatch && <p className="form-error" role="alert">The new passwords must match.</p>}
      {change.isError && <p className="form-error" role="alert">{requestError(change.error)}</p>}
      <div className="form-actions">
        <button type="submit" className="primary-link" disabled={change.isPending || signingOut}>
          {change.isPending ? "Saving…" : "Change password"}
        </button>
        {onSignOut
          ? <button type="button" className="secondary-action" onClick={onSignOut} disabled={signingOut || change.isPending}>Sign out</button>
          : <Link className="secondary-action" to="/">Cancel</Link>}
      </div>
      {signOutError && <p className="form-error" role="alert">{signOutError}</p>}
    </form>
  );

  return requiredChange
    ? <SessionScreen title="Change your temporary password">{form}</SessionScreen>
    : <section className="panel identity-panel password-panel"><h1>Change password</h1>{form}</section>;
}
