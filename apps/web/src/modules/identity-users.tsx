import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Trash2, UserPlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import { pageSize, roleTitle, useRoles } from "../lib/identity";
import type { StaffAccount, StaffRole } from "../lib/identity";
import "./identity-users.css";

const statuses = { active: "Active", locked: "Locked", disabled: "Disabled" } as const;
type EditorMode = "add" | StaffAccount;

function auditLink(accountId: string) {
  return `?${new URLSearchParams({ view: "Audit history", userId: accountId })}`;
}

export function StaffUsers({ scope, currentUserId }: { scope: string[]; currentUserId: string }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [editor, setEditor] = useState<EditorMode | null>(null);
  const [deletion, setDeletion] = useState<StaffAccount | null>(null);
  const [notice, setNotice] = useState<{ message: string; auditUserId?: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const client = useQueryClient();
  const params = new URLSearchParams({ page: String(page) });
  if (query) params.set("query", query);

  const users = useQuery({
    queryKey: [...scope, "users", query, page],
    queryFn: ({ signal }) =>
      requestApi<{ users: StaffAccount[]; total: number }>(`identity/users?${params}`, { signal }),
  });
  const roles = useRoles(scope);

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setQuery(String(form.get("query")).trim());
    setPage(1);
  }

  function openEditor(mode: EditorMode) {
    setEditor(mode);
    setNotice(null);
  }

  async function refreshDirectory() {
    await Promise.all([
      client.invalidateQueries({ queryKey: [...scope, "users"] }),
      client.invalidateQueries({ queryKey: [...scope, "audit"] }),
    ]);
  }

  async function onSaved(account: StaffAccount) {
    setNotice({ message: editor === "add" ? `Account created for ${account.username}.` : `Account updated for ${account.username}.` });
    setEditor(null);
    await refreshDirectory();
  }

  async function onDeleted(account: StaffAccount) {
    setDeletion(null);
    if (editor && editor !== "add" && editor.id === account.id) setEditor(null);
    const lastPage = Math.max(1, Math.ceil(((users.data?.total ?? 1) - 1) / pageSize));
    if (page > lastPage) setPage(lastPage);
    setNotice({ message: `Account deleted for ${account.username}.`, auditUserId: account.id });
    await refreshDirectory();
    heading.current?.focus();
  }

  return (
    <div className="page-stack">
      {editor && roles.data && (
        <StaffEditor key={editor === "add" ? "add" : editor.id} mode={editor} roles={roles.data} onSaved={onSaved} onCancel={() => setEditor(null)} />
      )}
      {deletion && <DeleteStaffDialog account={deletion} onDeleted={onDeleted} onCancel={() => setDeletion(null)} />}
      <section className="panel identity-panel" aria-labelledby="users-heading">
        <div className="panel-header">
          <h2 id="users-heading" ref={heading} tabIndex={-1}>Users</h2>
          <button type="button" className="primary-link" onClick={() => openEditor("add")} disabled={!roles.data}>
            <UserPlus size={17} aria-hidden="true" /> Add user
          </button>
        </div>
        <form className="identity-form compact-search" onSubmit={search}>
          <label>Search by username<input name="query" type="search" maxLength={128} defaultValue={query} /></label>
          <button type="submit" className="secondary-action">Search</button>
        </form>
        {notice && <p role="status" className="form-success">
          {notice.message}{notice.auditUserId && <> <Link className="text-link" to={auditLink(notice.auditUserId)}>View audit activity</Link></>}
        </p>}
        {roles.isError && <p role="alert" className="form-error">{requestError(roles.error)}</p>}
        {users.isPending && <p role="status">Loading users…</p>}
        {users.isError && <p role="alert" className="form-error">{requestError(users.error)}</p>}
        {users.data?.users.length === 0 && <p>No matching users.</p>}
        {users.data && users.data.users.length > 0 && (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Staff accounts">
            <table className="identity-table">
              <thead><tr><th scope="col">Username</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
              <tbody>
                {users.data.users.map((account) => (
                  <tr key={account.id}>
                    <td><strong>{account.username}</strong>{account.mustChangePassword && <small className="identity-table-detail">Password change required</small>}</td>
                    <td>{roleTitle(account.role)}</td>
                    <td>{account.passwordResetRequired && account.status === "active"
                      ? <span className="pill status-locked">Reset required</span>
                      : <span className={`pill status-${account.status}`}>{statuses[account.status]}</span>}</td>
                    <td>
                      <div className="table-actions">
                        {account.role !== "admin" && account.role !== "patient" && (
                          <>
                            <button type="button" className="secondary-action" aria-label={`Edit ${account.username}`} onClick={() => openEditor(account)} disabled={!roles.data}>
                              <Pencil size={15} aria-hidden="true" /> Edit
                            </button>
                            {account.id !== currentUserId && (
                              <button type="button" className="secondary-action account-delete-action" aria-label={`Delete ${account.username}`} onClick={() => {
                                setDeletion(account);
                                setNotice(null);
                              }}>
                                <Trash2 size={15} aria-hidden="true" /> Delete
                              </button>
                            )}
                          </>
                        )}
                        <Link className="text-link" aria-label={`Audit activity for ${account.username}`} to={auditLink(account.id)}>Activity</Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {users.data && <Pagination page={page} total={users.data.total} onPageChange={setPage} />}
      </section>
    </div>
  );
}

function DeleteStaffDialog({ account, onDeleted, onCancel }: {
  account: StaffAccount;
  onDeleted: (account: StaffAccount) => Promise<void>;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const remove = useMutation({
    gcTime: 0,
    mutationFn: (reason: string) => requestApi<void>(`identity/users/${account.id}`, { method: "DELETE", body: { reason } }),
    onSuccess: () => {
      dialog.current?.close();
      return onDeleted(account);
    },
  });

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    cancelButton.current?.focus();
    return () => element.close();
  }, []);

  function cancel() {
    if (remove.isPending) return;
    dialog.current?.close();
    onCancel();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (remove.isPending) return;
    const form = new FormData(event.currentTarget);
    remove.mutate(String(form.get("reason") ?? "").trim());
  }

  return (
    <dialog ref={dialog} className="panel identity-panel account-delete-dialog" aria-labelledby="delete-account-heading" aria-describedby="delete-account-impact" onCancel={(event) => {
      event.preventDefault();
      cancel();
    }}>
      <h2 id="delete-account-heading">Delete {account.username}?</h2>
      <p id="delete-account-impact">The user will be signed out everywhere and permanently lose access. Audit history stays available and the username stays reserved.</p>
      <form className="identity-form" onSubmit={handleSubmit}>
        <label>Reason for deletion<textarea name="reason" rows={3} maxLength={500} required readOnly={remove.isPending} /></label>
        {remove.isError && <p className="form-error" role="alert">{requestError(remove.error)}</p>}
        <div className="form-actions">
          <button type="button" ref={cancelButton} className="secondary-action" onClick={cancel} disabled={remove.isPending}>Cancel</button>
          <button type="submit" className="primary-link account-delete-confirm" disabled={remove.isPending}>
            {remove.isPending ? "Deleting…" : "Delete user"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function StaffEditor({ mode, roles, onSaved, onCancel }: {
  mode: EditorMode;
  roles: StaffRole[];
  onSaved: (account: StaffAccount) => Promise<void>;
  onCancel: () => void;
}) {
  const account = mode === "add" ? null : mode;
  const [resetPassword, setResetPassword] = useState(false);
  const [unchanged, setUnchanged] = useState(false);
  const editableRoles = roles.filter((role) => role.code !== "admin" && role.code !== "patient");
  const save = useMutation({
    gcTime: 0,
    mutationFn: (body: { username?: string; role?: string; password?: string; status?: string; recoveryEmail?: string | null }) =>
      requestApi<StaffAccount>(account ? `identity/users/${account.id}` : "identity/users", {
        method: account ? "PATCH" : "POST",
        body,
      }),
    onSuccess: onSaved,
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    const form = new FormData(event.currentTarget);
    const role = String(form.get("role"));
    const password = String(form.get("password") ?? "");
    const recoveryEmail = String(form.get("recoveryEmail") ?? "").trim().toLowerCase() || null;
    if (!account) {
      save.mutate({ username: String(form.get("username")).trim(), role, password, recoveryEmail });
      return;
    }

    const status = String(form.get("status"));
    const changes = {
      ...(role !== account.role ? { role } : {}),
      ...(status !== account.status ? { status } : {}),
      ...(resetPassword ? { password } : {}),
      ...(recoveryEmail !== account.recoveryEmail ? { recoveryEmail } : {}),
    };
    if (!Object.keys(changes).length) {
      setUnchanged(true);
      return;
    }
    setUnchanged(false);
    save.mutate(changes);
  }

  return (
    <section className="panel identity-panel" aria-labelledby="staff-form-heading">
      <h2 id="staff-form-heading">{account ? `Edit ${account.username}` : "Add user"}</h2>
      <form className="identity-form" onSubmit={handleSubmit} onInput={() => setUnchanged(false)}>
        {!account && <label>Username<input name="username" autoComplete="off" maxLength={128} required /></label>}
        <label>Recovery email<input name="recoveryEmail" type="email" autoComplete="off" maxLength={254}
          defaultValue={account?.recoveryEmail ?? ""} required={!account} /></label>
        <label>
          Role
          <select name="role" aria-label="Role" defaultValue={account?.role ?? ""} required>
            <option disabled value="">Choose a role</option>
            {editableRoles.map((role) => <option value={role.code} key={role.code}>{role.name}</option>)}
          </select>
        </label>
        {account && (
          <>
            <label>
              Account status
              <select name="status" aria-label="Account status" defaultValue={account.status}>
                {Object.entries(statuses).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
              </select>
            </label>
            <label className="form-checkbox">
              <input type="checkbox" checked={resetPassword} onChange={(event) => setResetPassword(event.target.checked)} />
              Reset password
            </label>
          </>
        )}
        {(!account || resetPassword) && (
          <>
            <label>Temporary password<input type="password" name="password" minLength={12} maxLength={128} autoComplete="new-password" aria-describedby="temporary-password-help" required /></label>
            <small id="temporary-password-help">Use at least 12 characters. The user will replace it after signing in.</small>
          </>
        )}
        {save.isError && <p className="form-error" role="alert">{requestError(save.error)}</p>}
        {unchanged && <p role="status">Change a field before saving.</p>}
        <div className="form-actions">
          <button type="submit" className="primary-link" disabled={save.isPending}>{save.isPending ? "Saving…" : account ? "Save changes" : "Create user"}</button>
          <button type="button" className="secondary-action" disabled={save.isPending} onClick={onCancel}>Cancel</button>
        </div>
      </form>
    </section>
  );
}
