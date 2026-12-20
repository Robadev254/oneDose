import { BadRequestException } from "@nestjs/common";
import { bodyObject, textField, uuid } from "../identity/identity.validation.js";
import type { ConsentDecision, Contact, IdentityCandidate, ProfileInput } from "./registration.types.js";

export const candidateFields = ["firstName", "lastName", "dob", "nationalId", "birthCertificate"] as const;
export const profileFields = [
  ...candidateFields, "sex", "identityStatus", "phone", "address", "county", "shaMemberNo",
  "payerId", "nextOfKin", "consent", "duplicateAcknowledged",
] as const;

export function requiredText(value: unknown, label: string, maximum: number): string {
  const normalized = textField(value, label, 1, maximum).trim();
  if (!normalized || /\p{Cc}/u.test(normalized)) throw new BadRequestException(`Enter a valid ${label.toLowerCase()}.`);
  return normalized;
}

function optionalText(value: unknown, label: string, maximum: number): string | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value === "string" && value.trim() === "") return null;
  return requiredText(value, label, maximum);
}

function dateOfBirth(value: unknown, timezone: string): string | null {
  if (value === null || value === undefined) return null;
  const dob = textField(value, "Date of birth", 10, 10);
  const date = new Date(`${dob}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || dob.startsWith("0000") ||
    Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dob) {
    throw new BadRequestException("Enter a valid date of birth in YYYY-MM-DD format.");
  }
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  if (dob > today) throw new BadRequestException("Date of birth cannot be in the future.");
  return dob;
}

function phoneNumber(value: unknown, label = "Phone"): string | null | undefined {
  const text = optionalText(value, label, 40);
  if (text == null) return text;
  if (!/^\+?[0-9 ()-]+$/.test(text)) throw new BadRequestException(`Enter a valid ${label.toLowerCase()} number.`);
  const digits = text.replace(/[^0-9]/g, "");
  if (digits.length < 7 || digits.length > 15 || (text.startsWith("+") && digits.startsWith("0"))) {
    throw new BadRequestException(`Enter a valid ${label.toLowerCase()} number.`);
  }
  if (text.startsWith("+")) return `+${digits}`;
  if (/^0\d{9}$/.test(digits)) return `+254${digits.slice(1)}`;
  if (/^254\d{9}$/.test(digits)) return `+${digits}`;
  return digits;
}

function privateIdentifier(value: unknown, label: string): string | null | undefined {
  const text = optionalText(value, label, 80);
  if (text == null) return text;
  if (!/^[A-Za-z0-9 ._\/-]+$/.test(text) || !/[A-Za-z0-9]/.test(text)) {
    throw new BadRequestException(`Enter a valid ${label.toLowerCase()}.`);
  }
  return text;
}

export function candidateInput(body: Record<string, unknown>, timezone: string): IdentityCandidate {
  return {
    firstName: requiredText(body.firstName, "First name", 100).replace(/ +/g, " "),
    lastName: requiredText(body.lastName, "Last name", 100).replace(/ +/g, " "),
    dob: dateOfBirth(body.dob, timezone),
    nationalId: privateIdentifier(body.nationalId, "National ID"),
    birthCertificate: privateIdentifier(body.birthCertificate, "Birth certificate number"),
  };
}

function contactInput(value: unknown): Contact | null | undefined {
  if (value == null) return value;
  const body = bodyObject(value, ["name", "relationship", "phone"]);
  return {
    name: requiredText(body.name, "Contact name", 160),
    relationship: requiredText(body.relationship, "Relationship", 80),
    phone: phoneNumber(body.phone, "Contact phone") ?? null,
  };
}

function consentInput(value: unknown): ConsentDecision | undefined {
  if (value === undefined) return undefined;
  const body = bodyObject(value, ["status", "policyVersion"]);
  const status = body.status;
  if (status !== "granted" && status !== "declined" && status !== "withdrawn") {
    throw new BadRequestException("Consent status must be granted, declined or withdrawn.");
  }
  return { status, policyVersion: requiredText(body.policyVersion, "Policy version", 80) };
}

export function profileInput(body: Record<string, unknown>, timezone: string): ProfileInput {
  const candidate = candidateInput(body, timezone);
  const { sex, identityStatus, payerId, duplicateAcknowledged } = body;
  if (sex !== "female" && sex !== "male" && sex !== "other" && sex !== "unknown") {
    throw new BadRequestException("Choose a valid sex.");
  }
  if (identityStatus !== "verified" && identityStatus !== "temporary") {
    throw new BadRequestException("Choose a verified or temporary identity.");
  }
  if (identityStatus === "verified" && !candidate.dob) {
    throw new BadRequestException("A verified identity requires a date of birth.");
  }
  if (duplicateAcknowledged !== undefined && typeof duplicateAcknowledged !== "boolean") {
    throw new BadRequestException("Duplicate acknowledgment must be true or false.");
  }
  return {
    ...candidate, sex, identityStatus,
    phone: phoneNumber(body.phone),
    address: optionalText(body.address, "Address", 500),
    county: optionalText(body.county, "County", 100),
    shaMemberNo: optionalText(body.shaMemberNo, "SHA member number", 80),
    payerId: payerId == null ? payerId : uuid(payerId, "Payer"),
    nextOfKin: contactInput(body.nextOfKin),
    consent: consentInput(body.consent),
    duplicateAcknowledged: duplicateAcknowledged === true,
  };
}

export function profileVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 2147483647) {
    throw new BadRequestException("A valid patient record version is required.");
  }
  return value;
}
