import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Pagination } from "../components/pagination";
import { requestApi,requestError } from "../lib/api";
import { ehrDateTime,ehrFormText } from "../lib/ehr";
import type { SessionUser } from "../lib/identity";
import { canApprove,canOperate,inventoryPath,stockLabels } from "../lib/inventory";
import type { Catalogue,InventoryScope,Order,OrderLine } from "../lib/inventory";
import { InventoryAction,InventoryForm,InventoryStatus } from "./inventory-form";

function useCatalogue(scope:InventoryScope, search:string) {
  return useQuery({
    queryKey:[...scope,"catalogue",search],
    queryFn:({signal})=>requestApi<Catalogue>(`inventory/catalogue?${new URLSearchParams({query:search})}`,{signal}),
  });
}

export function PurchaseOrders({scope,user}: {scope:InventoryScope;user:SessionUser}) {
  const [page,setPage]=useState(1);
  const [status,setStatus]=useState("all");
  const [query,setQuery]=useState("");
  const params=new URLSearchParams({page:String(page),status,query});
  const result=useQuery({
    queryKey:[...scope,"orders",status,query,page],
    queryFn:({signal})=>requestApi<{items:Order[];total:number}>(`inventory/orders?${params}`,{signal}),
  });
  return <div className="page-stack">
    <header className="page-header"><h1>Purchase orders</h1>
      {canOperate(user) && <Link className="primary-link" to={`${inventoryPath}/orders/new`}>New purchase order</Link>}</header>
    <section className="panel identity-panel inventory-stack">
      <form className="identity-form inventory-filters" onSubmit={(event)=>{event.preventDefault();setQuery(ehrFormText(new FormData(event.currentTarget),"query"));setPage(1);}}>
        <label>Search orders<input name="query" type="search" placeholder="Supplier or order number" maxLength={120} /></label>
        <label>Status<select value={status} onChange={(event)=>{setStatus(event.target.value);setPage(1);}}>
          <option value="all">All statuses</option>
          {["draft","ordered","part_received","received","cancelled"].map((key)=><option key={key} value={key}>{stockLabels[key]}</option>)}
        </select></label>
        <button className="primary-link" type="submit">Search</button>
      </form>
      {result.isPending && <p role="status">Loading orders…</p>}
      {result.isError && <p role="alert" className="form-error">{requestError(result.error)}</p>}
      {result.data && <>
        {result.data.items.length===0 ? <p>No matching orders.</p> :
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Purchase orders">
            <table className="identity-table"><thead><tr><th>Order</th><th>Supplier</th><th>State</th><th>Created</th></tr></thead>
              <tbody>{result.data.items.map((order)=><tr key={order.id}>
                <td><Link className="back-link" to={`${inventoryPath}/orders/${order.id}`}>{order.number}</Link></td>
                <td>{order.supplier}</td><td><InventoryStatus value={order.status}/></td><td>{ehrDateTime(order.createdAt,user.facility.timezone)}</td>
              </tr>)}</tbody>
            </table>
          </div>}
        <Pagination page={page} total={result.data.total} onPageChange={setPage}/>
      </>}
    </section>
  </div>;
}

export function NewOrder({scope}: {scope:InventoryScope}) {
  const navigate=useNavigate();
  const [search,setSearch]=useState("");
  const [known,setKnown]=useState<Catalogue>({items:[],suppliers:[]});
  const [rows,setRows]=useState([1]);
  const [next,setNext]=useState(2);
  const [notice,setNotice]=useState("");
  const result=useCatalogue(scope,search);
  const items=new Map([...known.items,...(result.data?.items ?? [])].map((item)=>[item.id,item]));
  const suppliers=new Map([...known.suppliers,...(result.data?.suppliers ?? [])].map((item)=>[item.id,item]));
  function carryOptions() { setKnown({items:[...items.values()],suppliers:[...suppliers.values()]}); }
  return <div className="page-stack">
    <Link className="back-link" to={`${inventoryPath}/orders`}>Back to purchase orders</Link>
    <h1>New purchase order</h1>
    <section className="panel identity-panel inventory-stack">
      <div className="inventory-actions">
        <InventoryAction title="Add supplier" api="inventory/suppliers" fields={(data)=>({name:ehrFormText(data,"name")})}
          onSaved={()=>{setNotice("Supplier added.");setSearch("");}}>
          <label>Supplier name<input name="name" required maxLength={120}/></label>
        </InventoryAction>
      </div>
      {notice && <p role="status" className="form-success">{notice}</p>}
      <label className="inventory-filter">Find a supplier or item<input type="search" maxLength={120} value={search}
        onChange={(event)=>{carryOptions();setSearch(event.target.value);}}/></label>
      {result.isError && <p role="alert" className="form-error">{requestError(result.error)}</p>}
      <InventoryForm title="Order details" submit="Save draft" api="inventory/orders" onCancel={()=>navigate(`${inventoryPath}/orders`)}
        fields={(data)=>({
          supplier:ehrFormText(data,"supplier"),lines:rows.map((row)=>({
            itemId:ehrFormText(data,`item-${row}`),quantity:ehrFormText(data,`qty-${row}`),unitCost:ehrFormText(data,`cost-${row}`),
          })),
        })} onSaved={({id})=>navigate(`${inventoryPath}/orders/${id}`)}>
        <label>Supplier<select name="supplier" defaultValue="" required><option value="">Choose supplier</option>
          {[...suppliers.values()].map((option)=><option key={option.id} value={option.id}>{option.name}</option>)}</select></label>
        {rows.map((row)=><div className="inventory-record inventory-stack" key={row}>
          <label>Catalogue item<select required name={`item-${row}`} defaultValue=""><option value="">Choose a catalogue item</option>
            {[...items.values()].map((item)=><option key={item.id} value={item.id}>{item.name} · {item.code} · {item.unit}</option>)}
          </select></label>
          <div className="inventory-grid">
            <label>Quantity<input inputMode="decimal" name={`qty-${row}`} required maxLength={15}/></label>
            <label>Unit cost (KES)<input inputMode="decimal" name={`cost-${row}`} required maxLength={13}/></label>
          </div>
          {rows.length>1 && <button type="button" className="secondary-action" onClick={()=>setRows(rows.filter((key)=>key!==row))}>Remove line</button>}
        </div>)}
        {rows.length<25 && <button type="button" className="secondary-action" onClick={()=>{setRows([...rows,next]);setNext(next+1);}}>Add line</button>}
      </InventoryForm>
    </section>
  </div>;
}

