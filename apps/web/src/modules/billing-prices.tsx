import { useState } from "react";
import type { FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Pagination } from "../components/pagination";
import { requestApi, requestError } from "../lib/api";
import { amountLabel, amountMinor, billingText, useBillingAction } from "../lib/billing";
import type { BillingScope, ServicePrice } from "../lib/billing";

export function BillingPrices({ scope, administrator, onPick }: {
  scope: BillingScope; administrator: boolean; onPick?: (price: ServicePrice) => void;
}) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [item, setItem] = useState<ServicePrice | null>(null);
  const [notice, setNotice] = useState("");
  const args = new URLSearchParams({ query: search, page: String(page) });
  const result = useQuery({
    queryKey: [...scope, "prices", search, page], gcTime: 0,
    queryFn: ({ signal }) => requestApi<{ prices: ServicePrice[]; total: number; today: string }>(`billing/prices?${args}`, { signal }),
  });
  const save = useBillingAction<{ id: string }>(scope, () => {
    setItem(null);
    setNotice("Service price recorded.");
  });

  function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSearch(billingText(new FormData(event.currentTarget), "query"));
    setPage(1);
  }

  return (
    <section className="panel identity-panel" aria-labelledby="billing-prices-heading">
      <h2 id="billing-prices-heading">{onPick ? "Select a priced service" : "Self-pay service prices"}</h2>
      <form className="identity-form compact-search" onSubmit={find}>
        <label>Service<input name="query" type="search" maxLength={128} placeholder="Name or code" /></label>
        <button type="submit" className="secondary-action">Search services</button>
      </form>
      {result.isPending && <p role="status">Loading service prices…</p>}
      {result.isError && <p className="form-error" role="alert">{requestError(result.error)}</p>}
      {notice && <p className="form-success" role="status">{notice}</p>}
      {result.data && <>
        {result.data.prices.length > 0 ? <div className="table-scroll" tabIndex={0} role="region" aria-label="Service prices">
          <table className="identity-table">
            <thead><tr><th scope="col">Service</th><th scope="col">Current rate</th>{!onPick && <th scope="col">Next rate</th>}
              {(onPick || administrator) && <th scope="col">Action</th>}</tr></thead>
            <tbody>{result.data.prices.map((price) => <tr key={price.serviceId}>
              <td>{price.name}<small className="identity-table-detail">{price.code}</small></td>
              <td>{price.priceMinor === null ? "No active price" : amountLabel(price.priceMinor)}
                {price.effectiveFrom && <small className="identity-table-detail">From {price.effectiveFrom}</small>}</td>
              {!onPick && <td>{price.nextPriceMinor === null ? "—" : amountLabel(price.nextPriceMinor)}
                {price.nextEffectiveFrom && <small className="identity-table-detail">From {price.nextEffectiveFrom}</small>}</td>}
              {onPick ? <td>{price.priceMinor !== null && <button type="button" className="secondary-action"
                aria-label={`Select ${price.name}`} onClick={() => onPick(price)}>Select</button>}</td>
                : administrator && <td><button type="button" className="secondary-action" disabled={save.isPending}
                  aria-label={`Set price for ${price.name}`}
                  onClick={() => { save.reset(); setNotice(""); setItem(price); }}>Set price</button></td>}
            </tr>)}</tbody>
          </table>
        </div> : <p>No services on this page.</p>}
        <Pagination page={page} total={result.data.total} onPageChange={setPage} />
      </>}
      {item && result.data && (
        <form className="identity-form" key={item.serviceId} onSubmit={(event) => {
          event.preventDefault();
          if (save.isPending) return;
          const form = new FormData(event.currentTarget);
          save.mutate({ path: "prices", body: () => ({
            serviceId: item.serviceId, priceMinor: amountMinor(billingText(form, "price")), effectiveFrom: billingText(form, "effectiveFrom"),
          }) });
        }}>
          <h3>Set price for {item.name}</h3>
          <label>Rate (KES)<input name="price" inputMode="decimal" required maxLength={13} /></label>
          <label>Effective date<input name="effectiveFrom" type="date" min={result.data.today} required /></label>
          {save.isError && <p className="form-error" role="alert">{requestError(save.error)}</p>}
          <div className="form-actions">
            <button type="submit" className="primary-link" disabled={save.isPending}>Save rate</button>
            <button type="button" className="secondary-action" disabled={save.isPending} onClick={() => setItem(null)}>Close</button>
          </div>
        </form>
      )}
    </section>
  );
}
