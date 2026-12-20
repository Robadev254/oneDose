import { useState } from "react";
import type { FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { Link, NavLink, Navigate, Route, Routes, useParams } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import { ehrDateTime } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import {
  pharmacyFormText, pharmacyKey, pharmacyPath, pharmacyPatientName, pharmacyPrescriptionPath,
  pharmacyPriority, pharmacyQuantity, prescriptionStatus,
} from "../lib/pharmacy";
import type { PharmacyPrescription, PharmacyScope, PrescriptionStatus } from "../lib/pharmacy";
import { PharmacyReview } from "./pharmacy-review";
import { PharmacyStock } from "./pharmacy-stock";
import { WorkspaceUnavailable } from "./module-workspace";
import "./pharmacy.css";

export function Pharmacy({ user }: { user: SessionUser }) {
  const scope = [...pharmacyKey, user.facility.id, user.id];
  return (
    <div className="page-stack">
      <Link className="back-link" to="/"><ArrowLeft size={16} aria-hidden="true" /> Dashboard</Link>
      <header className="page-header"><h1>Pharmacy</h1></header>
      <nav className="view-nav" aria-label="Pharmacy">
        <NavLink to={pharmacyPath} end>Prescription queue</NavLink>
        <NavLink to={`${pharmacyPath}/history`}>Dispense history</NavLink>
        <NavLink to={`${pharmacyPath}/stock`}>Medication stock</NavLink>
      </nav>
      <Routes>
        <Route index element={<PrescriptionQueue key="queue" scope={scope} timezone={user.facility.timezone} />} />
        <Route path="history" element={<PrescriptionQueue key="history" scope={scope} timezone={user.facility.timezone} history />} />
        <Route path="prescriptions/:id" element={<PharmacyPrescriptionRoute scope={scope} timezone={user.facility.timezone} />} />
        <Route path="stock" element={<PharmacyStock scope={scope} timezone={user.facility.timezone} />} />
        <Route path="*" element={<Navigate to={pharmacyPath} replace />} />
      </Routes>
    </div>
  );
}

function PharmacyPrescriptionRoute({ scope, timezone }: { scope: PharmacyScope; timezone: string }) {
  const { id } = useParams();
  return id ? <PharmacyReview key={id} id={id} scope={scope} timezone={timezone} /> : <WorkspaceUnavailable />;
}

function PrescriptionQueue({ scope, timezone, history = false }: { scope: PharmacyScope; timezone: string; history?: boolean }) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<string>(history ? "dispensed" : "open");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ status, page: String(page) });
  if (search) params.set("query", search);

  const queue = useQuery({
    queryKey: [...scope, "prescriptions", status, search, page],
    queryFn: ({ signal }) => requestApi<{ prescriptions: PharmacyPrescription[]; total: number }>(`pharmacy/prescriptions?${params}`, { signal }),
    gcTime: 0,
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = pharmacyFormText(new FormData(event.currentTarget), "query");
    if (next === search && page === 1) void queue.refetch();
    setSearch(next);
    setPage(1);
  }

  return (
    <section className="panel identity-panel" aria-labelledby="pharmacy-list">
      <div className="panel-header">
        <h2 id="pharmacy-list">{history ? "Dispense history" : "Prescription queue"}</h2>
        <button className="secondary-action" type="button" disabled={queue.isFetching} onClick={() => void queue.refetch()}>Refresh</button>
      </div>
      <form className="identity-form pharmacy-filters" onSubmit={submit}>
        <label>Search prescriptions<input name="query" type="search" placeholder="Patient name, MRN, or medication" maxLength={128} autoComplete="off" /></label>
        <label>Status<select value={status} onChange={(event) => { setStatus(event.currentTarget.value); setPage(1); }}>
          {history ? <>
            <option value="dispensed">Dispensed</option>
            <option value="partially_dispensed">Partially dispensed</option>
          </> : <>
            <option value="open">Open prescriptions</option>
            <option value="ordered">Awaiting review</option>
            <option value="verified">Verified</option>
            <option value="held">On hold</option>
            <option value="partially_dispensed">Partially dispensed</option>
            <option value="all">All prescriptions</option>
          </>}
        </select></label>
        <button className="primary-link" type="submit">Search</button>
      </form>
      {queue.isPending && <p role="status">Loading prescriptions…</p>}
      {queue.isError && <p role="alert" className="form-error">{requestError(queue.error)}</p>}
      {queue.isSuccess && <>
        {queue.data.prescriptions.length ? (
          <div className="table-scroll" tabIndex={0} role="region" aria-label={history ? "Dispensed prescriptions" : "Prescriptions"}>
            <table className="identity-table">
              <thead><tr>
                <th scope="col">Patient</th><th scope="col">Medication</th><th scope="col">Priority</th>
                <th scope="col">Status</th><th scope="col">Signed</th><th scope="col">Remaining</th><th scope="col">Action</th>
              </tr></thead>
              <tbody>{queue.data.prescriptions.map((rx) => (
                <tr key={rx.id}>
                  <td><strong>{pharmacyPatientName(rx.patient)}</strong><small className="identity-table-detail">{rx.patient.mrn}</small></td>
                  <td>{rx.item.name}<small className="identity-table-detail">{rx.item.strength ?? rx.item.code}</small></td>
                  <td>{pharmacyPriority[rx.priority]}</td>
                  <td><PrescriptionBadge status={rx.status} /></td>
                  <td><time dateTime={rx.signedAt}>{ehrDateTime(rx.signedAt, timezone)}</time></td>
                  <td>{pharmacyQuantity(rx.remainingQuantity)} {rx.item.unit}</td>
                  <td><Link className="text-link pharmacy-review-link" to={pharmacyPrescriptionPath(rx.id)}
                    aria-label={`Open prescription for ${pharmacyPatientName(rx.patient)}: ${rx.item.name}`}>
                    Open<ChevronRight size={14} aria-hidden="true" />
                  </Link></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="pharmacy-muted">No prescriptions match these filters.</p>}
        <Pagination page={page} total={queue.data.total} onPageChange={setPage} />
      </>}
    </section>
  );
}

function PrescriptionBadge({ status }: { status: PrescriptionStatus }) {
  const tone = status === "verified" || status === "dispensed" ? "status-active"
    : status === "held" || status === "partially_dispensed" ? "status-locked" : "neutral";
  return <span className={`pill ${tone}`}>{prescriptionStatus[status]}</span>;
}
