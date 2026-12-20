import { useState } from "react";
import type { FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { requestApi,requestError } from "../lib/api";
import { ehrDateTime,ehrFormText } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import { canApprove,reportsKey,stockLabels } from "../lib/inventory";
import "./inventory.css";

const reportLabels={operations:"Operations",stock:"Inventory",finance:"Financial activity"} as const;
type Report=keyof typeof reportLabels;
const measures:Record<string,string>={
  visitsOpened:"Visits opened", visitsCompleted:"Clinical visits completed", admissions:"Admissions", departures:"Departures",
  diagnosticReleases:"Diagnostic releases", handovers:"Dispense handovers", activeQueue:"Active queue tickets now",
  activeAdmissions:"Current inpatients", availableLots:"Eligible lots now", heldLots:"Held lots now",
  expiredLots:"Expired lots with stock now", atReorderLevel:"Items at reorder level now",
  ledgerDifferences:"Lots with ledger differences now", pendingStockReviews:"Pending stock approvals now",
};
const moneyMetrics:Record<string,string>={
  invoiced:"Patient amount invoiced", collected_cash:"Cash settled", collected_mpesa:"M-Pesa settled",
  collected_card:"Card settled", collected_insurance:"Insurance settled", approved_credit:"Approved credits",
};
type ReportResponse={from:string;to:string;timezone:string;scope:Report;generatedAt:string;rows:Record<string,unknown>[]};
type Row={label:string;value:string;detail?:string};

function initialRange(timezone:string) {
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:timezone,year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  return {from:new Date(Date.parse(today)-6*86400000).toISOString().slice(0,10),to:today};
}

function reportRows(data:ReportResponse):Row[] {
  if (data.scope==="finance") return data.rows.map((row)=>({
    label:moneyMetrics[String(row.metric)] ?? "Settlement",value:`${row.currency} ${row.amount}`, detail:`${row.entries} records`,
  }));
  const values=data.rows[0] ?? {};
  const indicators=Object.entries(values).filter(([key])=>Object.hasOwn(measures,key)).map(([key,value])=>({
    label:measures[key]!,value:String(value),
  }));
  const movements=Array.isArray(values.movements)?values.movements as {type:string;entries:number}[]:[];
  return [...indicators,...movements.map((entry)=>({label:`${stockLabels[entry.type] ?? entry.type} movements`,value:String(entry.entries)}))];
}
function download(data:ReportResponse,rows:Row[]) {
  const quote=(value:string)=>`"${value.replaceAll('"','""')}"`;
  const records=[["Measure","Value","Records","Start","End","Facility time zone"],
    ...rows.map(({label,value,detail})=>[label,value,detail ?? "",data.from,data.to,data.timezone])];
  const blob=new Blob([records.map((record)=>record.map(quote).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"});
  const url=URL.createObjectURL(blob);
  const link=document.createElement("a");
  link.href=url;
  link.download=`onedose-${data.scope}-${data.from}-${data.to}.csv`;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export function LiveReports({user}:{user:SessionUser}) {
  const [scope,setScope]=useState<Report>("operations");
  const [range,setRange]=useState(()=>initialRange(user.facility.timezone));
  const options:Report[]=canApprove(user)?["operations","stock","finance"]:["operations"];
  const params=new URLSearchParams({scope,...range});
  const query=useQuery({
    queryKey:[...reportsKey,user.facility.id,user.id,scope,range.from,range.to],
    queryFn:({signal})=>requestApi<ReportResponse>(`reports/summary?${params}`,{signal}),
  });
  function run(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    const next={from:ehrFormText(form,"from"),to:ehrFormText(form,"to")};
    if (next.from===range.from && next.to===range.to) void query.refetch();
    else setRange(next);
  }
  const data=query.data;
  const rows=data?reportRows(data):[];
  return <div className="page-stack">
    <header className="page-header"><h1>Facility reports</h1>
      {data && rows.length>0 && <button className="secondary-action" type="button" onClick={()=>download(data,rows)}>Download CSV</button>}
    </header>
    {options.length>1 && <nav className="view-nav" aria-label="Report views">
      {options.map((key)=><button type="button" className="secondary-action" aria-pressed={key===scope} key={key}
        onClick={()=>setScope(key)}>{reportLabels[key]}</button>)}
    </nav>}
    <section className="panel identity-panel inventory-stack">
      <h2>{reportLabels[scope]}</h2>
      <form className="identity-form inventory-filters" onSubmit={run}>
        <label>Start date<input name="from" type="date" required defaultValue={range.from}/></label>
        <label>End date<input name="to" type="date" required defaultValue={range.to}/></label>
        <button className="primary-link" type="submit">Run report</button>
      </form>
      {query.isPending && <p role="status">Running report…</p>}
      {query.isError && <p role="alert" className="form-error">{requestError(query.error)}</p>}
      {data && <>
        <p>{data.from} to {data.to} · {data.timezone} · Refreshed {ehrDateTime(data.generatedAt,user.facility.timezone)}</p>
        {scope==="stock" && <p>Lot and reorder figures show current stock. Movement counts use the selected period.</p>}
        {!rows.length ? <p>No records in this period.</p> : scope==="finance" ?
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Financial report">
            <table className="identity-table"><thead><tr><th>Measure</th><th>Amount and currency</th><th>Records</th></tr></thead>
              <tbody>{rows.map((row)=><tr key={`${row.label}-${row.value}`}><td>{row.label}</td><td>{row.value}</td><td>{row.detail}</td></tr>)}</tbody>
            </table>
          </div> : <div className="inventory-grid">
            {rows.map((row)=><article className="inventory-record inventory-metric" key={row.label}><p>{row.label}</p><strong>{row.value}</strong></article>)}
          </div>}
      </>}
    </section>
  </div>;
}
