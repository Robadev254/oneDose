import { BadRequestException } from "@nestjs/common";
import { bodyObject, textField } from "../identity/identity.validation.js";
import type { AllergyInput, AllergyStatus, SoapInput, VitalsInput, WorklistStatus } from "./ehr-core.types.js";

export function worklistStatus(value: unknown): WorklistStatus {
  if (value === undefined || value === "open") return "open";
  if (value === "completed" || value === "all") return value;
  throw new BadRequestException("Choose open, completed or all visits.");
}

export function clinicalText(value: unknown, label: string, max: number, required = true): string {
  const text = textField(value, label, 0, max).trim().replace(/\r\n?/g, "\n");
  if ((required && !text) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u.test(text)) {
    throw new BadRequestException(`Enter a valid ${label.toLowerCase()}.`);
  }
  return text;
}

export function soapInput(value: unknown): SoapInput {
  const soap = bodyObject(value, ["subjective", "objective", "assessment", "plan"]);
  return {
    subjective: clinicalText(soap.subjective ?? "", "Subjective", 8000, false),
    objective: clinicalText(soap.objective ?? "", "Objective", 8000, false),
    assessment: clinicalText(soap.assessment ?? "", "Assessment", 8000, false),
    plan: clinicalText(soap.plan ?? "", "Plan", 8000, false),
  };
}

export function positiveRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 2147483647) {
    throw new BadRequestException("A valid note revision is required.");
  }
  return value;
}

function measurement(value: unknown, label: string, min: number, max: number, decimals: number): number | null {
  if (value === undefined || value === null) return null;
  const scale = 10 ** decimals;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max ||
    Math.round(value * scale) / scale !== value) {
    throw new BadRequestException(`${label} must be between ${min} and ${max} with at most ${decimals} decimal places.`);
  }
  return value;
}

function observedTime(value: unknown): Date | null {
  if (value === undefined || value === null) return null;
  const text = textField(value, "Observation time", 17, 35);
  const time = new Date(text);
  const day = new Date(`${text.slice(0, 10)}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(text) ||
    !Number.isFinite(time.getTime()) || !Number.isFinite(day.getTime()) ||
    text.startsWith("0000-") || day.toISOString().slice(0, 10) !== text.slice(0, 10)) {
    throw new BadRequestException("Enter an observation time with a timezone.");
  }
  if (time.getTime() > Date.now()) throw new BadRequestException("Observation time cannot be in the future.");
  return time;
}

export function vitalsInput(value: unknown): VitalsInput {
  const body = bodyObject(value, ["tempC", "systolic", "diastolic", "heartRate", "respRate", "spo2", "weightKg", "heightCm", "takenAt"]);
  const measurements = {
    tempC: measurement(body.tempC, "Temperature", 0.1, 999.9, 1),
    systolic: measurement(body.systolic, "Systolic pressure", 1, 32767, 0),
    diastolic: measurement(body.diastolic, "Diastolic pressure", 1, 32767, 0),
    heartRate: measurement(body.heartRate, "Heart rate", 0, 32767, 0),
    respRate: measurement(body.respRate, "Respiratory rate", 0, 32767, 0),
    spo2: measurement(body.spo2, "Oxygen saturation", 0, 100, 2),
    weightKg: measurement(body.weightKg, "Weight", 0.001, 9999.999, 3),
    heightCm: measurement(body.heightCm, "Height", 0.01, 9999.99, 2),
  };
  if (Object.values(measurements).every((value) => value === null)) {
    throw new BadRequestException("Enter at least one observation.");
  }
  if (measurements.systolic !== null && measurements.diastolic !== null && measurements.systolic < measurements.diastolic) {
    throw new BadRequestException("Check the systolic and diastolic pressures.");
  }
  return { ...measurements, takenAt: observedTime(body.takenAt) };
}

export function allergyInput(value: unknown): AllergyInput {
  const body = bodyObject(value, ["substance", "reaction", "severity"]);
  const severity = body.severity ?? "unknown";
  if (severity !== "mild" && severity !== "moderate" && severity !== "severe" && severity !== "unknown") {
    throw new BadRequestException("Choose a valid allergy severity.");
  }
  return {
    substance: clinicalText(body.substance, "Substance", 150),
    reaction: clinicalText(body.reaction ?? "", "Reaction", 500, false) || null,
    severity,
  };
}

export function allergyStatusInput(value: unknown): { status: Exclude<AllergyStatus, "active">; reason: string } {
  const body = bodyObject(value, ["status", "reason"]);
  if (body.status !== "inactive" && body.status !== "entered_in_error") {
    throw new BadRequestException("Choose inactive or entered in error.");
  }
  return { status: body.status, reason: clinicalText(body.reason, "Status reason", 500) };
}
