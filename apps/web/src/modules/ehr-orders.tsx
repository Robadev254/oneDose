import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardPlus, Pill } from "lucide-react";
import { Pagination } from "../components/pagination";
import { ApiError, requestApi, requestError } from "../lib/api";
import { ehrDateTime, ehrKey, ehrPatientName, ehrVisitApi, isEhrVisitWritable } from "../lib/ehr";
import type { EhrAllergy, EhrVisit } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import { DiagnosticResults, NursingSpecimens } from "./ehr-diagnostics";
import "./ehr-orders.css";

const kinds = { lab: "Laboratory", imaging: "Imaging", procedure: "Procedure", drug: "Prescription" } as const;
type OrderKind = keyof typeof kinds;
const priorities = { 1: "Urgent", 2: "Priority", 3: "Routine" } as const;
type OrderPriority = keyof typeof priorities;

interface CatalogueItem {
  id: string;
  code: string;
  name: string;
  kind: OrderKind;
  unit: string | null;
  form: string | null;
  strength: string | null;
}

interface Prescription {
  id: string;
  dose: string;
  unit: string;
  route: string;
  frequency: string;
  durationDays: number | null;
  quantity: number | string;
  dispensedQuantity: number;
  holdReason: string | null;
  status: string;
}

interface Order {
  id: string;
  kind: OrderKind;
  name: string;
  status: string;
  priority: OrderPriority;
  createdAt: string;
  signedAt: string | null;
  author: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  prescription: Prescription | null;
}

type Scope = readonly string[];
const statusTitle = (status: string) => status.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());

function CatalogueSearch({ kind, scope, onSelect }: { kind: OrderKind; scope: Scope; onSelect: (item: CatalogueItem) => void }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const filters = new URLSearchParams({ kind, page: String(page) });
  if (search) filters.set("query", search);
  const catalogue = useQuery({
    queryKey: [...scope, "catalogue", kind, search, page],
    queryFn: ({ signal }) => requestApi<{ items: CatalogueItem[]; total: number }>(`ehr/order-catalogue?${filters}`, { signal }),
    gcTime: 0,
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("search") ?? "").trim();
    if (search === value && page === 1) {
      void catalogue.refetch();
      return;
    }
    setSearch(value);
    setPage(1);
  }

  return (
    <>
      <form className="identity-form compact-search" onSubmit={submit}>
        <label>Search by name or code<input name="search" type="search" maxLength={128} /></label>
        <button className="secondary-action" type="submit">Search catalogue</button>
      </form>
      {catalogue.isPending && <p role="status">Loading catalogue…</p>}
      {catalogue.isError && <p role="alert" className="form-error">{requestError(catalogue.error)}</p>}
      {catalogue.data?.items.length === 0 && <p>No catalogue entries match this selection.</p>}
      {catalogue.data && catalogue.data.items.length > 0 && <ul className="ehr-catalogue-list">
        {catalogue.data.items.map((item) => <li key={item.id}>
          <div><strong>{item.name}</strong><small>{[item.code, item.form, item.strength].filter(Boolean).join(" · ")}</small></div>
          <button type="button" className="secondary-action" aria-label={`Select ${item.name}`} onClick={() => onSelect(item)}>Select</button>
        </li>)}
      </ul>}
      {catalogue.data && <Pagination page={page} total={catalogue.data.total} onPageChange={setPage} />}
    </>
  );
}

