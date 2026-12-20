export type AppointmentStatus = "booked" | "arrived" | "completed" | "cancelled" | "no_show";
export type QueueStatus = "waiting" | "called" | "in_service" | "done" | "cancelled" | "skipped" | "routed";
export type QueueAction = "call" | "start" | "complete" | "skip" | "cancel" | "recall" | "route";

export interface AppointmentSlot {
  departmentId: string;
  staffId: string | null;
  startAt: string;
  endAt: string;
}

export type AppointmentChange =
  | ({ action: "reschedule"; version: number; reason: string } & AppointmentSlot)
  | { action: "cancel" | "no_show" | "complete"; version: number; reason: string | null };

export interface QueueChange {
  action: QueueAction;
  version: number;
  reason: string | null;
  departmentId: string | null;
}

interface PatientReference {
  patientId: string;
  firstName: string;
  lastName: string;
  mrn: string;
}

export interface Appointment extends PatientReference {
  id: string;
  departmentId: string;
  departmentName: string;
  staffId: string | null;
  staffName: string | null;
  startAt: Date;
  endAt: Date;
  status: AppointmentStatus;
  version: number;
}

export interface QueueTicket extends PatientReference {
  id: string;
  visitId: string;
  departmentId: string;
  departmentName: string;
  serviceDay: string;
  number: string;
  status: QueueStatus;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}
