import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link,useParams } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { requestApi,requestError } from "../lib/api";
import { ehrDateTime,ehrFormText } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import { canApprove,canOperate,inventoryPath,stockLabels } from "../lib/inventory";
import type { Batch,InventoryScope,StockChange } from "../lib/inventory";
import { InventoryAction,InventoryStatus } from "./inventory-form";

export function StockList({scope}:{scope:InventoryScope}) {
  const [page,setPage]=useState(1);
  const [status,setStatus]=useState("all");
  const [query,setQuery]=useState("");
  const filters=new URLSearchParams({status,query,page:String(page)});
  const list=useQuery({queryKey:[...scope,"stock",status,query,page],
    queryFn:({signal})=>requestApi<{items:Batch[];total:number}>(`inventory/batches?${filters}`,{signal})});
  return <div className="page-stack">
    <h1>Stock and expiry</h1>
    <section className="panel identity-panel inventory-stack">
      <form className="identity-form inventory-filters" onSubmit={(event)=>{event.preventDefault();setQuery(ehrFormText(new FormData(event.currentTarget),"query"));setPage(1);}}>
        <label>Find a lot<input name="query" type="search" placeholder="Item, code or lot" maxLength={120}/></label>
        <label>Status<select value={status} onChange={(event)=>{setStatus(event.target.value);setPage(1);}}>
          <option value="all">All statuses</option>
          {["available","quarantined","recalled","disposed","expired"].map((key)=><option key={key} value={key}>{stockLabels[key]}</option>)}
        </select></label>
        <button className="primary-link" type="submit">Search</button>
        <button className="secondary-action" type="button" onClick={()=>void list.refetch()} disabled={list.isFetching}>Refresh</button>
      </form>
      {list.isPending && <p role="status">Loading lots…</p>}
      {list.isError && <p role="alert" className="form-error">{requestError(list.error)}</p>}
      {list.data && <>
        {list.data.items.length===0 ? <p>No matching lots.</p> :
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Stock lots">
            <table className="identity-table"><thead><tr><th>Item</th><th>Lot</th><th>Quantity</th><th>Expiry</th><th>Status</th></tr></thead>
              <tbody>{list.data.items.map((batch)=><tr key={batch.id}>
                <td>{batch.name}<small className="identity-table-detail">{batch.code}</small></td>
                <td><Link className="back-link" to={`${inventoryPath}/stock/${batch.id}`}>{batch.batchNo}</Link></td>
                <td>{batch.quantity} {batch.unit}</td><td>{batch.expiry ?? "—"}</td><td><InventoryStatus value={batch.status}/></td>
              </tr>)}</tbody>
            </table>
          </div>}
        <Pagination page={page} total={list.data.total} onPageChange={setPage}/>
      </>}
    </section>
  </div>;
}

export function StockRoute({scope,user}:{scope:InventoryScope;user:SessionUser}) {
  const {id}=useParams();
  return id ? <StockDetail key={id} id={id} scope={scope} user={user}/> : null;
}

