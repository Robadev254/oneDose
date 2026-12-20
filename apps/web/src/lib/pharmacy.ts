export const pharmacyKey = ["pharmacy"] as const;
export const pharmacyPath = "/modules/pharmacy";
export const pharmacyPrescriptionPath = (id: string) => `${pharmacyPath}/prescriptions/${encodeURIComponent(id)}`;
export const pharmacyPrescriptionApi = (id: string) => `pharmacy/prescriptions/${encodeURIComponent(id)}`;

export type PharmacyScope = readonly string[];
export type PrescriptionStatus = "ordered" | "verified" | "held" | "partially_dispensed" | "dispensed" | "stopped";
export const prescriptionStatus: Record<PrescriptionStatus, string> = {
  ordered: "Awaiting review",
  verified: "Verified",
  held: "On hold",
  partially_dispensed: "Partially dispensed",
  dispensed: "Dispensed",
  stopped: "Stopped",
};
export const pharmacyPriority = { 1: "Urgent", 2: "Priority", 3: "Routine" } as const;

export interface PharmacyPatient {
  id: string;
  mrn: string;
  firstName: string;
  lastName: string;
  dob: string | null;
  identityStatus: "verified" | "temporary";
}

export interface PharmacyProduct {
  id: string;
  code: string;
  name: string;
  unit: string;
  form: string | null;
  strength: string | null;
}

export interface PharmacyPrescription {
  id: string;
  orderId: string;
  visitId: string;
  visitNo: string;
  patient: PharmacyPatient;
  item: PharmacyProduct;
  version: number;
  revision: number;
  status: PrescriptionStatus;
  priority: keyof typeof pharmacyPriority;
  dose: string;
  route: string;
  frequency: string;
  durationDays: number | null;
  quantity: number;
  dispensedQuantity: number;
  remainingQuantity: number;
  signedAt: string;
  prescriber: string;
  verifiedAt: string | null;
  verifiedBy: string | null;
  verificationCurrent: boolean;
}

export interface PrescriptionDetail extends PharmacyPrescription {
  allergies: { id: string; substance: string; reaction: string | null; severity: string }[];
  reviewHistory: { id: string; action: "verify" | "hold" | "resume"; at: string; actor: string | null; reason: string | null }[];
}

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
  receivedAt: string;
  eligible: boolean;
}

export interface Dispense {
  id: string;
  batchId: string;
  batchNo: string;
  quantity: number;
  dispensedAt: string;
  dispensedBy: string | null;
  remainingQuantity: number | null;
  status: "partially_dispensed" | "dispensed" | null;
}

export interface StockMovement {
  id: string;
  type: string;
  quantityDelta: number;
  reference: string;
  recordedAt: string;
  recordedBy: string | null;
}

export function pharmacyPatientName(patient: PharmacyPatient): string {
  return `${patient.firstName} ${patient.lastName}`;
}

export function pharmacyFormText(values: FormData, key: string): string {
  const value = values.get(key);
  return typeof value === "string" ? value.trim() : "";
}

const quantityFormatter = new Intl.NumberFormat("en-KE", { maximumFractionDigits: 3 });
export const pharmacyQuantity = (quantity: number) => quantityFormatter.format(quantity);

