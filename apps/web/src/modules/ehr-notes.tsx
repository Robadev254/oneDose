import { useState } from "react";
import type { FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import type { SessionUser } from "../lib/identity";
import { ehrDateTime, ehrFormText, ehrVisitApi, isEhrVisitWritable } from "../lib/ehr";
import type { EhrNote, EhrVisit } from "../lib/ehr";
import { EhrConfirmation } from "./ehr-confirmation";

const noteSections = [
  { key: "subjective", doctor: "Subjective", nurse: "Patient report" },
  { key: "objective", doctor: "Objective", nurse: "Observations and care" },
  { key: "assessment", doctor: "Assessment", nurse: "Nursing assessment" },
  { key: "plan", doctor: "Plan", nurse: "Care plan" },
] as const;

type NoteEditor = { kind: "draft"; note?: EhrNote } | { kind: "amend"; note: EhrNote };
type NoteReview =
  | { kind: "sign" | "discard"; note: EhrNote }
  | { kind: "amend"; note: EhrNote; reason: string; addendum: string };

export function EhrNotes({ visit, notes, page, total, onPage, user, onRecorded }: {
  visit: EhrVisit;
  notes: EhrNote[];
  page: number;
  total: number;
  onPage: (page: number) => void;
  user: SessionUser;
  onRecorded: (message: string) => Promise<void>;
}) {
  const [editor, setEditor] = useState<NoteEditor | null>(null);
  const [review, setReview] = useState<NoteReview | null>(null);
  const canDraft = isEhrVisitWritable(visit);
  const noteKind = user.role === "nurse" ? "nursing" : "soap";
  const decisions = useMutation({
    gcTime: 0,
    mutationFn: (command: NoteReview) => {
      const path = `${ehrVisitApi(visit.id)}/notes/${command.note.id}`;
      if (command.kind === "discard") {
        return requestApi<void>(path, { method: "DELETE", body: { revision: command.note.revision } });
      }
      if (command.kind === "amend") {
        return requestApi<void>(`${path}/amend`, { method: "POST", body: { reason: command.reason, addendum: command.addendum } });
      }
      return requestApi<void>(`${path}/sign`, { method: "POST", body: { revision: command.note.revision } });
    },
    onSuccess: async (_, command) => {
      setReview(null);
      setEditor(null);
      const message = command.kind === "amend" ? "Addendum signed." : command.kind === "discard" ? "Draft discarded." : "Note signed.";
      await onRecorded(message);
    },
  });

  function openReview(command: NoteReview) {
    decisions.reset();
    setReview(command);
  }

  return (
    <section className="panel identity-panel" aria-labelledby="ehr-notes">
      <div className="panel-header">
        <h2 id="ehr-notes">Clinical notes</h2>
        {canDraft && !editor && <button className="primary-link" type="button" onClick={() => setEditor({ kind: "draft" })}>
          <Plus size={16} aria-hidden="true" /> {noteKind === "nursing" ? "New nursing note" : "New SOAP note"}
        </button>}
      </div>
      {editor?.kind === "draft" && (editor.note ? visit.status !== "cancelled" : canDraft) && (
        <DraftEditor visit={visit} note={editor.note} kind={noteKind} onClose={() => setEditor(null)}
          onRecorded={async (message) => { setEditor(null); await onRecorded(message); }} />
      )}
      {editor?.kind === "amend" && visit.status !== "cancelled" && <AddendumEditor note={editor.note}
        onClose={() => setEditor(null)} onReview={openReview} />}
      {notes.length ? (
        <div className="ehr-note-stack">
          {notes.map((note) => {
            const canEdit = !note.signedAt && note.authorId === user.id && visit.status !== "cancelled";
            const canAmend = note.signedAt && note.latestVersion && note.kind === noteKind && visit.status !== "cancelled";
            return (
              <article className="ehr-note-card" key={note.id}>
                <header className="panel-header">
                  <div>
                    <h3>{note.kind === "nursing" ? "Nursing note" : "SOAP note"}{note.addendum && " · Addendum"}</h3>
                    <p>
                      {note.authorName ?? "Author unavailable"} ·
                      {" "}<time dateTime={note.signedAt ?? note.createdAt}>{ehrDateTime(note.signedAt ?? note.createdAt, user.facility.timezone)}</time>
                      {note.signedAt && ` · Version ${note.version}`}
                    </p>
                  </div>
                  <span className={`pill ${!note.signedAt ? "status-locked" : note.latestVersion ? "status-active" : "neutral"}`}>
                    {!note.signedAt ? "Draft" : note.latestVersion ? "Signed" : "Earlier version"}
                  </span>
                </header>
                {note.addendum ? <dl className="ehr-note-fields">
                  <div><dt>Addendum</dt><dd>{note.addendum}</dd></div>
                  {note.amendmentReason && <div><dt>Reason</dt><dd>{note.amendmentReason}</dd></div>}
                </dl> : <NoteContent note={note} />}
                {(canEdit || canAmend) && <div className="form-actions">
                  {canEdit && <>
                    <button className="secondary-action" type="button" disabled={!!editor}
                      onClick={() => setEditor({ kind: "draft", note })}>Edit draft</button>
                    <button className="primary-link" type="button" disabled={!!editor}
                      onClick={() => openReview({ kind: "sign", note })}>Review and sign</button>
                    <button className="secondary-action" type="button" disabled={!!editor}
                      onClick={() => openReview({ kind: "discard", note })}>Discard draft</button>
                  </>}
                  {canAmend && <button className="secondary-action" type="button" disabled={!!editor} onClick={() => {
                    setEditor({ kind: "amend", note });
                  }}>Add addendum</button>}
                </div>}
              </article>
            );
          })}
        </div>
      ) : <p className="ehr-help">No clinical notes to display for this visit.</p>}
      {!editor && <Pagination page={page} total={total} onPageChange={onPage} />}
      {review && (
        <EhrConfirmation visit={visit}
          title={review.kind === "sign" ? "Sign this clinical note?" : review.kind === "discard" ? "Discard this draft?" : "Sign this addendum?"}
          action={review.kind === "sign" ? "Sign note" : review.kind === "discard" ? "Discard draft" : "Sign addendum"}
          pending={decisions.isPending} error={decisions.isError ? requestError(decisions.error) : undefined}
          onClose={() => setReview(null)} onConfirm={() => decisions.mutate(review)}>
          {review.kind === "sign" && <>
            <p>Signing records your authorship and locks this version.</p>
            <NoteContent note={review.note} />
          </>}
          {review.kind === "discard" && <p>This removes the unsigned draft from the chart.</p>}
          {review.kind === "amend" && <dl className="ehr-note-fields">
            <div><dt>Reason</dt><dd>{review.reason}</dd></div>
            <div><dt>Addendum</dt><dd>{review.addendum}</dd></div>
          </dl>}
        </EhrConfirmation>
      )}
    </section>
  );
}

function NoteContent({ note }: { note: EhrNote }) {
  const namedSections = new Map<string, string>(noteSections.map((section) => [
    section.key, section[note.kind === "soap" ? "doctor" : "nurse"],
  ]));
  const keys = [...namedSections.keys(), ...Object.keys(note.soap).filter((key) => !namedSections.has(key))];
  const diagnosisText = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
  const blocks = keys.filter((key) => note.soap[key] != null && note.soap[key] !== "");
  if (!blocks.length && !note.diagnoses.length) return <p className="ehr-help">No note text recorded.</p>;
  return (
    <dl className="ehr-note-fields">
      {blocks.map((key) => <div key={key}>
        <dt>{namedSections.get(key) ?? key}</dt>
        <dd>{diagnosisText(note.soap[key])}</dd>
      </div>)}
      {note.diagnoses.length > 0 && <div>
        <dt>Recorded diagnoses</dt>
        <dd><ul>{note.diagnoses.map((diagnosis, index) => <li key={index}>{diagnosisText(diagnosis)}</li>)}</ul></dd>
      </div>}
    </dl>
  );
}

function DraftEditor({ visit, note, kind, onRecorded, onClose }: {
  visit: EhrVisit;
  note?: EhrNote;
  kind: EhrNote["kind"];
  onRecorded: (message: string) => Promise<void>;
  onClose: () => void;
}) {
  const save = useMutation({
    gcTime: 0,
    mutationFn: (soap: Record<string, string>) => requestApi<EhrNote>(`${ehrVisitApi(visit.id)}/notes${note ? `/${note.id}` : ""}`, {
      method: note ? "PATCH" : "POST",
      body: note ? { soap, revision: note.revision } : { soap },
    }),
    onSuccess: () => onRecorded("Draft saved."),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    const form = new FormData(event.currentTarget);
    const soap = Object.fromEntries(noteSections.map(({ key }) => [key, ehrFormText(form, key)]));
    save.mutate(soap);
  }

  return (
    <form className="identity-form ehr-note-form" onSubmit={submit}>
      <h3>{note ? "Edit draft" : kind === "nursing" ? "New nursing note" : "New SOAP note"}</h3>
      <p className="ehr-help">{kind === "nursing" ? "Nursing assessment and care plan" : "Assessment and plan"} are required to sign.</p>
      <fieldset className="ehr-input-grid" disabled={save.isPending}>
        <legend className="ehr-sr-only">Note sections</legend>
        {noteSections.map(({ key, doctor, nurse }) => {
          const initial = note?.soap[key];
          return <label key={key}>{kind === "nursing" ? nurse : doctor}
            <textarea name={key} defaultValue={typeof initial === "string" ? initial : undefined} maxLength={8000} rows={4} />
          </label>;
        })}
      </fieldset>
      {save.isError && <p role="alert" className="form-error">{requestError(save.error)}</p>}
      <div className="form-actions">
        <button className="primary-link" type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save draft"}</button>
        <button className="secondary-action" type="button" disabled={save.isPending} onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}

function AddendumEditor({ note, onClose, onReview }: {
  note: EhrNote;
  onClose: () => void;
  onReview: (command: NoteReview) => void;
}) {
  return (
    <form className="identity-form ehr-note-form" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      onReview({ kind: "amend", note, reason: ehrFormText(form, "reason"), addendum: ehrFormText(form, "addendum") });
    }}>
      <h3>New addendum</h3>
      <p className="ehr-help">The signed note and its earlier versions will remain in the chart.</p>
      <label>Reason<textarea name="reason" rows={2} required maxLength={500} /></label>
      <label>Addendum<textarea name="addendum" rows={5} required maxLength={8000} /></label>
      <div className="form-actions">
        <button className="primary-link" type="submit">Review addendum</button>
        <button className="secondary-action" type="button" onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}
