import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PackagePlus } from "lucide-react";
import { Pagination } from "../components/pagination";
import { commandFor, requestApi, requestError } from "../lib/api";
import { ehrDateTime } from "../lib/ehr";
import { pharmacyFormText, pharmacyQuantity } from "../lib/pharmacy";
import type { PharmacyProduct, PharmacyScope, StockBatch, StockMovement } from "../lib/pharmacy";

const stockStatus: Record<StockBatch["status"], string> = {
  available: "Available", quarantined: "Quarantined", recalled: "Recalled", disposed: "Disposed",
};
const movementTypes: Record<string, string> = {
  receipt: "Receipt", dispense: "Dispense", transfer: "Transfer", adjustment: "Adjustment", return: "Return", disposal: "Disposal",
};

export function PharmacyStock({ scope, timezone }: { scope: PharmacyScope; timezone: string }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [receiving, setReceiving] = useState(false);
  const [selected, setSelected] = useState<StockBatch | null>(null);
  const [notice, setNotice] = useState("");
  const client = useQueryClient();
  const params = new URLSearchParams({ page: String(page) });
  if (query) params.set("query", query);
  const stock = useQuery({
    queryKey: [...scope, "stock", query, page],
    queryFn: ({ signal }) => requestApi<{ batches: StockBatch[]; total: number }>(`pharmacy/stock?${params}`, { signal }),
    gcTime: 0,
  });

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = pharmacyFormText(new FormData(event.currentTarget), "query");
    if (next === query && page === 1) void stock.refetch();
    setQuery(next);
    setPage(1);
  }

  return (
    <div className="page-stack">
      <section className="panel identity-panel" aria-labelledby="pharmacy-stock-heading">
        <div className="panel-header">
          <h2 id="pharmacy-stock-heading">Medication stock</h2>
          {!receiving && <button className="primary-link" type="button" onClick={() => {
            setNotice(""); setSelected(null); setReceiving(true);
          }}><PackagePlus size={16} aria-hidden="true" /> Receive stock</button>}
        </div>
        {notice && <p role="status" className="form-success">{notice}</p>}
        <form className="identity-form compact-search" onSubmit={search}>
          <label>Find medication or batch<input name="query" type="search" placeholder="Product name, code, or batch" maxLength={128} /></label>
          <button className="secondary-action" type="submit">Search stock</button>
        </form>
        {stock.isPending && <p role="status">Loading medication stock…</p>}
        {stock.isError && <p role="alert" className="form-error">{requestError(stock.error)}</p>}
        {stock.isSuccess && <>
          {stock.data.batches.length ? (
            <div className="table-scroll" tabIndex={0} role="region" aria-label="Stock batches">
              <table className="identity-table">
                <thead><tr>
                  <th scope="col">Medication</th><th scope="col">Batch</th><th scope="col">Expiry</th><th scope="col">On hand</th>
                  <th scope="col">Status</th><th scope="col">Ledger</th>
                </tr></thead>
                <tbody>{stock.data.batches.map((batch) => <tr key={batch.id}>
                  <td><strong>{batch.itemName}</strong><small className="identity-table-detail">{batch.itemCode}</small></td>
                  <td>{batch.batchNo}</td>
                  <td>{batch.expiryDate ? <time dateTime={batch.expiryDate}>{batch.expiryDate}</time> : "—"}</td>
                  <td>{pharmacyQuantity(batch.quantity)} {batch.unit}</td>
                  <td><span className={`pill ${batch.eligible ? "status-active" : "neutral"}`}>
                    {!batch.eligible && batch.status === "available" ? "Unavailable to dispense" : stockStatus[batch.status]}
                  </span></td>
                  <td><button className="secondary-action" type="button" aria-label={`View movements for batch ${batch.batchNo}`}
                    disabled={receiving} onClick={() => setSelected(batch)}>Movements</button></td>
                </tr>)}</tbody>
              </table>
            </div>
          ) : <p className="pharmacy-muted">No batches match this search.</p>}
          <Pagination page={page} total={stock.data.total} onPageChange={setPage} />
        </>}
      </section>
      {receiving && <ReceiveStock scope={scope} onClose={() => setReceiving(false)} onReceived={async (batch) => {
        setReceiving(false);
        setNotice(`Receipt recorded for batch ${batch.batchNo}.`);
        await client.invalidateQueries({ queryKey: scope });
      }} />}
      {selected && <StockLedger key={selected.id} batch={selected} scope={scope} timezone={timezone} onClose={() => setSelected(null)} />}
    </div>
  );
}

