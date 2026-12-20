import { BadRequestException } from "@nestjs/common";
import { bodyObject, textField, uuid } from "../identity/identity.validation.js";
import type { AppointmentChange, AppointmentSlot, QueueChange } from "./scheduling.types.js";

export const slotFields = ["departmentId", "staffId", "startAt", "endAt"] as const;

export function serviceDay(value: unknown, timezone: string): string {
  if (value === undefined) {
    return new Intl.DateTimeFormat("sv-SE", {
      timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date());
  }
  const date = textField(value, "Date", 10, 10);
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith("0000") ||
    !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new BadRequestException("Enter a valid date in YYYY-MM-DD format.");
  }
  return date;
}

function appointmentTime(value: unknown, label: string, timezone: string): string {
  const time = textField(value, label, 16, 35);
  const match = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/.exec(time);
  if (!match) throw new BadRequestException(`Enter a valid ${label.toLowerCase()}.`);
  serviceDay(time.slice(0, 10), timezone);
  if (!match[1]) return time;
  const normalized = new Date(time).toISOString();
  serviceDay(normalized.slice(0, 10), timezone);
  return normalized;
}

export function appointmentSlot(body: Record<string, unknown>, timezone: string): AppointmentSlot {
  return {
    departmentId: uuid(body.departmentId, "Department").toLowerCase(),
    staffId: body.staffId == null ? null : uuid(body.staffId, "Clinician").toLowerCase(),
    startAt: appointmentTime(body.startAt, "Start time", timezone),
    endAt: appointmentTime(body.endAt, "End time", timezone),
  };
}

export function rowVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 2147483647) {
    throw new BadRequestException("A valid record version is required.");
  }
  return value;
}

function reasonText(value: unknown): string {
  const reason = textField(value, "Reason", 1, 500).trim();
  if (!reason || /\p{Cc}/u.test(reason)) throw new BadRequestException("Enter a valid reason.");
  return reason;
}

export function appointmentChange(data: unknown, timezone: string): AppointmentChange {
  const body = bodyObject(data, ["action", "version", "reason", ...slotFields]);
  const { action } = body;
  if (action === "reschedule") {
    return { action, version: rowVersion(body.version), reason: reasonText(body.reason), ...appointmentSlot(body, timezone) };
  }
  if (action !== "cancel" && action !== "no_show" && action !== "complete") {
    throw new BadRequestException("Choose a valid appointment action.");
  }
  bodyObject(body, ["action", "version", "reason"]);
  return {
    action,
    version: rowVersion(body.version),
    reason: action === "complete" && body.reason === undefined ? null : reasonText(body.reason),
  };
}

export function queueChange(data: unknown): QueueChange {
  const body = bodyObject(data, ["action", "version", "reason", "departmentId"]);
  const { action } = body;
  if (action !== "call" && action !== "start" && action !== "complete" && action !== "skip" && action !== "cancel" &&
    action !== "recall" && action !== "route") {
    throw new BadRequestException("Choose a valid queue action.");
  }
  if (action !== "route" && body.departmentId !== undefined) throw new BadRequestException("Only routing requires a destination.");
  const hasRequiredReason = action === "skip" || action === "cancel" || action === "route";
  return {
    action,
    version: rowVersion(body.version),
    reason: !hasRequiredReason && body.reason === undefined ? null : reasonText(body.reason),
    departmentId: action === "route" ? uuid(body.departmentId, "Destination department").toLowerCase() : null,
  };
}
