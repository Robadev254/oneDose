import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { ApiError, requestApi, requestError } from "../lib/api";
import { SessionScreen } from "./sign-in";

export function ForgotPassword() {
  const { state } = useLocation();
  const request = useMutation({
    gcTime: 0,
    mutationFn: (email: string) => requestApi<void>("auth/password/reset-request", { method: "POST", body: { email } }),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.isPending) return;
    const form = new FormData(event.currentTarget);
    request.mutate(String(form.get("email")).trim());
  }

  return (
    <SessionScreen title="Request a password reset">
      {request.isSuccess ? (
        <p role="status">If the email matches an eligible staff account, a reset link will be sent. Check your inbox and spam folder.</p>
      ) : (
        <form className="identity-form" onSubmit={submit}>
          {state?.afterAttempts && <p>You’ve reached three unsuccessful sign-in attempts.</p>}
          <label>Registered email<input name="email" type="email" autoComplete="email" maxLength={254} required /></label>
          {request.isError && <p role="alert" className="form-error">
            {request.error instanceof ApiError && request.error.status === 503
              ? "Password reset email is temporarily unavailable. Try again later or contact your facility administrator."
              : requestError(request.error)}
          </p>}
          <button className="primary-link" type="submit" disabled={request.isPending}>
            {request.isPending ? "Requesting…" : "Send reset link"}
          </button>
        </form>
      )}
      <p>Contact your facility administrator if you have no recovery email on file or cannot access it.</p>
      <Link className="text-link" to="/sign-in">Back to sign-in</Link>
    </SessionScreen>
  );
}

export function ResetPassword({ onReset }: { onReset: () => Promise<void> }) {
  const { hash } = useLocation();
  const [token] = useState(() => hash.slice(1));
  const [mismatch, setMismatch] = useState(false);
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, []);
  const reset = useMutation({
    gcTime: 0,
    mutationFn: (newPassword: string) => requestApi<void>("auth/password/reset", {
      method: "POST", body: { token, newPassword },
    }),
    onSuccess: onReset,
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reset.isPending) return;
    const form = new FormData(event.currentTarget);
    const password = String(form.get("newPassword"));
    const different = password !== form.get("confirmPassword");
    setMismatch(different);
    if (!different) reset.mutate(password);
  }

  return (
    <SessionScreen title="Set a new password">
      {reset.isSuccess ? (
        <>
          <p role="status">Your password was reset. Sign in with your new password.</p>
          <Link className="primary-link" to="/sign-in">Go to sign-in</Link>
        </>
      ) : /^[A-Za-z0-9_-]{43}$/.test(token) ? (
        <form className="identity-form" onSubmit={submit} onInput={() => setMismatch(false)}>
          <label>New password<input name="newPassword" type="password" autoComplete="new-password" minLength={12}
            maxLength={128} aria-describedby="reset-password-length" required /></label>
          <small id="reset-password-length">Use at least 12 characters.</small>
          <label>Confirm new password<input name="confirmPassword" type="password" autoComplete="new-password"
            minLength={12} maxLength={128} required /></label>
          {mismatch && <p role="alert" className="form-error">The new passwords must match.</p>}
          {reset.isError && <p role="alert" className="form-error">{requestError(reset.error)}</p>}
          <button className="primary-link" type="submit" disabled={reset.isPending}>
            {reset.isPending ? "Saving…" : "Reset password"}
          </button>
        </form>
      ) : <p role="alert">This reset link is incomplete. Open the link from your email or request a new one.</p>}
      {!reset.isSuccess && <Link className="text-link" to="/forgot-password">Request a new reset link</Link>}
    </SessionScreen>
  );
}