type LotHistory={id:string;type:string;quantity:string|null;at:string;actor:string|null;reference:string};
function StockDetail({id,scope,user}:{id:string;scope:InventoryScope;user:SessionUser}) {
  const [page,setPage]=useState(1);
  const [notice,setNotice]=useState("");
  const route=`inventory/batches/${id}`;
  const result=useQuery({queryKey:[...scope,"batch",id,page],
    queryFn:({signal})=>requestApi<{batch:Batch;history:LotHistory[];total:number;ledgerQuantity:string;returnLots:{id:string;batchNo:string;status:string}[]}>(`${route}?page=${page}`,{signal})});
  const data=result.data;
  const lot=data?.batch;
  return <div className="page-stack">
    <Link className="back-link" to={inventoryPath}>Back to stock and expiry</Link>
    {result.isPending && <p role="status">Loading lot…</p>}
    {result.isError && <p role="alert" className="form-error">{requestError(result.error)}</p>}
    {data && lot && <>
      <header className="page-header"><div><h1>{lot.name}</h1><p>{lot.batchNo}</p></div><InventoryStatus value={lot.status}/></header>
      <section className="panel identity-panel inventory-stack">
        <div className="inventory-grid">
          <p><strong>On hand</strong><br/>{lot.quantity} {lot.unit}</p>
          <p><strong>Movement balance</strong><br/>{data.ledgerQuantity} {lot.unit}</p>
          <p><strong>Expiry</strong><br/>{lot.expiry ?? "Unspecified"}</p>
        </div>
        {Number(lot.quantity)!==Number(data.ledgerQuantity) && <p>Stock on hand differs from the recorded movements.</p>}
        {lot.returnOf && <Link to={`${inventoryPath}/stock/${lot.returnOf}`} className="back-link">Open original lot</Link>}
        {notice && <p role="status" className="form-success">{notice}</p>}
        <div className="inventory-actions">
          {canOperate(user) && (lot.status!=="disposed" || user.role==="pharmacist") &&
            <RequestStockChange lot={lot} scope={scope} user={user} onSaved={()=>setNotice("Stock change queued for independent approval.")}/>}
          {canOperate(user) && lot.status==="available" &&
            <InventoryAction title="Quarantine lot" api={`${route}/safety`} fields={(form)=>({status:"quarantined",reason:ehrFormText(form,"reason")})}
              onSaved={()=>setNotice("Lot quarantined.")}><label>Safety reason<textarea name="reason" maxLength={500} required/></label></InventoryAction>}
          {(canApprove(user) || user.role==="pharmacist") && ["available","quarantined"].includes(lot.status) &&
            <InventoryAction title="Recall lot" api={`${route}/safety`} fields={(form)=>({status:"recalled",reason:ehrFormText(form,"reason")})}
              onSaved={()=>setNotice("Lot recalled and blocked from dispensing.")}><label>Recall reason<textarea name="reason" maxLength={500} required/></label></InventoryAction>}
        </div>
      </section>
      {data.returnLots.length>0 && <section className="panel identity-panel inventory-stack">
        <h2>Latest return lots</h2>
        {data.returnLots.map((lot)=><div className="panel-header" key={lot.id}>
          <Link className="back-link" to={`${inventoryPath}/stock/${lot.id}`}>{lot.batchNo}</Link>
          <InventoryStatus value={lot.status}/>
        </div>)}
      </section>}
      <section className="panel identity-panel inventory-stack"><h2>Movement and safety history</h2>
        {!data.history.length && <p>No movements recorded.</p>}
        {data.history.map((event)=><article className="inventory-record" key={event.id}>
          <strong>{stockLabels[event.type] ?? event.type}{event.quantity!==null && ` · ${event.quantity} ${lot.unit}`}</strong>
          <p>{ehrDateTime(event.at,user.facility.timezone)}{event.actor && ` · ${event.actor}`}</p>
          <p>{event.reference}</p>
        </article>)}
        <Pagination page={page} total={data.total} onPageChange={setPage}/>
      </section>
    </>}
  </div>;
}

function RequestStockChange({lot,scope,user,onSaved}:{lot:Batch;scope:InventoryScope;user:SessionUser;onSaved:()=>void}) {
  const kinds=lot.status==="disposed" ? [] : ["count","supplier_return","receipt_reversal","disposal"];
  if (user.role==="pharmacist" && lot.category==="drug" && !lot.returnOf) kinds.push("patient_return","dispense_reversal");
  const [kind,setKind]=useState(kinds[0] ?? "");
  if (!kinds.length) return null;
  const selected=kinds.includes(kind) ? kind : kinds[0]!;
  const receipt=["supplier_return","receipt_reversal"].includes(selected);
  const dispense=["patient_return","dispense_reversal"].includes(selected);
  return <InventoryAction title="Request stock change" api={`inventory/batches/${lot.id}/adjustments`}
    submit="Send for approval" onSaved={onSaved} fields={(data)=>({
      kind:selected,amount:ehrFormText(data,"amount"),reason:ehrFormText(data,"reason"),
      source:ehrFormText(data,"source") || null,revision:lot.revision,
    })}>
    <label>Stock action<select value={selected} onChange={(event)=>setKind(event.target.value)}>
      {kinds.map((key)=><option value={key} key={key}>{stockLabels[key]}</option>)}
    </select></label>
    {(receipt || dispense) && <SourcePicker key={selected} scope={scope} batch={lot.id} type={receipt?"receipt":"dispense"} zone={user.facility.timezone}/>}
    <label>{kind==="count"?"Counted quantity":"Quantity"} ({lot.unit})<input name="amount" inputMode="decimal" maxLength={15} required/></label>
    {dispense && <p>Recovered stock goes to a quarantine lot.</p>}
    <label>Reason<textarea name="reason" required maxLength={500}/></label>
  </InventoryAction>;
}

