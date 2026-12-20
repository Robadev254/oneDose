import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import type { SessionUser } from "../lib/identity";
import { displayBirthDate, fullName, usePatientSearch } from "../lib/registration";
import type { PatientSummary } from "../lib/registration";
import { facilityDateTime, schedulingPath } from "../lib/scheduling";
import type { Appointment, QueueTicket, SchedulingOptions, SchedulingScope } from "../lib/scheduling";

export interface BookingFieldsValue {
  departmentId: string;
  staffId: string | null;
  startAt: string;
  endAt: string;
}

export function bookingFields(form: FormData): BookingFieldsValue {
  return {
    departmentId: String(form.get("departmentId") ?? ""),
    staffId: form.get("staffId")?.toString() || null,
    startAt: String(form.get("startAt") ?? ""),
    endAt: String(form.get("endAt") ?? ""),
  };
}

export function DepartmentSelect({ options, value, onChange, exclude, any = false }: {
  options: SchedulingOptions;
  value?: string;
  onChange?: (id: string) => void;
  exclude?: string;
  any?: boolean;
}) {
  return (
    <label>Department
      <select name="departmentId" required={!any} value={value} onChange={onChange ? (event) => onChange(event.target.value) : undefined}>
        <option value="">{any ? "All departments" : "Choose a department"}</option>
        {options.departments.filter(({ id }) => id !== exclude).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
  );
}

export function BookingFields({ options, initial, date }: {
  options: SchedulingOptions;
  initial?: BookingFieldsValue;
  date: string;
}) {
  const [departmentId, setDepartment] = useState(initial?.departmentId ?? "");
  const [staffId, setStaff] = useState(initial?.staffId ?? "");
  const clinicians = options.clinicians.filter((clinician) => !clinician.departmentId || clinician.departmentId === departmentId);
  const formerClinician = staffId && !clinicians.some(({ id }) => id === staffId);
  return (
    <>
      <div className="scheduling-fields">
        <DepartmentSelect options={options} value={departmentId} onChange={(id) => { setDepartment(id); setStaff(""); }} />
        <label>Clinician
          <select name="staffId" value={staffId} onChange={(event) => setStaff(event.target.value)} disabled={!departmentId}>
            <option value="">Department booking</option>
            {formerClinician && <option value={staffId}>Current clinician unavailable</option>}
            {clinicians.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
      </div>
      <div className="scheduling-fields">
        <label>Starts<input type="datetime-local" name="startAt" defaultValue={initial?.startAt ?? `${date}T09:00`} required /></label>
        <label>Ends<input type="datetime-local" name="endAt" defaultValue={initial?.endAt ?? `${date}T09:30`} required /></label>
      </div>
    </>
  );
}

function PatientPicker({ scope, onSelect }: {
  scope: SchedulingScope;
  onSelect: (patient: PatientSummary) => void;
}) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const query = usePatientSearch([...scope, "patient-picker"], search, page, Boolean(search));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("search") ?? "").trim();
    if (value === search && page === 1) void query.refetch();
    else {
      setSearch(value);
      setPage(1);
    }
  }

  return (
    <section className="panel identity-panel" aria-labelledby="pick-scheduling-patient">
      <h2 id="pick-scheduling-patient">Find a patient</h2>
      <form className="identity-form compact-search" onSubmit={submit}>
        <label>Patient name or MRN<input name="search" type="search" required maxLength={128} /></label>
        <button className="secondary-action" type="submit">Search</button>
      </form>
      {search && query.isPending && <p role="status">Finding patients…</p>}
      {query.isError && <p className="form-error" role="alert">{requestError(query.error)}</p>}
      {search && query.data && (
        <>
          {query.data.patients.length ? (
            <ul className="scheduling-patient-results">
              {query.data.patients.map((patient) => (
                <li key={patient.id}>
                  <div><strong>{fullName(patient)}</strong><small>{patient.mrn} · Date of birth {displayBirthDate(patient.dob)}</small></div>
                  {patient.status === "active" ? (
                    <button type="button" className="secondary-action" onClick={() => onSelect(patient)}
                      aria-label={`Select ${fullName(patient)} (${patient.mrn})`}>Select</button>
                  ) : <span className="pill neutral">{patient.status === "deceased" ? "Deceased" : "Merged record"}</span>}
                </li>
              ))}
            </ul>
          ) : <p>No patients matched your search.</p>}
          <Pagination page={page} total={query.data.total} onPageChange={setPage} />
        </>
      )}
    </section>
  );
}

