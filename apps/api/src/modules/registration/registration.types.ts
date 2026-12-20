export type Sex = "female" | "male" | "other" | "unknown";
export type IdentityStatus = "verified" | "temporary";
export type PatientStatus = "active" | "merged" | "deceased";
export type ConsentStatus = "granted" | "declined" | "withdrawn";

export interface PatientSummary {
  id: string;
  mrn: string;
  firstName: string;
  lastName: string;
  dob: string | null;
  sex: Sex;
  identityStatus: IdentityStatus;
  status: PatientStatus;
}

export interface Contact {
  name: string;
  relationship: string;
  phone: string | null;
}

export interface ConsentDecision {
  status: ConsentStatus;
  policyVersion: string;
}

export interface PatientDetail extends PatientSummary {
  phone: string | null;
  address: string | null;
  county: string | null;
  hasNationalId: boolean;
  hasBirthCertificate: boolean;
  shaMemberNo: string | null;
  payerId: string | null;
  nextOfKin: Contact | null;
  consentHistory: (ConsentDecision & { recordedAt: string })[];
  mergedInto: string | null;
  version: number;
}

export interface IdentityCandidate {
  firstName: string;
  lastName: string;
  dob: string | null;
  nationalId?: string | null;
  birthCertificate?: string | null;
}

export interface ProfileInput extends IdentityCandidate {
  sex: Sex;
  identityStatus: IdentityStatus;
  phone?: string | null;
  address?: string | null;
  county?: string | null;
  shaMemberNo?: string | null;
  payerId?: string | null;
  nextOfKin?: Contact | null;
  consent?: ConsentDecision;
  duplicateAcknowledged: boolean;
}

export interface PatientMatch {
  patient: PatientSummary;
  strength: "exact" | "possible";
}
