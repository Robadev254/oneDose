import type { SessionUser } from "./identity";

export const inventoryKey = ["inventory"] as const;
export const reportsKey = ["reports"] as const;
export const inventoryPath = "/modules/inventory";
export const stockLabels: Record<string,string> = {
  available:"Available", quarantined:"Quarantined", recalled:"Recalled", disposed:"Disposed", expired:"Expired",
  draft:"Draft", ordered:"Approved", part_received:"Part received", received:"Received", cancelled:"Cancelled",
  pending:"Pending approval", approved:"Approved", rejected:"Rejected", receipt:"Receipt",
  dispense:"Dispense", transfer:"Transfer", adjustment:"Adjustment", return:"Return or reversal", disposal:"Disposal",
  count:"Physical count", supplier_return:"Supplier return", receipt_reversal:"Reverse receipt",
  patient_return:"Patient return", dispense_reversal:"Reverse handover",
};
export const canOperate = (user: SessionUser) => ["inventory","pharmacist"].includes(user.role);
export const canApprove = (user: SessionUser) => ["admin","manager"].includes(user.role);
export interface Batch {
  id:string; itemId:string; code:string; name:string; unit:string; category:string; quantity:string;
  status:string; batchNo:string; expiry:string|null; revision:number; returnOf:string|null;
}
export interface Order {
  id:string; number:string; supplier:string; status:string; creator:string|null; creatorId:string|null;
  createdAt:string; orderedAt:string|null; approver:string|null; cancellationReason:string|null;
}
export interface Catalogue {
  suppliers:{id:string;name:string}[];
  items:{id:string;name:string;code:string;unit:string;category:string}[];
}
export interface OrderLine {
  id:string; name:string; code:string; unit:string; category:string; quantity:string; received:string; unitCost:string;
}
export interface StockChange {
  id:string; kind:string; status:string; amount:string; baseline:string; reason:string; decisionReason:string|null;
  requester:string; requesterId:string; reviewer:string|null; requestedAt:string; batchId:string; batchNo:string; name:string;
}
export type InventoryScope = readonly string[];