function ReceiveStock({ scope, onClose, onReceived }: { scope: PharmacyScope; onClose: () => void; onReceived: (batch: StockBatch) => Promise<void> }) {
  const [selected, setSelected] = useState<PharmacyProduct | null>(null);
  const command = useRef<{ payload: string; commandId: string } | null>(null);
  const receive = useMutation({
    gcTime: 0,
    mutationFn: (body: { itemId: string; batchNo: string; expiryDate: string; quantity: number }) => {
      command.current = commandFor(command.current, body);
      return requestApi<{ id: string; batch: StockBatch }>("pharmacy/stock/receipts", {
        method: "POST", body: { ...body, commandId: command.current.commandId },
      });
    },
    onSuccess: ({ batch }) => onReceived(batch),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || receive.isPending) return;
    const values = new FormData(event.currentTarget);
    receive.mutate({
      itemId: selected.id, batchNo: pharmacyFormText(values, "batchNo"), expiryDate: pharmacyFormText(values, "expiryDate"),
      quantity: Number(pharmacyFormText(values, "quantity")),
    });
  }

  return (
    <section className="panel identity-panel" aria-labelledby="pharmacy-receipt-heading">
      <div className="panel-header">
        <h3 id="pharmacy-receipt-heading">Receive medication stock</h3>
        <button className="secondary-action" type="button" disabled={receive.isPending} onClick={onClose}>Close</button>
      </div>
      {!selected ? <ProductPicker scope={scope} onSelect={setSelected} /> : <>
        <div className="pharmacy-product-choice">
          <div><strong>{selected.name}</strong><small>{[selected.code, selected.form, selected.strength].filter(Boolean).join(" · ")}</small></div>
          <button className="secondary-action" type="button" disabled={receive.isPending} onClick={() => {
            setSelected(null);
            receive.reset();
          }}>Change medication</button>
        </div>
        <form className="identity-form" onSubmit={submit}>
          <fieldset className="pharmacy-form-grid" disabled={receive.isPending}>
            <legend>Batch details</legend>
            <label>Batch number<input name="batchNo" maxLength={128} required /></label>
            <label>Expiry date<input name="expiryDate" type="date" required /></label>
            <label>Quantity ({selected.unit})<input name="quantity" type="number" inputMode="decimal" min="0.001" max="99999999999.999" step="0.001" required /></label>
          </fieldset>
          {receive.isError && <p role="alert" className="form-error">{requestError(receive.error)}</p>}
          <button className="primary-link" type="submit" disabled={receive.isPending}>{receive.isPending ? "Recording…" : "Record stock receipt"}</button>
        </form>
      </>}
    </section>
  );
}

function ProductPicker({ scope, onSelect }: { scope: PharmacyScope; onSelect: (item: PharmacyProduct) => void }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page) });
  if (search) params.set("query", search);
  const products = useQuery({
    queryKey: [...scope, "stock", "products", search, page],
    queryFn: ({ signal }) => requestApi<{ items: PharmacyProduct[]; total: number }>(`pharmacy/stock/items?${params}`, { signal }),
    gcTime: 0,
  });

  return (
    <>
      <form className="identity-form compact-search" onSubmit={(event) => {
        event.preventDefault();
        const value = pharmacyFormText(new FormData(event.currentTarget), "query");
        if (value === search && page === 1) void products.refetch();
        setSearch(value);
        setPage(1);
      }}>
        <label>Find a catalogue medication<input name="query" type="search" maxLength={128} /></label>
        <button className="secondary-action" type="submit">Search catalogue</button>
      </form>
      {products.isPending && <p role="status">Loading medications…</p>}
      {products.isError && <p role="alert" className="form-error">{requestError(products.error)}</p>}
      {products.isSuccess && <>
        {products.data.items.length ? <ul className="pharmacy-products">
          {products.data.items.map((item) => <li key={item.id}>
            <div><strong>{item.name}</strong><small>{[item.code, item.form, item.strength].filter(Boolean).join(" · ")}</small></div>
            <button className="secondary-action" type="button" aria-label={`Select ${item.name}`} onClick={() => onSelect(item)}>Select</button>
          </li>)}
        </ul> : <p className="pharmacy-muted">No catalogue medications match this search.</p>}
        <Pagination page={page} total={products.data.total} onPageChange={setPage} />
      </>}
    </>
  );
}

function StockLedger({ batch, scope, timezone, onClose }: { batch: StockBatch; scope: PharmacyScope; timezone: string; onClose: () => void }) {
  const [page, setPage] = useState(1);
  const history = useQuery({
    queryKey: [...scope, "stock", batch.id, "movements", page],
    queryFn: ({ signal }) => requestApi<{ movements: StockMovement[]; total: number }>(
      `pharmacy/stock/batches/${encodeURIComponent(batch.id)}/movements?page=${page}`, { signal },
    ),
    gcTime: 0,
  });

  return (
    <section className="panel identity-panel" aria-labelledby="pharmacy-stock-movements">
      <div className="panel-header">
        <div><h3 id="pharmacy-stock-movements">Stock movements</h3><p>{batch.itemName} · Batch {batch.batchNo}</p></div>
        <button className="secondary-action" type="button" onClick={onClose}>Close movements</button>
      </div>
      {history.isPending && <p role="status">Loading stock movements…</p>}
      {history.isError && <p role="alert" className="form-error">{requestError(history.error)}</p>}
      {history.isSuccess && <>
        {history.data.movements.length ? (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Batch movement ledger">
            <table className="identity-table">
              <thead><tr><th scope="col">Movement</th><th scope="col">Quantity change</th><th scope="col">Recorded</th><th scope="col">Reference</th></tr></thead>
              <tbody>{history.data.movements.map((entry) => <tr key={entry.id}>
                <td>{movementTypes[entry.type] ?? entry.type}</td>
                <td>{entry.quantityDelta > 0 ? "+" : ""}{pharmacyQuantity(entry.quantityDelta)} {batch.unit}</td>
                <td><time dateTime={entry.recordedAt}>{ehrDateTime(entry.recordedAt, timezone)}</time>
                  <small className="identity-table-detail">{entry.recordedBy ?? "—"}</small></td>
                <td>{entry.reference}</td>
              </tr>)}</tbody>
            </table>
          </div>
        ) : <p className="pharmacy-muted">No movements recorded for this batch.</p>}
        <Pagination page={page} total={history.data.total} onPageChange={setPage} />
      </>}
    </section>
  );
}
