import { useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { commandFor, requestApi, requestError } from "../lib/api";
import { billingKey } from "../lib/billing";
import { inventoryKey, reportsKey, stockLabels } from "../lib/inventory";
import { pharmacyKey } from "../lib/pharmacy";

export function InventoryStatus({ value }: { value:string }) {
  return <span className={`pill ${["recalled","disposed","rejected","cancelled"].includes(value)?"status-disabled":
    ["pending","quarantined","part_received"].includes(value)?"status-locked":
      ["approved","available","received"].includes(value)?"status-active":"neutral"}`}>{stockLabels[value] ?? value}</span>;
}

type FormProps = {
  title:string; submit?:string; api:string; fields:(data:FormData)=>object; children?:ReactNode;
  onSaved?:(result:{id:string})=>void;
};
export function InventoryAction(props:FormProps) {
  const [open,setOpen]=useState(false);
  if (!open) return <button className="secondary-action" type="button" onClick={()=>setOpen(true)}>{props.title}</button>;
  return <InventoryForm {...props} onCancel={()=>setOpen(false)} onSaved={(result)=>{setOpen(false);props.onSaved?.(result);}} />;
}

export function InventoryForm({ title, submit=title, api, fields, children, onSaved, onCancel }:FormProps & { onCancel:()=>void }) {
  const client=useQueryClient();
  const previous=useRef<ReturnType<typeof commandFor>|null>(null);
  const mutation=useMutation({
    gcTime:0,
    mutationFn:(body:object)=>{
      previous.current=commandFor(previous.current,body);
      return requestApi<{id:string}>(api,{method:"POST",body:{...body,commandId:previous.current.commandId}});
    },
    onSuccess:async (result)=>{
      await Promise.all([inventoryKey,reportsKey,pharmacyKey,billingKey].map((queryKey)=>client.invalidateQueries({queryKey})));
      onSaved?.(result);
    },
  });
  function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!mutation.isPending) mutation.mutate(fields(new FormData(event.currentTarget)));
  }
  return <form className="identity-form inventory-form" aria-label={title} onSubmit={save}>
    <fieldset disabled={mutation.isPending}>
      <legend>{title}</legend>
      {children}
      <div className="inventory-actions">
        <button className="primary-link" type="submit">{mutation.isPending?"Saving…":submit}</button>
        <button className="secondary-action" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </fieldset>
    {mutation.isError && <p className="form-error" role="alert">{requestError(mutation.error)}</p>}
  </form>;
}
