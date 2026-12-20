export type PrescriptionStatus = "ordered" | "verified" | "held" | "partially_dispensed" | "dispensed" | "stopped";
export type PrescriptionFilter = Exclude<PrescriptionStatus, "stopped"> | "open" | "all";

export interface PharmacyPrescription {
  id: string;
  orderId: string;
  visitId: string;
  visitNo: string;
  patient: {
    id: string;
    mrn: string;
    firstName: string;
    lastName: string;
    dob: string | null;
    identityStatus: "verified" | "temporary";
  };
  item: {
    id: string;
    code: string;
    name: string;
    unit: string;
    form: string | null;
    strength: string | null;
  };
  version: number;
  revision: number;
  status: PrescriptionStatus;
  priority: 1 | 2 | 3;
  dose: string;
  route: string;
  frequency: string;
  durationDays: number | null;
  quantity: number;
  dispensedQuantity: number;
  remainingQuantity: number;
  signedAt: Date;
  prescriber: string;
  verifiedAt: Date | null;
  verifiedBy: string | null;
  verificationCurrent: boolean;
}

export type PharmacyReviewAction =
  | { action: "verify"; revision: number; reviewedAllergyIds: string[] }
  | { action: "hold" | "resume"; revision: number; reason: string };

export interface PharmacyAllergy {
  id: string;
  substance: string;
  reaction: string | null;
  severity: "mild" | "moderate" | "severe" | "unknown";
}

export interface PharmacyReviewEvent {
  id: string;
  action: PharmacyReviewAction["action"];
  at: Date;
  actor: string;
  reason: string | null;
}