export function OrderRoute({scope,user}: {scope:InventoryScope;user:SessionUser}) {
  const {id}=useParams();
  return id ? <OrderDetail key={id} id={id} scope={scope} user={user}/> : null;
}

function OrderDetail({id,scope,user}: {id:string;scope:InventoryScope;user:SessionUser}) {
  const [page,setPage]=useState(1);
  const [notice,setNotice]=useState("");
  const route=`inventory/orders/${id}`;
  const result=useQuery({
    queryKey:[...scope,"order",id,page],
    queryFn:({signal})=>requestApi<{order:Order;lines:OrderLine[];receipts:{
      id:string;batchId:string;batchNo:string;quantity:string;actor:string;receivedAt:string;reference:string;
    }[];total:number}>(`${route}?page=${page}`,{signal}),
  });
  const data=result.data;
  const order=data?.order;
  const date=(value:string)=>ehrDateTime(value,user.facility.timezone);
  const receiving=canOperate(user) && ["ordered","part_received"].includes(order?.status ?? "");
  return <div className="page-stack">
    <Link className="back-link" to={`${inventoryPath}/orders`}>Back to purchase orders</Link>
    {result.isPending && <p role="status">Loading order…</p>}
    {result.isError && <p role="alert" className="form-error">{requestError(result.error)}</p>}
    {order && data && <>
      <header className="page-header"><div><h1>{order.number}</h1><p>{order.supplier}</p></div><InventoryStatus value={order.status}/></header>
      {notice && <p role="status" className="form-success">{notice}</p>}
      <section className="panel identity-panel inventory-stack">
        <h2>Order lines</h2><p>Created by {order.creator ?? "Prior record"} · {date(order.createdAt)}{order.approver && ` · Approved by ${order.approver}`}</p>
        {order.cancellationReason && <p>{order.cancellationReason}</p>}
        <div className="inventory-actions">
          {canApprove(user) && order.status==="draft" && order.creatorId!==user.id &&
            <InventoryAction title="Approve order" api={`${route}/decision`} fields={()=>({action:"approve"})} onSaved={()=>setNotice("Order approved for receiving.")}>
              <p>Approve the quantities and unit costs shown on this order.</p>
            </InventoryAction>}
          {["draft","ordered"].includes(order.status) && (canApprove(user) || order.creatorId===user.id) &&
            <InventoryAction title="Cancel order" api={`${route}/decision`} fields={(data)=>({action:"cancel",reason:ehrFormText(data,"reason")})}
              onSaved={()=>setNotice("Order cancelled.")}><label>Cancellation reason<textarea name="reason" required maxLength={500}/></label></InventoryAction>}
        </div>
        {data.lines.map((line)=><article className="inventory-record inventory-stack" key={line.id}>
          <h3>{line.name}</h3><p>{line.received} of {line.quantity} {line.unit} received · KES {line.unitCost} each</p>
          {receiving && Number(line.received)<Number(line.quantity) &&
            <InventoryAction title="Receive goods" submit="Post goods receipt" api={`${route}/receipts`}
              fields={(form)=>({lineId:line.id,batchNo:ehrFormText(form,"batchNo"),expiry:ehrFormText(form,"expiry") || null,
                quantity:ehrFormText(form,"quantity"),reference:ehrFormText(form,"reference")})}
              onSaved={()=>{setNotice("Goods received and stock ledger updated.");setPage(1);}}>
              <div className="inventory-grid">
                <label>Lot code<input name="batchNo" required maxLength={80}/></label>
                <label>Expiry date<input name="expiry" type="date" required={line.category==="drug"}/></label>
                <label>Quantity received<input name="quantity" inputMode="decimal" required maxLength={15}/></label>
                <label>Delivery reference<input name="reference" required maxLength={100}/></label>
              </div>
            </InventoryAction>}
        </article>)}
      </section>
      <section className="panel identity-panel inventory-stack"><h2>Goods receipts</h2>
        {!data.receipts.length && <p>No goods receipts.</p>}
        {data.receipts.map((item)=><article className="inventory-record" key={item.id}>
          <Link className="back-link" to={`${inventoryPath}/stock/${item.batchId}`}>{item.batchNo}</Link>
          <p>{item.reference} · {item.quantity} units · {item.actor} · {date(item.receivedAt)}</p>
        </article>)}
        <Pagination page={page} total={data.total} onPageChange={setPage}/>
      </section>
    </>}
  </div>;
}