function OrderComposer({ visit, scope, allergies, onSigned, onClose }: {
  visit: EhrVisit;
  scope: Scope;
  allergies: EhrAllergy[];
  onSigned: () => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<OrderKind>("lab");
  const [item, setItem] = useState<CatalogueItem | null>(null);
  const activeAllergies = allergies.filter(({ status }) => status === "active");
  const reviewVersion = activeAllergies.map(({ id }) => id).sort().join(",");
  const lastRequest = useRef<{ payload: string; id: string } | null>(null);
  const client = useQueryClient();
  const sign = useMutation({
    gcTime: 0,
    mutationFn: (body: object) => requestApi<Order>(`${ehrVisitApi(visit.id)}/orders`, { method: "POST", body }),
    onSuccess: onSigned,
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) void client.invalidateQueries({ queryKey: ehrKey });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!item || sign.isPending) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "").trim();
    const priority = Number(value("priority"));
    const duration = value("durationDays");
    const body = kind === "drug" ? {
      kind, itemId: item.id, priority, dose: value("dose"), route: value("route"),
      frequency: value("frequency"), durationDays: duration ? Number(duration) : null,
      quantity: Number(value("quantity")), allergiesReviewed: form.has("allergiesReviewed"),
      reviewedAllergyIds: activeAllergies.map(({ id }) => id).sort(),
    } : { kind, serviceId: item.id, priority };
    const payload = JSON.stringify(body);
    if (lastRequest.current?.payload !== payload) lastRequest.current = { payload, id: crypto.randomUUID() };
    sign.mutate({ ...body, requestId: lastRequest.current.id });
  }

  return (
    <section className="panel identity-panel" aria-labelledby="order-composer-heading">
      <div className="panel-header">
        <div>
          <h3 id="order-composer-heading">New clinical order</h3>
          <p>{ehrPatientName(visit.patient)} · {visit.patient.mrn}</p>
        </div>
        <button type="button" className="secondary-action" disabled={sign.isPending} onClick={onClose}>Close</button>
      </div>
      <div className="identity-form">
        <label>Order type<select value={kind} disabled={sign.isPending} onChange={(event) => {
          setKind(event.target.value as OrderKind);
          setItem(null);
          sign.reset();
        }}>
          {Object.entries(kinds).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select></label>
      </div>
      {!item ? <CatalogueSearch key={kind} scope={scope} kind={kind} onSelect={setItem} /> : (
        <>
          <div className="ehr-selected-order">
            <div><strong>{item.name}</strong><small>{[item.code, item.form, item.strength].filter(Boolean).join(" · ")}</small></div>
            <button type="button" className="secondary-action" disabled={sign.isPending}
              onClick={() => { setItem(null); sign.reset(); }}>Change selection</button>
          </div>
          <form className="identity-form ehr-order-form" onSubmit={submit}>
            <fieldset disabled={sign.isPending} className="ehr-order-fields">
              <label>Priority<select name="priority" defaultValue="3">
                {([3, 2, 1] as const).map((priority) => <option value={priority} key={priority}>{priorities[priority]}</option>)}
              </select></label>
              {kind === "drug" && <>
                <div className="ehr-prescription-fields">
                  <label>Dose and unit<input name="dose" maxLength={200} required /></label>
                  <label>Route<input name="route" maxLength={100} required /></label>
                  <label>Frequency<input name="frequency" maxLength={200} required /></label>
                  <label>Duration in days (optional)<input type="number" name="durationDays" min={1} max={2147483647} step={1} /></label>
                  <label>Quantity{item.unit ? ` (${item.unit})` : ""}<input type="number" name="quantity" min=".001" max="99999999999.999" step=".001" required /></label>
                </div>
                <div className="ehr-allergy-review">
                  <strong>Documented allergies</strong>
                  {activeAllergies.length > 0 ? <ul>{activeAllergies.map((allergy) => (
                    <li key={allergy.id}>{allergy.substance}{allergy.reaction ? ` · ${allergy.reaction}` : ""}</li>
                  ))}</ul> : <p>No active allergies recorded.</p>}
                  <label className="form-checkbox" key={reviewVersion}>
                    <input type="checkbox" name="allergiesReviewed" required /> I reviewed this patient’s documented allergies.
                  </label>
                </div>
              </>}
            </fieldset>
            {sign.isError && <p role="alert" className="form-error">{requestError(sign.error)}</p>}
            <button className="primary-link" type="submit" disabled={sign.isPending}>
              {sign.isPending ? "Signing…" : kind === "drug" ? "Sign prescription" : "Sign order"}
            </button>
          </form>
        </>
      )}
    </section>
  );
}

function CancelOrder({ visitId, order, afterCancel, onClose }: {
  visitId: string;
  order: Order;
  afterCancel: () => void;
  onClose: () => void;
}) {
  const cancel = useMutation({
    gcTime: 0,
    mutationFn: (reason: string) => requestApi<Order>(`${ehrVisitApi(visitId)}/orders/${order.id}`, {
      method: "PATCH", body: { action: "cancel", reason },
    }),
    onSuccess: afterCancel,
  });
  return (
    <section className="panel identity-panel" aria-labelledby="cancel-ehr-order-heading">
      <h3 id="cancel-ehr-order-heading">Cancel {order.name}</h3>
      <form className="identity-form" onSubmit={(event) => {
        event.preventDefault();
        if (!cancel.isPending) cancel.mutate(String(new FormData(event.currentTarget).get("reason") ?? "").trim());
      }}>
        <label>Cancellation reason<textarea name="reason" rows={2} maxLength={500} required readOnly={cancel.isPending} /></label>
        {cancel.isError && <p role="alert" className="form-error">{requestError(cancel.error)}</p>}
        <div className="form-actions">
          <button className="primary-link" type="submit" disabled={cancel.isPending}>{cancel.isPending ? "Cancelling…" : "Confirm cancellation"}</button>
          <button className="secondary-action" type="button" disabled={cancel.isPending} onClick={onClose}>Keep order</button>
        </div>
      </form>
    </section>
  );
}

