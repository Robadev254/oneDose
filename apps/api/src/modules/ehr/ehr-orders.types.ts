export type OrderKind = "lab" | "imaging" | "procedure" | "drug";
export type OrderPriority = 1 | 2 | 3;

export interface OrderCatalogueItem {
  id: string;
  code: string;
  name: string;
  kind: OrderKind;
  unit: string | null;
  form: string | null;
  strength: string | null;
}

interface OrderRequest {
  priority: OrderPriority;
  requestId: string | null;
}

export type SignOrder =
  | (OrderRequest & { kind: Exclude<OrderKind, "drug">; serviceId: string })
  | (OrderRequest & {
    kind: "drug";
    itemId: string;
    dose: string;
    route: string;
    frequency: string;
    durationDays: number | null;
    quantity: number;
    reviewedAllergyIds: string[];
  });

export interface OrderedPrescription {
  id: string;
  itemId: string;
  code: string;
  name: string;
  unit: string;
  form: string | null;
  strength: string | null;
  dose: string;
  route: string;
  frequency: string;
  durationDays: number | null;
  quantity: number;
  dispensedQuantity: number;
  holdReason: string | null;
  status: "ordered" | "verified" | "held" | "partially_dispensed" | "dispensed" | "stopped";
}

export interface ClinicalOrder {
  id: string;
  kind: OrderKind;
  name: string;
  status: "ordered" | "collected" | "in_progress" | "resulted" | "verified" | "cancelled" | "dispensed";
  priority: OrderPriority;
  createdAt: Date;
  signedAt: Date | null;
  author: string;
  serviceId: string | null;
  cancelledAt: Date | null;
  cancellationReason: string | null;
  prescription: OrderedPrescription | null;
}

interface DiagnosticRelease {
  latest: boolean;
  critical: boolean;
  reviewStatus: "pending" | "follow_up" | "acknowledged" | "closed";
  review: {
    acknowledgedAt: Date; acknowledgedBy: string; plan: string | null;
    closedAt: Date | null; closedBy: string | null; outcome: string | null;
  } | null;
  amendmentReason: string | null;
}

export interface VerifiedLabResult extends DiagnosticRelease {
  id: string;
  orderId: string;
  orderName: string;
  specimenId: string;
  specimenLabel: string;
  analyte: string;
  value: string;
  unit: string | null;
  refLow: string | null;
  refHigh: string | null;
  flag: "N" | "L" | "H" | "LL" | "HH" | null;
  version: number;
  verifiedAt: Date;
  verifiedBy: string;
}

export interface SignedImagingReport extends DiagnosticRelease {
  id: string;
  orderId: string;
  orderName: string;
  accessionNo: string;
  studyReference: string | null;
  modality: string | null;
  findings: string;
  impression: string | null;
  version: number;
  signedAt: Date;
  signedBy: string;
}
