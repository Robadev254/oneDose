import { BadRequestException } from "@nestjs/common";
import { normalizeRecoveryEmail } from "./recovery-email.js";

export function bodyObject(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new BadRequestException("Send a JSON object.");
  }
  const object = value as Record<string, unknown>;
  if (Object.keys(object).some((key) => !fields.includes(key))) {
    throw new BadRequestException("The request contains an unsupported field.");
  }
  return object;
}

function boundedText(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== "string" || value.length < min || value.length > max) {
    throw new BadRequestException(`${label} must have ${min} to ${max} characters.`);
  }
  return value;
}

export function textField(value: unknown, label: string, min: number, max: number): string {
  const text = boundedText(value, label, min, max);
  if (/[\u0000\uD800-\uDFFF]/u.test(text)) throw new BadRequestException(`${label} contains unsupported characters.`);
  return text;
}

export const newPassword = (value: unknown) => boundedText(value, "Password", 12, 128);
export const existingPassword = (value: unknown) => boundedText(value, "Password", 1, 128);

export function recoveryEmail(value: unknown): string {
  const email = typeof value === "string" && normalizeRecoveryEmail(value);
  if (!email) throw new BadRequestException("Enter a valid recovery email address.");
  return email;
}

export function uuid(value: unknown, label: string): string {
  const id = textField(value, label, 36, 36);
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) {
    throw new BadRequestException(`${label} must be a UUID.`);
  }
  return id;
}

export function pageOffset(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== "string" || !/^[1-9]\d{0,5}$/.test(value)) {
    throw new BadRequestException("Page must be a positive integer.");
  }
  return (Number(value) - 1) * 25;
}
