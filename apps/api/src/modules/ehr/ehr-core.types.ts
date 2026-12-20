export type WorklistStatus = "open" | "completed" | "all";
export type NoteKind = "soap" | "nursing";
export type AllergyStatus = "active" | "inactive" | "entered_in_error";
export type AllergySeverity = "mild" | "moderate" | "severe" | "unknown";

export interface VisitSummary {
  id: string;
  visitNo: string;
  type: "opd" | "ipd" | "emergency" | "day_case";
  status: "open" | "closed" | "cancelled";
  openedAt: Date;
  clinicalCompletedAt: Date | null;
  departmentName: string | null;
  admissionId: string | null;
  admissionRequestId: string | null;
  patient: {
    id: string;
    mrn: string;
    firstName: string;
    lastName: string;
    dob: string | null;
    sex: "female" | "male" | "other" | "unknown";
    identityStatus: "verified" | "temporary";
  };
}

export interface SoapInput {
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
}

export interface ClinicalNote {
  id: string;
  noteKey: string;
  kind: NoteKind;
  version: number;
  revision: number;
  soap: Record<string, unknown>;
  diagnoses: unknown[];
  createdAt: Date;
  signedAt: Date | null;
  authorId: string;
  authorName: string;
  addendum: string | null;
  amendmentReason: string | null;
  latestVersion: boolean;
}

export interface Measurements {
  tempC: number | null;
  systolic: number | null;
  diastolic: number | null;
  heartRate: number | null;
  respRate: number | null;
  spo2: number | null;
  weightKg: number | null;
  heightCm: number | null;
}

export interface VitalsInput extends Measurements {
  takenAt: Date | null;
}

export interface VitalSign extends Measurements {
  id: string;
  recordedBy: string;
  recordedById: string;
  takenAt: Date;
}

export interface AllergyInput {
  substance: string;
  reaction: string | null;
  severity: AllergySeverity;
}

export interface Allergy extends AllergyInput {
  id: string;
  status: AllergyStatus;
  recordedAt: Date;
  recordedBy: string | null;
  recordedById: string | null;
  statusReason: string | null;
}
