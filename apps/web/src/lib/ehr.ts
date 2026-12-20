export const ehrKey = ["ehr"] as const;
export const ehrPath = "/modules/ehr";
export const ehrVisitPath = (visitId: string) => `${ehrPath}/visits/${encodeURIComponent(visitId)}`;
export const ehrVisitApi = (visitId: string) => `ehr/visits/${encodeURIComponent(visitId)}`;

export type EhrScope = readonly string[];

export interface EhrPatient {
  id: string;
  mrn: string;
  firstName: string;
  lastName: string;
  dob: string | null;
  sex: string;
  identityStatus: "verified" | "temporary";
}

export interface EhrVisit {
  id: string;
  visitNo: string;
  type: "opd" | "ipd" | "emergency" | "day_case";
  status: "open" | "closed" | "cancelled";
  openedAt: string;
  clinicalCompletedAt: string | null;
  departmentName: string | null;
  admissionId: string | null;
  admissionRequestId: string | null;
  patient: EhrPatient;
}

export interface EhrAllergy {
  id: string;
  substance: string;
  reaction: string | null;
  severity: "mild" | "moderate" | "severe" | "unknown";
  status: "active" | "inactive" | "entered_in_error";
  recordedAt: string;
  recordedBy: string | null;
  recordedById: string | null;
  statusReason: string | null;
}

export const vitalFields = [
  { key: "tempC", label: "Temperature", unit: "°C", step: "0.1" },
  { key: "systolic", label: "Systolic blood pressure", unit: "mmHg", step: "1" },
  { key: "diastolic", label: "Diastolic blood pressure", unit: "mmHg", step: "1" },
  { key: "heartRate", label: "Heart rate", unit: "bpm", step: "1" },
  { key: "respRate", label: "Respiratory rate", unit: "breaths/min", step: "1" },
  { key: "spo2", label: "Oxygen saturation", unit: "%", step: "0.01" },
  { key: "weightKg", label: "Weight", unit: "kg", step: "0.001" },
  { key: "heightCm", label: "Height", unit: "cm", step: "0.01" },
] as const;

export type Measurements = Record<(typeof vitalFields)[number]["key"], number | null>;

export interface EhrVital extends Measurements {
  id: string;
  takenAt: string;
  recordedBy: string | null;
  recordedById: string | null;
}

export interface EhrNote {
  id: string;
  noteKey: string;
  kind: "soap" | "nursing";
  version: number;
  revision: number;
  soap: Record<string, unknown>;
  diagnoses: unknown[];
  createdAt: string;
  signedAt: string | null;
  authorId: string | null;
  authorName: string | null;
  addendum: string | null;
  amendmentReason: string | null;
  latestVersion: boolean;
}

export interface EhrChart {
  visit: EhrVisit;
  notes: EhrNote[];
  noteTotal: number;
  vitals: EhrVital[];
  vitalTotal: number;
  allergies: EhrAllergy[];
  history: EhrVisit[];
  historyTotal: number;
}

export function ehrPatientName(patient: EhrPatient): string {
  return `${patient.firstName} ${patient.lastName}`;
}

export function isEhrVisitWritable(visit: EhrVisit): boolean {
  return visit.status === "open" && !visit.clinicalCompletedAt;
}

export function ehrVisitStatus(visit: EhrVisit): string {
  if (visit.status === "cancelled") return "Cancelled";
  if (visit.clinicalCompletedAt) return "Clinically complete";
  return visit.status === "open" ? "Open" : "Closed";
}

export const ehrVisitType: Record<EhrVisit["type"], string> = {
  opd: "Outpatient", ipd: "Inpatient", emergency: "Emergency", day_case: "Day case",
};

export function ehrDateTime(timestamp: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-KE", {
    dateStyle: "medium", timeStyle: "short", timeZone: timezone,
  }).format(new Date(timestamp));
}

export function ehrFormText(data: FormData, field: string): string {
  const value = data.get(field);
  return typeof value === "string" ? value.trim() : "";
}
