import { BadRequestException } from "@nestjs/common";
import { bodyObject, textField, uuid } from "../identity/identity.validation.js";

export const diagnosticId = (value: unknown, label: string) => uuid(value, label).toLowerCase();

export function requiredText(value: unknown, label: string, max: number): string {
  const text = textField(value, label, 1, max).trim();
  if (!text) throw new BadRequestException(`${label} is required.`);
  return text;
}

export function optionalText(value: unknown, label: string, max: number): string | null {
  return value == null ? null : textField(value, label, 0, max).trim() || null;
}

export function choice<const T extends readonly string[]>(value: unknown, label: string, options: T): T[number] {
  if (typeof value !== "string" || !options.includes(value)) throw new BadRequestException(`${label} is invalid.`);
  return value;
}

function scanCode(value: unknown, label: string): string {
  const code = requiredText(value, label, 64);
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(code)) throw new BadRequestException(`${label} contains unsupported characters.`);
  return code.toUpperCase();
}

function timestamp(value: unknown): string {
  const time = textField(value, "Scheduled time", 20, 29);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/.test(time)
      || time.startsWith("0000-") || !Number.isFinite(Date.parse(time))) throw new BadRequestException("Enter a valid scheduled time with a time zone.");
  const utcClock = new Date(`${time.slice(0, 19)}Z`).toISOString().slice(0, 19);
  if (utcClock !== time.slice(0, 19)) throw new BadRequestException("Enter a valid scheduled date and time.");
  return new Date(time).toISOString();
}

function optionalId(value: unknown, label: string) {
  return value == null ? null : diagnosticId(value, label);
}

export function collectInput(value: unknown) {
  const body = bodyObject(value, ["label", "type", "mrn", "identityCheck", "replacesId"]);
  return {
    label: scanCode(body.label, "Specimen label"), type: requiredText(body.type, "Specimen type", 80),
    mrn: requiredText(body.mrn, "MRN", 100), identityCheck: requiredText(body.identityCheck, "Second identifier", 300),
    replacesId: optionalId(body.replacesId, "Rejected specimen"),
  };
}

export function custodyInput(value: unknown) {
  const body = bodyObject(value, ["action", "label", "reason"]);
  const action = choice(body.action, "Custody action", ["receive", "reject"]);
  if (action === "receive" && body.reason !== undefined) throw new BadRequestException("Only rejection takes a reason.");
  return {
    action, label: scanCode(body.label, "Specimen label"),
    reason: action === "reject" ? requiredText(body.reason, "Rejection reason", 500) : null,
  };
}

function scheduleTime(value: unknown): string {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    timestamp(`${value}:00Z`);
    return value;
  }
  return timestamp(value);
}

export function scheduleInput(value: unknown) {
  const body = bodyObject(value, ["accession", "modality", "scheduledAt"]);
  return {
    accession: scanCode(body.accession, "Accession"), modality: requiredText(body.modality, "Modality", 80),
    scheduledAt: scheduleTime(body.scheduledAt),
  };
}

export function rescheduleInput(value: unknown) {
  const body = bodyObject(value, ["scheduledAt", "expectedScheduledAt"]);
  return { scheduledAt: scheduleTime(body.scheduledAt), expectedScheduledAt: timestamp(body.expectedScheduledAt) };
}

export function performInput(value: unknown) {
  const body = bodyObject(value, ["accession", "studyReference", "mrn", "identityCheck"]);
  return {
    accession: scanCode(body.accession, "Accession"), studyReference: requiredText(body.studyReference, "Study reference", 128),
    mrn: requiredText(body.mrn, "MRN", 100), identityCheck: requiredText(body.identityCheck, "Second identifier", 300),
  };
}

function revision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 2147483646) {
    throw new BadRequestException("Draft revision is invalid.");
  }
  return value;
}

export function releaseInput(value: unknown) {
  return revision(bodyObject(value, ["revision"]).revision);
}

export function labDraftInput(value: unknown, edit: boolean) {
  const body = bodyObject(value, ["value", "flag", "reason", ...(edit ? ["revision"] : ["analyteId", "previousId"])]);
  return {
    value: requiredText(body.value, "Result value", 250),
    flag: body.flag == null ? null : choice(body.flag, "Result flag", ["N", "L", "H", "LL", "HH"]),
    reason: optionalText(body.reason, "Amendment reason", 500),
    analyteId: edit ? null : diagnosticId(body.analyteId, "Analyte"),
    previousId: optionalId(body.previousId, "Previous result"),
    revision: edit ? revision(body.revision) : null,
  };
}

export function imagingDraftInput(value: unknown, edit: boolean) {
  const body = bodyObject(value, ["findings", "impression", "critical", "reason", ...(edit ? ["revision"] : ["previousId"])]);
  if (typeof body.critical !== "boolean") throw new BadRequestException("Specify whether this is a critical report.");
  return {
    findings: requiredText(body.findings, "Findings", 5000), impression: requiredText(body.impression, "Impression", 3000),
    critical: body.critical, reason: optionalText(body.reason, "Amendment reason", 500),
    previousId: optionalId(body.previousId, "Previous report"),
    revision: edit ? revision(body.revision) : null,
  };
}

export function reviewInput(value: unknown) {
  const body = bodyObject(value, ["action", "plan", "outcome"]);
  const action = choice(body.action, "Review action", ["acknowledge", "close"]);
  if ((action === "close" && body.plan !== undefined) || (action === "acknowledge" && body.outcome !== undefined)) {
    throw new BadRequestException("The review fields do not match the action.");
  }
  return {
    action, plan: optionalText(body.plan, "Follow-up plan", 1000),
    outcome: action === "close" ? requiredText(body.outcome, "Follow-up outcome", 1000) : null,
  };
}
