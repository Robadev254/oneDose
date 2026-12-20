import type { DiagnosticOrder, ImagingDetail, ImagingVersion, Study } from "../lib/diagnostics";
import { ehrDateTime, ehrFormText } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import { DiagnosticAction, DiagnosticStatus, PatientIdentityFields, patientConfirmation } from "./diagnostics-actions";

function localSchedule(time: string, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(time));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((value) => value.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

function ScheduleStudy({ api, timezone, onSaved, study }: {
  api: string; timezone: string; onSaved: (message: string) => void; study?: Study;
}) {
  const reschedule = study?.status === "scheduled" && study.scheduledAt !== null;
  return <DiagnosticAction label={reschedule ? "Reschedule study" : "Schedule study"} submit="Save schedule"
    api={reschedule ? `${api}/${study.id}` : api} method={reschedule ? "PATCH" : "POST"} onSaved={onSaved} body={(form) => ({
      scheduledAt: ehrFormText(form, "scheduledAt"),
      ...(reschedule ? { expectedScheduledAt: study.scheduledAt } : {
        accession: ehrFormText(form, "accession"), modality: ehrFormText(form, "modality"),
      }),
    })}>
    <div className="diagnostics-fields">
      {!reschedule && <>
        <label>Accession<input name="accession" defaultValue={study?.accession} readOnly={Boolean(study)} required maxLength={64} autoComplete="off" /></label>
        <label>Modality<input name="modality" defaultValue={study?.modality ?? ""} required maxLength={80} /></label>
      </>}
      <label>Scheduled time ({timezone})<input type="datetime-local" name="scheduledAt"
        defaultValue={study?.scheduledAt ? localSchedule(study.scheduledAt, timezone) : ""} required /></label>
    </div>
  </DiagnosticAction>;
}

function ReportDraft({ api, onSaved, current, edit = false }: {
  api: string; onSaved: (message: string) => void; current?: ImagingVersion; edit?: boolean;
}) {
  const label = edit ? "Edit report draft" : current ? "Create imaging addendum" : "Draft report";
  return <DiagnosticAction label={label} submit="Save report draft" method={edit ? "PATCH" : "POST"}
    api={edit ? `${api}/${current?.id}` : api} onSaved={onSaved} body={(form) => ({
      findings: ehrFormText(form, "findings"), impression: ehrFormText(form, "impression"), critical: form.has("critical"),
      ...(current && (!edit || current.version > 1) ? { reason: ehrFormText(form, "reason") } : {}),
      ...(edit ? { revision: current!.revision } : { previousId: current?.id }),
    })}>
    <label>Findings<textarea name="findings" defaultValue={current?.findings} required maxLength={5000} /></label>
    <label>Impression<textarea name="impression" defaultValue={current?.impression ?? ""} required maxLength={3000} /></label>
    <label className="diagnostics-check"><input name="critical" type="checkbox" defaultChecked={current?.critical} /> Mark as critical</label>
    {current && (!edit || current.version > 1) && <label>Addendum reason<textarea name="reason" defaultValue={edit ? current.reason ?? "" : ""} required maxLength={500} /></label>}
  </DiagnosticAction>;
}

function StudyPanel({ order, study, reports, user, onSaved }: {
  order: DiagnosticOrder; study: Study; reports: ImagingVersion[]; user: SessionUser; onSaved: (message: string) => void;
}) {
  const studiesApi = `radiology/orders/${order.id}/studies`;
  const studyApi = `${studiesApi}/${study.id}`;
  const reportsApi = `${studyApi}/reports`;
  const timezone = user.facility.timezone;
  const time = (value: string) => ehrDateTime(value, timezone);
  const latestRelease = reports.find(({ signedAt }) => signedAt)?.id;
  const performed = ["performed", "reported"].includes(study.status);
  return <article className="diagnostics-card">
    <div className="panel-header"><h3>{study.accession} {study.modality && <span className="ehr-help">· {study.modality}</span>}</h3>
      <DiagnosticStatus status={study.status} /></div>
    {study.scheduledAt && <p>Scheduled for {time(study.scheduledAt)}{study.scheduledBy && ` · ${study.scheduledBy}`}</p>}
    {study.performedAt && <p>Performed {time(study.performedAt)} · {study.performedBy}</p>}
    {study.studyReference && <p>Study reference · {study.studyReference}</p>}
    {["requested", "scheduled"].includes(study.status) && <div className="diagnostics-actions">
      <ScheduleStudy api={studiesApi} timezone={timezone} study={study} onSaved={onSaved} />
      {study.status === "scheduled" && <DiagnosticAction label="Record performance" api={`${studyApi}/perform`} onSaved={onSaved}
        body={(form) => ({ ...patientConfirmation(form), accession: ehrFormText(form, "accession"), studyReference: ehrFormText(form, "studyReference") })}>
        <PatientIdentityFields patient={order} />
        <div className="diagnostics-fields">
          <label>Confirm accession<input name="accession" required maxLength={64} autoComplete="off" /></label>
          <label>Study reference<input name="studyReference" required maxLength={128} /></label>
        </div>
      </DiagnosticAction>}
    </div>}
    {performed && reports.length === 0 && <ReportDraft api={reportsApi} onSaved={onSaved} />}
    {reports.map((report, index) => <section key={report.id} className="diagnostics-version diagnostics-stack">
      <div className="panel-header"><h4>Report v{report.version} · {report.signedAt ? report.id === latestRelease ? "Signed" : "Prior signed version" : "Draft"}</h4>
        {report.critical && <span className="pill status-disabled">Critical</span>}</div>
      <p><strong>Findings</strong><br />{report.findings}</p>
      {report.impression && <p><strong>Impression</strong><br />{report.impression}</p>}
      {report.reason && <p>Addendum reason · {report.reason}</p>}
      {report.authoredBy && <p>Drafted by {report.authoredBy}</p>}
      {report.signedAt && <p>Signed {time(report.signedAt)} · {report.signedBy}</p>}
      {index === 0 && performed && (report.signedAt ?
        <ReportDraft api={reportsApi} current={report} onSaved={onSaved} /> :
        <div className="diagnostics-actions">
          {(!report.authoredById || report.authoredById === user.id) &&
            <ReportDraft key={report.revision} api={reportsApi} current={report} edit onSaved={onSaved} />}
          <DiagnosticAction label="Sign report" submit="Sign and release report" api={`${reportsApi}/${report.id}/sign`}
            body={() => ({ revision: report.revision })} onSaved={onSaved}>
            <p>Release this version to the clinical chart and results inbox.</p>
          </DiagnosticAction>
        </div>)}
    </section>)}
  </article>;
}

export function ImagingOrder({ detail, user, onSaved }: {
  detail: ImagingDetail; user: SessionUser; onSaved: (message: string) => void;
}) {
  return <section className="panel identity-panel diagnostics-stack">
    <div className="panel-header"><h2>Imaging study and reports</h2>
      {detail.studies.length === 0 && <ScheduleStudy api={`radiology/orders/${detail.order.id}/studies`} timezone={user.facility.timezone} onSaved={onSaved} />}
    </div>
    {detail.studies.length === 0 && <p>No study has been scheduled for this order.</p>}
    {detail.studies.map((study) => <StudyPanel key={study.id} order={detail.order} study={study}
      reports={detail.reports.filter(({ studyId }) => studyId === study.id)} user={user} onSaved={onSaved} />)}
  </section>;
}
