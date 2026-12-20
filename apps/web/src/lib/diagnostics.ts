export const diagnosticsKey = ["diagnostics"] as const;
export const diagnosticModules = { lab: "Laboratory", radiology: "Radiology" } as const;
export type DiagnosticModule = keyof typeof diagnosticModules;
export const diagnosticPriority = { 1: "Urgent", 2: "Priority", 3: "Routine" } as const;
export const diagnosticStatus: Record<string, string> = {
  ordered: "Ordered", collected: "Collected", in_progress: "In progress", resulted: "Draft awaiting release",
  verified: "Released", received: "Received", rejected: "Rejected", requested: "Requested",
  scheduled: "Scheduled", performed: "Performed", reported: "Reported", cancelled: "Cancelled",
};

export interface DiagnosticPatient {
  mrn: string;
  patientName: string;
  dateOfBirth: string | null;
}

export interface DiagnosticOrder extends DiagnosticPatient {
  id: string;
  visitId: string;
  visitNumber: string;
  name: string;
  priority: keyof typeof diagnosticPriority;
  status: string;
  signedAt: string;
  orderedBy: string | null;
}

export interface Specimen {
  id: string;
  label: string;
  type: string;
  status: string;
  replacesId: string | null;
  collectedAt: string | null;
  collectedBy?: string | null;
  receivedAt?: string | null;
  receivedBy?: string | null;
  rejectedAt?: string | null;
  rejectedBy?: string | null;
  rejectionReason: string | null;
}

export interface LabVersion {
  id: string;
  specimenId: string;
  analyteId: string;
  analyte: string;
  value: string;
  unit: string | null;
  refLow: string | null;
  refHigh: string | null;
  flag: string | null;
  version: number;
  revision: number;
  reason: string | null;
  enteredAt: string;
  enteredBy: string | null;
  enteredById: string | null;
  verifiedAt: string | null;
  verifiedBy: string | null;
}

export interface Study {
  id: string;
  accession: string;
  modality: string | null;
  status: string;
  studyReference: string | null;
  scheduledAt: string | null;
  scheduledBy: string | null;
  performedAt: string | null;
  performedBy: string | null;
}

export interface ImagingVersion {
  id: string;
  studyId: string;
  version: number;
  revision: number;
  findings: string;
  impression: string | null;
  critical: boolean;
  reason: string | null;
  authoredBy: string | null;
  authoredById: string | null;
  signedAt: string | null;
  signedBy: string | null;
}

export interface LabDetail {
  order: DiagnosticOrder;
  specimens: Specimen[];
  results: LabVersion[];
}

export interface ImagingDetail {
  order: DiagnosticOrder;
  studies: Study[];
  reports: ImagingVersion[];
}

export const reviewStatuses = {
  pending: "Awaiting acknowledgement", follow_up: "Follow-up open", acknowledged: "Acknowledged", closed: "Follow-up closed",
} as const;
export type ReviewStatus = keyof typeof reviewStatuses;
export interface ReleaseReview {
  id: string;
  critical: boolean;
  reviewStatus: ReviewStatus;
  amendmentReason: string | null;
  review: {
    acknowledgedAt: string;
    acknowledgedBy: string;
    plan: string | null;
    closedAt: string | null;
    closedBy: string | null;
    outcome: string | null;
  } | null;
}
