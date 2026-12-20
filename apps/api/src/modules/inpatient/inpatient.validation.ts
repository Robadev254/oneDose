import { BadRequestException } from "@nestjs/common";
import { bodyObject, textField, uuid } from "../identity/identity.validation.js";

export const id = (value: unknown, label: string) => uuid(value, label).toLowerCase();
export function text(value: unknown, label: string, length: number) {
  const trimmed = textField(value, label, 1, length).trim();
  if (!trimmed) throw new BadRequestException(`${label} is required.`);
  return trimmed;
}

export function optional(value: unknown, label: string, length: number) {
  return value == null ? null : textField(value, label, 0, length).trim() || null;
}

export function choice<const Values extends readonly string[]>(value: unknown, label: string, values: Values): Values[number] {
  if (typeof value !== "string" || !values.includes(value)) throw new BadRequestException(`${label} is invalid.`);
  return value;
}

export function version(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 2147483646) {
    throw new BadRequestException("Revision is invalid.");
  }
  return value;
}

export function command(value: unknown, fields: readonly string[]) {
  const body = bodyObject(value, ["commandId", ...fields]);
  return { body, commandId: id(body.commandId, "Command ID") };
}

export const patientFields = ["mrn", "identityCheck"] as const;
export function identity(body: Record<string, unknown>) {
  return { mrn: text(body.mrn, "MRN", 100), identityCheck: text(body.identityCheck, "Second identifier", 300) };
}

export function localDueTime(value: unknown) {
  if (value == null || value === "") return null;
  const time = textField(value, "Due time", 16, 16);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(time) || time.startsWith("0000-")
      || !Number.isFinite(Date.parse(`${time}:00Z`)) || new Date(`${time}:00Z`).toISOString().slice(0, 16) !== time) {
    throw new BadRequestException("Enter a valid due date and time.");
  }
  return time;
}
