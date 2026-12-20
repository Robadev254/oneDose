export const inpatientKey = ["inpatient"] as const;
export const inpatientPath = "/modules/adt";
export const tasksPath = "/modules/tasks";
export const admissionPath = (id: string) => `${inpatientPath}/admissions/${id}`;
export const requestPath = (id: string) => `${inpatientPath}/requests/${id}`;

export const inpatientStatuses: Record<string, string> = {
  requested: "Requested", reserved: "Reserved", admitted: "Admitted", cancelled: "Cancelled",
  free: "Available", occupied: "Occupied", cleaning: "Cleaning", out_of_service: "Out of service",
  assigned: "Assigned", in_progress: "In progress", done: "Done", open: "Open", escalated: "Escalated",
  pending: "Pending", accepted: "Accepted", declined: "Declined", withdrawn: "Withdrawn",
  signed: "Signed", departed: "Departed",
};
export const taskPriorities: Record<number, string> = { 1: "Routine", 2: "Priority", 3: "Urgent" };

export type WardScope = readonly string[];
export interface StaffOption { id: string; username: string; role: "doctor" | "nurse" }
export interface WardBed {
  id: string; code: string; status: string; revision: number;
  admissionId: string | null; requestId: string | null;
  patientName: string | null; mrn: string | null;
}
export interface Ward { id: string; name: string; beds: WardBed[] }
export interface InpatientPerson {
  patientName: string; patientId: string; mrn: string; dateOfBirth: string | null;
  visitId: string; visitNumber: string;
}
export interface AdmissionRequest extends InpatientPerson {
  id: string; status: string; requestedAt: string; wardName: string; wardId: string;
  bedCode: string | null; bedId: string | null; admissionId: string | null; requestedBy: string;
  reason: string | null; cancellationReason: string | null; cancelledAt: string | null;
  reservedAt: string | null; reservedBy: string | null;
}
export interface Admission extends InpatientPerson {
  id: string; requestId: string | null; admittedAt: string; dischargedAt: string | null;
  ownerId: string | null; owner: string | null; ownerActive: boolean;
  wardName: string; wardId: string; bedCode: string; bedId: string;
  admittedBy: string | null; departedBy: string | null; departureNote: string | null;
}
export interface PendingCustody {
  id: string; senderId: string; receiverId: string; sender: string; receiver: string; offeredAt: string;
}
export interface WardAdmission {
  admission: Admission;
  transfer?: PendingCustody & { bedCode: string; wardName: string; reason: string };
  handoff?: PendingCustody & { situation: string; nextActions: string };
  discharge?: { id: string; summary: string; followUp: string; signedBy: string; signedAt: string; status: string };
  history?: { id: string; kind: string; status: string; at: string; decidedAt: string | null; note: string;
    destination: string | null; outcome: string | null; sender: string | null; receiver: string | null }[];
  total?: number;
}
export interface CareTask {
  id: string; admissionId: string; title: string; status: string; priority: number; revision: number;
  creatorId: string; creator: string; assigneeId: string; assignee: string;
  dueAt: string | null; createdAt: string; startedAt: string | null; completedAt: string | null;
  patientName: string; mrn: string; visitNumber: string;
}