function SourcePicker({scope,batch,type,zone}:{scope:InventoryScope;batch:string;type:"receipt"|"dispense";zone:string}) {
  const [page,setPage]=useState(1);
  const [selected,setSelected]=useState<{id:string;label:string}|null>(null);
  const result=useQuery({
    queryKey:[...scope,"sources",batch,type,page],
    queryFn:({signal})=>requestApi<{items:{id:string;type:string;quantity:string;reference:string;at:string}[];total:number}>(
      `inventory/batches/${batch}/sources?${new URLSearchParams({page:String(page),type})}`,{signal}),
  });
  const options=result.data?.items.map((source)=>({id:source.id,label:`${source.reference} · ${source.quantity} · ${ehrDateTime(source.at,zone)}`})) ?? [];
  if (selected && !options.some(({id})=>id===selected.id)) options.unshift(selected);
  return <div className="inventory-stack">
    <label>Source {type==="receipt"?"goods receipt":"handover"}<select name="source" value={selected?.id ?? ""}
      onChange={(event)=>setSelected(options.find(({id})=>id===event.target.value) ?? null)} required>
      <option value="">Select source</option>
      {options.map((opt)=><option key={opt.id} value={opt.id}>{opt.label}</option>)}
    </select></label>
    {result.isError && <p role="alert" className="form-error">{requestError(result.error)}</p>}
    {result.data && <Pagination page={page} total={result.data.total} onPageChange={setPage}/>}
  </div>;
}

export function StockApprovals({scope,user}:{scope:InventoryScope;user:SessionUser}) {
  const [page,setPage]=useState(1);
  const [status,setStatus]=useState("pending");
  const [notice,setNotice]=useState("");
  const params=new URLSearchParams({page:String(page),status});
  const result=useQuery({queryKey:[...scope,"adjustments",status,page],
    queryFn:({signal})=>requestApi<{items:StockChange[];total:number}>(`inventory/adjustments?${params}`,{signal})});
  return <div className="page-stack">
    <header className="page-header"><h1>Stock approvals</h1><button className="secondary-action" type="button"
      onClick={()=>void result.refetch()} disabled={result.isFetching}>Refresh</button></header>
    <section className="panel identity-panel inventory-stack">
      <label className="inventory-filter">Status<select value={status} onChange={(event)=>{setStatus(event.target.value);setPage(1);}}>
        {["pending","approved","rejected","all"].map((key)=><option key={key} value={key}>{stockLabels[key] ?? "All statuses"}</option>)}
      </select></label>
      {notice && <p role="status" className="form-success">{notice}</p>}
      {result.isPending && <p role="status">Loading requests…</p>}
      {result.isError && <p role="alert" className="form-error">{requestError(result.error)}</p>}
      {result.data && <>
        {!result.data.items.length && <p>No stock requests match this status.</p>}
        {result.data.items.map((item)=><article className="inventory-record inventory-stack" key={item.id}>
          <div className="panel-header"><h3>{stockLabels[item.kind]} · {item.name}</h3><InventoryStatus value={item.status}/></div>
          <Link className="back-link" to={`${inventoryPath}/stock/${item.batchId}`}>{item.batchNo}</Link>
          <p>{item.kind==="count"?`Counted ${item.amount} · Recorded before count ${item.baseline}`:`Quantity ${item.amount}`}</p>
          <p>{item.requester} · {ehrDateTime(item.requestedAt,user.facility.timezone)}</p><p>{item.reason}</p>
          {item.decisionReason && <p>{item.reviewer} · {item.decisionReason}</p>}
          {canApprove(user) && item.status==="pending" && item.requesterId!==user.id && <div className="inventory-actions">
            {(["approved","rejected"] as const).map((decision)=><InventoryAction key={decision}
              title={decision==="approved"?"Approve stock change":"Reject stock change"} api={`inventory/adjustments/${item.id}/decision`}
              fields={(data)=>({decision,reason:ehrFormText(data,"reason")})} onSaved={()=>{setNotice(`Request ${decision}.`);setPage(1);}}>
              <label>Review note<textarea name="reason" required maxLength={500}/></label>
            </InventoryAction>)}
          </div>}
        </article>)}
        <Pagination page={page} total={result.data.total} onPageChange={setPage}/>
      </>}
    </section>
  </div>;
}
