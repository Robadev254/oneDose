import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import { amountLabel, amountMinor, billingText, useBillingAction } from "../lib/billing";
import type { BillingScope, BillingShift } from "../lib/billing";
import { ehrDateTime } from "../lib/ehr";

export function CashShifts({ scope, cashier, timezone }: { scope: BillingScope; cashier: boolean; timezone: string }) {
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState("");
  const current = useQuery({
    queryKey: [...scope, "shifts", "current"], enabled: cashier, gcTime: 0,
    queryFn: ({ signal }) => requestApi<{ shift: BillingShift | null }>("billing/shifts/current", { signal }),
  });
  const history = useQuery({
    queryKey: [...scope, "shifts", page], gcTime: 0,
    queryFn: ({ signal }) => requestApi<{ shifts: BillingShift[]; total: number }>(`billing/shifts?page=${page}`, { signal }),
  });
  const save = useBillingAction<BillingShift>(scope, (shift) => {
    setNotice(shift.closedAt ? "Cash shift closed." : "Cash shift opened.");
    setPage(1);
  });
  const shift = current.data?.shift;

  return (
    <div className="page-stack">
      {notice && <p role="status" className="form-success">{notice}</p>}
      {cashier && <section className="panel identity-panel" aria-labelledby="current-cash-shift">
        <h2 id="current-cash-shift">{shift ? "Open cash shift" : "Current cash shift"}</h2>
        {current.isPending && <p role="status">Loading cash shift…</p>}
        {current.isError && <p role="alert" className="form-error">{requestError(current.error)}</p>}
        {shift && <dl className="billing-summary">
          <div><dt>Opening cash</dt><dd>{amountLabel(shift.openingMinor)}</dd></div>
          <div><dt>Cash collected</dt><dd>{amountLabel(shift.cashMinor)}</dd></div>
          <div><dt>Manual M-Pesa</dt><dd>{amountLabel(shift.mpesaMinor)}</dd></div>
          <div><dt>Expected drawer</dt><dd>{amountLabel(shift.expectedMinor)}</dd></div>
        </dl>}
        {current.isSuccess && <form key={shift?.id ?? "open"} className="identity-form" onSubmit={(event) => {
          event.preventDefault();
          if (save.isPending) return;
          setNotice("");
          const fields = new FormData(event.currentTarget);
          save.mutate({
            path: shift ? `shifts/${shift.id}/close` : "shifts", idempotent: !shift,
            body: () => shift
              ? { countedMinor: amountMinor(billingText(fields, "cash")), note: billingText(fields, "note") || undefined }
              : { openingMinor: amountMinor(billingText(fields, "cash")) },
          });
        }}>
          <label>{shift ? "Counted cash (KES)" : "Opening cash (KES)"}
            <input name="cash" inputMode="decimal" maxLength={13} required />
          </label>
          {shift && <label>Cash difference reason, if needed<textarea name="note" rows={3} maxLength={500} /></label>}
          {save.isError && <p role="alert" className="form-error">{requestError(save.error)}</p>}
          <button type="submit" className="primary-link" disabled={save.isPending}>{shift ? "Close cash shift" : "Open cash shift"}</button>
        </form>}
      </section>}
      <section className="panel identity-panel" aria-labelledby="cash-shift-history">
        <h2 id="cash-shift-history">Cash shift history</h2>
        {history.isPending && <p role="status">Loading cash shifts…</p>}
        {history.isError && <p role="alert" className="form-error">{requestError(history.error)}</p>}
        {history.data && <>
          {history.data.shifts.length ? <div className="table-scroll" role="region" aria-label="Cash reconciliation" tabIndex={0}>
            <table className="identity-table">
              <thead><tr><th scope="col">Cashier and shift</th><th scope="col">Cash</th><th scope="col">Manual M-Pesa</th>
                <th scope="col">Expected</th><th scope="col">Counted</th><th scope="col">Difference</th></tr></thead>
              <tbody>{history.data.shifts.map((record) => <tr key={record.id}>
                <td>{record.cashier}<small className="identity-table-detail">{ehrDateTime(record.openedAt, timezone)}
                  {record.closedAt ? ` · Closed ${ehrDateTime(record.closedAt, timezone)}` : " · Open"}</small></td>
                <td>{amountLabel(record.cashMinor)}</td><td>{amountLabel(record.mpesaMinor)}</td><td>{amountLabel(record.expectedMinor)}</td>
                <td>{record.countedMinor === null ? "—" : amountLabel(record.countedMinor)}</td>
                <td>{record.differenceMinor === null ? "—" : amountLabel(record.differenceMinor)}
                  {record.note && <small className="identity-table-detail">{record.note}</small>}</td>
              </tr>)}</tbody>
            </table>
          </div> : <p>No cash shifts on this page.</p>}
          <Pagination page={page} total={history.data.total} onPageChange={setPage} />
        </>}
      </section>
    </div>
  );
}