function VisitOrders({ user, visit, allergies, scope, formatTime }: {
  user: SessionUser;
  visit: EhrVisit;
  allergies: EhrAllergy[];
  scope: Scope;
  formatTime: (time: string) => string;
}) {
  const [writing, setWriting] = useState(false);
  const [cancelling, setCancelling] = useState<Order | null>(null);
  const [notice, setNotice] = useState("");
  const client = useQueryClient();
  const orders = useQuery({
    queryKey: [...scope, "orders"],
    queryFn: ({ signal }) => requestApi<{ orders: Order[] }>(`${ehrVisitApi(visit.id)}/orders`, { signal }),
    gcTime: 0,
  });
  const canWrite = user.role === "doctor" && isEhrVisitWritable(visit);
  const canCancel = user.role === "doctor" && visit.status !== "cancelled";

  function refresh(message: string) {
    setNotice(message);
    setWriting(false);
    setCancelling(null);
    void client.invalidateQueries({ queryKey: [...scope, "orders"] });
  }

  return (
    <div className="page-stack">
      <section className="panel identity-panel" aria-labelledby="visit-orders-heading">
        <div className="panel-header">
          <h2 id="visit-orders-heading">Orders & prescriptions</h2>
          {canWrite && !writing && <button type="button" className="primary-link" onClick={() => {
            setNotice(""); setCancelling(null); setWriting(true);
          }}><ClipboardPlus size={17} aria-hidden="true" /> New order</button>}
        </div>
        {notice && <p role="status" className="form-success">{notice}</p>}
        {orders.isPending && <p role="status">Loading orders…</p>}
        {orders.isError && <p role="alert" className="form-error">{requestError(orders.error)}</p>}
        {orders.data?.orders.length === 0 && <p>No orders have been recorded for this visit.</p>}
        {orders.data && orders.data.orders.length > 0 && <div className="table-scroll" tabIndex={0} role="region" aria-label="Visit orders">
          <table className="identity-table">
            <thead><tr><th scope="col">Order</th><th scope="col">Priority</th><th scope="col">Status</th><th scope="col">Author</th><th scope="col">Actions</th></tr></thead>
            <tbody>{orders.data.orders.map((order) => <tr key={order.id}>
              <td><strong>{order.name}</strong><small className="identity-table-detail">{kinds[order.kind]}</small>
                {order.prescription && <div className="ehr-prescription-summary"><Pill size={14} aria-hidden="true" />
                  <p>{order.prescription.dose} · {order.prescription.route} · {order.prescription.frequency}
                    {order.prescription.durationDays !== null && ` · ${order.prescription.durationDays} days`}
                    <small>Quantity {order.prescription.quantity} {order.prescription.unit}</small>
                    {order.prescription.dispensedQuantity > 0 && <small>Dispensed {order.prescription.dispensedQuantity} {order.prescription.unit}</small>}
                  </p>
                </div>}
              </td>
              <td>{priorities[order.priority]}</td>
              <td><span className="pill neutral">{statusTitle(order.prescription?.status ?? order.status)}</span>
                {order.cancellationReason && <small className="identity-table-detail">{order.cancellationReason}</small>}
                {order.prescription?.holdReason && <small className="identity-table-detail">{order.prescription.holdReason}</small>}
              </td>
              <td>{order.author ?? "Unknown"}<small className="identity-table-detail">
                {order.signedAt ? "Signed " : "Recorded "}
                <time dateTime={order.signedAt ?? order.createdAt}>{formatTime(order.signedAt ?? order.createdAt)}</time>
              </small></td>
              <td>{canCancel && order.status === "ordered" && (!order.prescription ||
                (["ordered", "held"].includes(order.prescription.status) && order.prescription.dispensedQuantity === 0)) &&
                <button type="button" className="secondary-action" aria-label={`Cancel ${order.name}`}
                  onClick={() => { setNotice(""); setWriting(false); setCancelling(order); }}>Cancel</button>}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      </section>
      {user.role === "nurse" && visit.status !== "cancelled" && orders.data?.orders
        .filter((order) => order.kind === "lab" && order.signedAt && order.status !== "cancelled")
        .map((order) => <NursingSpecimens key={order.id} visit={visit} order={order} scope={scope} onSaved={setNotice} />)}
      {writing && canWrite && <OrderComposer visit={visit} scope={scope} allergies={allergies}
        onSigned={() => refresh("Order signed.")} onClose={() => setWriting(false)} />}
      {cancelling && canCancel && <CancelOrder key={cancelling.id} visitId={visit.id} order={cancelling}
        afterCancel={() => refresh("Order cancelled.")} onClose={() => setCancelling(null)} />}
    </div>
  );
}

export function EhrOrders({ user, visit, allergies, view }: {
  user: SessionUser;
  visit: EhrVisit;
  allergies: EhrAllergy[];
  view: "orders" | "results";
}) {
  const scope = [...ehrKey, user.facility.id, user.id, "visit", visit.id];
  const formatTime = (time: string) => ehrDateTime(time, user.facility.timezone);
  return view === "results"
    ? <DiagnosticResults key={visit.id} visit={visit} scope={scope} user={user} />
    : <VisitOrders key={visit.id} user={user} visit={visit} allergies={allergies} scope={scope} formatTime={formatTime} />;
}
