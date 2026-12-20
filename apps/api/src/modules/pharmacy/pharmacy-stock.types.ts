export interface StockBatch {
  id: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  unit: string;
  batchNo: string;
  expiryDate: string | null;
  quantity: number;
  status: "available" | "quarantined" | "recalled" | "disposed";
  receivedAt: Date;
  eligible: boolean;
}

export interface StockItem {
  id: string;
  code: string;
  name: string;
  unit: string;
  form: string | null;
  strength: string | null;
}

export interface StockMovement {
  id: string;
  type: "receipt" | "dispense" | "transfer" | "adjustment" | "return" | "disposal";
  quantityDelta: number;
  reference: string;
  recordedAt: Date;
  recordedBy: string | null;
}

export interface Dispense {
  id: string;
  batchId: string;
  batchNo: string;
  quantity: number;
  dispensedAt: Date;
  dispensedBy: string;
  remainingQuantity: number | null;
  status: "partially_dispensed" | "dispensed" | null;
}

export interface StockReceiptInput {
  itemId: string;
  batchNo: string;
  expiryDate: string;
  quantity: number;
  commandId: string;
}

export interface DispenseInput {
  batchId: string;
  quantity: number;
  revision: number;
  commandId: string;
  mrn: string;
  patientName: string;
}