export function SchedulingIntake({ user, scope, options, walkIn = false }: {
  user: SessionUser;
  scope: SchedulingScope;
  options: SchedulingOptions;
  walkIn?: boolean;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const [selectedPatient, setPatient] = useState<PatientSummary | null>();
  const patientId = (location.state as { patientId?: string } | null)?.patientId;
  const initialPatient = useQuery({
    queryKey: [...scope, "intake-patient", patientId],
    queryFn: ({ signal }) => requestApi<PatientSummary>(`patients/${encodeURIComponent(patientId ?? "")}`, { signal }),
    enabled: Boolean(patientId) && selectedPatient === undefined,
    gcTime: 0,
  });
  const patient = selectedPatient === undefined && initialPatient.data?.status === "active"
    ? initialPatient.data : selectedPatient;
  const loadingPatient = Boolean(patientId) && selectedPatient === undefined && initialPatient.isPending;
  const today = facilityDateTime(new Date(), user.facility.timezone).slice(0, 10);
  const selectedDate = params.get("date");
  const date = selectedDate && /^\d{4}-\d{2}-\d{2}$/.test(selectedDate) && selectedDate >= today ? selectedDate : today;
  const title = walkIn ? "Walk-in check-in" : "Book appointment";
  const returnPath = walkIn ? `${schedulingPath}/queues` : schedulingPath;
  const save = useMutation({
    gcTime: 0,
    mutationFn: async (fields: FormData): Promise<Appointment | QueueTicket> => walkIn
      ? requestApi<QueueTicket>("scheduling/walk-ins", {
        method: "POST", body: { patientId: patient?.id, departmentId: fields.get("departmentId") },
      })
      : requestApi<Appointment>("scheduling/appointments", {
        method: "POST", body: { patientId: patient?.id, ...bookingFields(fields) },
      }),
    onSuccess: (record) => {
      void client.invalidateQueries({ queryKey: scope });
      const day = "serviceDay" in record ? record.serviceDay
        : facilityDateTime(new Date(record.startAt), user.facility.timezone).slice(0, 10);
      navigate(`${returnPath}?date=${day}`, {
        state: { notice: "number" in record ? `Check-in confirmed. Ticket ${record.number}.` : "Appointment booked." },
      });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (patient && !save.isPending) save.mutate(new FormData(event.currentTarget));
  }

  return (
    <>
      <div className="page-header">
        <div><h2>{title}</h2><p className="page-subtitle">{walkIn ? "Check a registered patient into a service queue." : `Enter times in ${user.facility.timezone}.`}</p></div>
        <Link className="secondary-action" to={returnPath}>Back to {walkIn ? "queues" : "appointments"}</Link>
      </div>
      {loadingPatient && <p role="status">Loading patient record…</p>}
      {selectedPatient === undefined && initialPatient.isError && <p className="form-error" role="alert">{requestError(initialPatient.error)}</p>}
      {selectedPatient === undefined && initialPatient.data && initialPatient.data.status !== "active" &&
        <p role="alert">This patient record is inactive. Select an active record.</p>}
      {!patient ? !loadingPatient && <PatientPicker scope={scope} onSelect={setPatient} /> : (
        <section className="panel identity-panel" aria-labelledby="scheduling-patient">
          <div className="panel-header">
            <div>
              <h3 id="scheduling-patient">{fullName(patient)}</h3>
              <p>{patient.mrn} · Date of birth {displayBirthDate(patient.dob)}</p>
            </div>
            <button type="button" className="secondary-action" disabled={save.isPending}
              onClick={() => { save.reset(); setPatient(null); }}>Change patient</button>
          </div>
          <form className="identity-form" onSubmit={submit}>
            {walkIn ? <DepartmentSelect options={options} /> : <BookingFields options={options} date={date} />}
            {save.isError && <p role="alert" className="form-error">{requestError(save.error)}</p>}
            <button className="primary-link" type="submit" disabled={save.isPending || options.departments.length === 0}>
              {save.isPending ? "Saving…" : walkIn ? "Check in patient" : "Confirm booking"}
            </button>
          </form>
        </section>
      )}
    </>
  );
}
