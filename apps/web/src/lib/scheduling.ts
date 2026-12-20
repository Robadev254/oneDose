import type { SessionUser } from "./identity";

export const schedulingKey = ["scheduling"] as const;
export const schedulingPath = "/modules/scheduling";

export interface Department {
  id: string;
  name: string;
  type: string;
}

export interface SchedulingOptions {
  departments: Department[];
  clinicians: { id: string; name: string; departmentId: string | null }[];
}

interface ScheduledPatient {
  id: string;
  patientId: string;
  firstName: string;
  lastName: string;
  mrn: string;
  departmentId: string;
  departmentName: string;
  version: number;
}

export interface Appointment extends ScheduledPatient {
  staffId: string | null;
  staffName: string | null;
  startAt: string;
  endAt: string;
  status: "booked" | "arrived" | "completed" | "cancelled" | "no_show";
}

export interface QueueTicket extends ScheduledPatient {
  visitId: string;
  serviceDay: string;
  number: string;
  status: "waiting" | "called" | "in_service" | "done" | "skipped" | "cancelled" | "routed";
  createdAt: string;
  updatedAt: string;
}

export type SchedulingScope = readonly string[];
export type AppointmentAction = "reschedule" | "cancel" | "no_show" | "complete" | "check-in";
export type QueueAction = "call" | "start" | "complete" | "skip" | "recall" | "cancel" | "route";

export const canManageBookings = (user: SessionUser) => ["registrar", "admin"].includes(user.role);
export const canRunClinicalQueue = (user: SessionUser) => ["doctor", "nurse", "admin"].includes(user.role);

export function facilityDateTime(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find(({ type }) => type === name)?.value;
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

export function schedulingTime(value: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-KE", {
    timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date(value));
}

export const appointmentStatus: Record<Appointment["status"], string> = {
  booked: "Booked", arrived: "Checked in", completed: "Completed", cancelled: "Cancelled", no_show: "No-show",
};

export const queueStatus: Record<QueueTicket["status"], string> = {
  waiting: "Waiting", called: "Called", in_service: "In service", done: "Completed",
  skipped: "Skipped", cancelled: "Cancelled", routed: "Routed",
};
