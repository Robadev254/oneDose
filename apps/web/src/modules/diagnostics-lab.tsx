import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import type { LabDetail, LabVersion, Specimen } from "../lib/diagnostics";
import { ehrDateTime, ehrFormText } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import { CollectSpecimen, DiagnosticAction, DiagnosticStatus } from "./diagnostics-actions";
import type { DiagnosticScope } from "./diagnostics-actions";

interface Analyte {
  id: string; code: string; name: string; unit: string | null; refLow: string | null; refHigh: string | null;
}
const criticalFlag = (flag: string | null) => flag === "LL" || flag === "HH";

function AnalytePicker({ scope, onSelect, disabledIds }: {
  scope: DiagnosticScope; onSelect: (item: Analyte) => void; disabledIds: string[];
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const filters = new URLSearchParams({ query, page: String(page) });
  const list = useQuery({
    queryKey: [...scope, "analytes", query, page],
    queryFn: ({ signal }) => requestApi<{ analytes: Analyte[]; total: number }>(`lab/analytes?${filters}`, { signal }),
    gcTime: 0,
  });
  return <div className="diagnostics-stack">
    <label>Find analyte<input type="search" value={query} maxLength={128} onChange={(event) => { setQuery(event.target.value); setPage(1); }} /></label>
    {list.isPending && <p role="status">Finding analytes…</p>}
    {list.isError && <p role="alert" className="form-error">{requestError(list.error)}</p>}
    {list.data?.analytes.length === 0 && <p>No analytes match.</p>}
    {list.data?.analytes.map((item) => <button type="button" className="secondary-action" key={item.id}
      disabled={disabledIds.includes(item.id)} onClick={() => onSelect(item)}>{item.name} · {item.code}</button>)}
    {list.data && <Pagination page={page} total={list.data.total} onPageChange={setPage} />}
  </div>;
}

function LabDraft({ api, scope, onSaved, versions, current, edit = false }: {
  api: string; scope: DiagnosticScope; onSaved: (message: string) => void;
  versions: LabVersion[]; current?: LabVersion; edit?: boolean;
}) {
  const [analyte, setAnalyte] = useState<Analyte | null>(null);
  const label = edit ? "Edit result draft" : current ? "Amend verified result" : "Enter result";
  return <DiagnosticAction label={label} submit="Save result draft" method={edit ? "PATCH" : "POST"}
    api={edit ? `${api}/${current?.id}` : api} canSubmit={Boolean(current || analyte)} onSaved={(message) => { setAnalyte(null); onSaved(message); }}
    body={(form) => ({
      value: ehrFormText(form, "value"), flag: ehrFormText(form, "flag") || null,
      ...(current && (!edit || current.version > 1) ? { reason: ehrFormText(form, "reason") } : {}),
      ...(edit ? { revision: current!.revision } : { analyteId: current?.analyteId ?? analyte?.id, previousId: current?.id }),
    })}>
    {current || analyte ? <>
      <p><strong>{current?.analyte ?? analyte?.name}</strong> · {current?.unit ?? analyte?.unit ?? "No unit"} · Reference {current?.refLow ?? analyte?.refLow ?? "—"} to {current?.refHigh ?? analyte?.refHigh ?? "—"}</p>
      {!current && <button type="button" className="secondary-action" onClick={() => setAnalyte(null)}>Change analyte</button>}
    </> : <AnalytePicker scope={scope} onSelect={setAnalyte} disabledIds={versions.map(({ analyteId }) => analyteId)} />}
    <div className="diagnostics-fields">
      <label>Result value<input name="value" defaultValue={current?.value} required maxLength={250} /></label>
      <label>Flag<select name="flag" defaultValue={current?.flag ?? ""}>
        <option value="">Unflagged</option><option value="N">Normal</option><option value="L">Low</option>
        <option value="H">High</option><option value="LL">Critical low</option><option value="HH">Critical high</option>
      </select></label>
    </div>
    {current && (!edit || current.version > 1) && <label>Amendment reason<textarea name="reason" required maxLength={500} defaultValue={edit ? current.reason ?? "" : ""} /></label>}
  </DiagnosticAction>;
}

function SpecimenPanel({ specimen, versions, detail, user, scope, onSaved, onPreviewLabel }: {
  specimen: Specimen; versions: LabVersion[]; detail: LabDetail; user: SessionUser; scope: DiagnosticScope; onSaved: (message: string) => void;
  onPreviewLabel: (specimen: Specimen) => void;
}) {
  const specimensApi = `lab/orders/${detail.order.id}/specimens`;
  const specimenApi = `${specimensApi}/${specimen.id}`;
  const resultsApi = `${specimenApi}/results`;
  const latest = versions.filter((version, index) => versions.findIndex(({ analyteId }) => analyteId === version.analyteId) === index);
  const time = (value: string) => ehrDateTime(value, user.facility.timezone);

  return <article className="diagnostics-card">
    <div className="panel-header"><h3>{specimen.label} <span className="ehr-help">· {specimen.type}</span></h3><DiagnosticStatus status={specimen.status} /></div>
    {specimen.collectedAt && <p>Collected {time(specimen.collectedAt)}{specimen.collectedBy && ` · ${specimen.collectedBy}`}</p>}
    {specimen.receivedAt && <p>Received {time(specimen.receivedAt)} · {specimen.receivedBy}</p>}
    {specimen.rejectionReason && <p>Rejected {specimen.rejectedAt && time(specimen.rejectedAt)} · {specimen.rejectedBy} · {specimen.rejectionReason}</p>}
    {specimen.replacesId && <p>Replaces {detail.specimens.find(({ id }) => id === specimen.replacesId)?.label}</p>}
    {specimen.collectedAt && (specimen.status === "collected" || specimen.status === "received") &&
      <button type="button" className="secondary-action" onClick={() => onPreviewLabel(specimen)}>Preview specimen label</button>}
    {specimen.status === "collected" && <div className="diagnostics-actions">
      {(["receive", "reject"] as const).map((action) => <DiagnosticAction key={action} label={action === "receive" ? "Receive specimen" : "Reject specimen"}
        api={specimenApi} method="PATCH" onSaved={onSaved} body={(form) => ({
          action, label: ehrFormText(form, "label"), ...(action === "reject" && { reason: ehrFormText(form, "reason") }),
        })}>
        <label>Confirm specimen label<input name="label" required maxLength={64} autoComplete="off" /></label>
        {action === "reject" && <label>Rejection reason<textarea name="reason" required maxLength={500} /></label>}
      </DiagnosticAction>)}
    </div>}
    {specimen.status === "rejected" && !detail.specimens.some(({ replacesId }) => replacesId === specimen.id) &&
      <CollectSpecimen patient={detail.order} api={specimensApi} onSaved={onSaved} replaces={specimen} />}
    {specimen.status === "received" && <LabDraft api={resultsApi} scope={scope} versions={latest} onSaved={onSaved} />}
    {versions.length > 0 && <div className="diagnostics-stack">
      {versions.map((version) => {
        const isLatest = latest.some(({ id }) => id === version.id);
        const isCurrentRelease = versions.find(({ analyteId, verifiedAt }) => analyteId === version.analyteId && verifiedAt)?.id === version.id;
        return <section className="diagnostics-version" key={version.id}>
          <h4>{version.analyte} · v{version.version} · {version.verifiedAt ? isCurrentRelease ? "Verified" : "Prior verified version" : "Draft"}</h4>
          <p><strong>{version.value} {version.unit}</strong>{version.flag && ` · Flag ${version.flag}`} {criticalFlag(version.flag) && <span className="pill status-disabled">Critical</span>}</p>
          {version.refLow !== null || version.refHigh !== null ? <p>Reference {version.refLow ?? "—"} to {version.refHigh ?? "—"}</p> : null}
          <p>Entered {time(version.enteredAt)} · {version.enteredBy}</p>
          {version.verifiedAt && <p>Verified {time(version.verifiedAt)} · {version.verifiedBy}</p>}
          {version.reason && <p>Amendment reason · {version.reason}</p>}
          {isLatest && specimen.status === "received" && (version.verifiedAt ?
            <LabDraft api={resultsApi} scope={scope} versions={latest} current={version} onSaved={onSaved} /> :
            version.enteredById === user.id ?
              <><p className="ehr-help">Verification requires a second lab user.</p><LabDraft key={version.revision} api={resultsApi} scope={scope} versions={latest} current={version} edit onSaved={onSaved} /></> :
              <DiagnosticAction label="Verify result" submit="Release verified result" api={`${resultsApi}/${version.id}/verify`}
                body={() => ({ revision: version.revision })} onSaved={onSaved}>
                <p>Release this version to the clinical chart and results inbox.</p>
              </DiagnosticAction>)}
        </section>;
      })}
    </div>}
  </article>;
}

function SpecimenLabel({ specimen, order, user, onClose }: {
  specimen: Specimen; order: LabDetail["order"]; user: SessionUser; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  return createPortal(
    <dialog ref={dialog} className="panel identity-panel specimen-label-dialog" aria-labelledby="specimen-label-heading" onClose={onClose}>
      <h2 id="specimen-label-heading">Specimen label</h2>
      <div className="specimen-label">
        <p>{user.facility.name}</p>
        <p><strong>{specimen.label}</strong></p>
        <p>{order.patientName}</p>
        <p>MRN {order.mrn}</p>
        <p>{specimen.type}</p>
        {specimen.collectedAt && <p>Collected {ehrDateTime(specimen.collectedAt, user.facility.timezone)}</p>}
      </div>
      <div className="form-actions">
        <button type="button" className="primary-link" onClick={() => window.print()}>Print label</button>
        <button type="button" className="secondary-action" onClick={() => dialog.current?.close()}>Close</button>
      </div>
    </dialog>, document.body,
  );
}

export function LabOrder({ detail, user, scope, onSaved }: {
  detail: LabDetail; user: SessionUser; scope: DiagnosticScope; onSaved: (message: string) => void;
}) {
  const [labelId, setLabelId] = useState<string | null>(null);
  const label = detail.specimens.find(({ id, status }) => id === labelId && (status === "collected" || status === "received"));
  return <section className="panel identity-panel diagnostics-stack">
    <div className="panel-header"><h2>Specimens and results</h2>
      <CollectSpecimen patient={detail.order} api={`lab/orders/${detail.order.id}/specimens`} onSaved={onSaved} />
    </div>
    {detail.specimens.length === 0 && <p>No specimen has been collected for this order.</p>}
    {detail.specimens.map((specimen) => <SpecimenPanel key={specimen.id} specimen={specimen}
      versions={detail.results.filter(({ specimenId }) => specimenId === specimen.id)} detail={detail} user={user} scope={scope}
      onSaved={onSaved} onPreviewLabel={({ id }) => setLabelId(id)} />)}
    {label && <SpecimenLabel specimen={label} order={detail.order} user={user} onClose={() => setLabelId(null)} />}
  </section>;
}
