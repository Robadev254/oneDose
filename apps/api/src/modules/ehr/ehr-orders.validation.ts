import { BadRequestException } from "@nestjs/common";
import { bodyObject, textField, uuid } from "../identity/identity.validation.js";
import type { OrderKind, SignOrder } from "./ehr-orders.types.js";

const commonFields = ["kind", "priority", "requestId"];
const prescriptionFields = [
  "itemId", "dose", "route", "frequency", "durationDays", "quantity", "allergiesReviewed", "reviewedAllergyIds",
];

export function clinicalOrderKind(value: unknown): OrderKind {
  if (value !== "lab" && value !== "imaging" && value !== "procedure" && value !== "drug") {
    throw new BadRequestException("Choose a valid order kind.");
  }
  return value;
}

function clinicalText(value: unknown, label: string, max: number) {
  const text = typeof value === "string" ? value.trim() : value;
  const field = textField(text, label, 1, max);
  if (/[\u0000-\u001F\u007F-\u009F\uD800-\uDFFF]/u.test(field)) {
    throw new BadRequestException(`Enter a valid ${label.toLowerCase()}.`);
  }
  return field;
}

function duration(value: unknown) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 2147483647) {
    throw new BadRequestException("Duration in days must be a positive whole number.");
  }
  return value;
}

function quantity(value: unknown) {
  if (typeof value !== "number" || value <= 0 || !/^\d{1,11}(?:\.\d{1,3})?$/.test(String(value))) {
    throw new BadRequestException("Quantity must be positive with up to three decimal places.");
  }
  return value;
}

function allergyIds(value: unknown) {
  if (!Array.isArray(value)) throw new BadRequestException("Provide the allergy entries you reviewed.");
  const ids = value.map((id) => uuid(id, "Reviewed allergy").toLowerCase()).sort();
  if (new Set(ids).size !== ids.length) throw new BadRequestException("Reviewed allergy entries must be unique.");
  return ids;
}

export function signOrderInput(value: unknown): SignOrder {
  const data = bodyObject(value, [...commonFields, "serviceId", ...prescriptionFields]);
  const kind = clinicalOrderKind(data.kind);
  bodyObject(data, [...commonFields, ...(kind === "drug" ? prescriptionFields : ["serviceId"])]);

  const priority = data.priority;
  if (priority !== 1 && priority !== 2 && priority !== 3) {
    throw new BadRequestException("Choose a valid order priority.");
  }
  const requestId = data.requestId === undefined ? null : uuid(data.requestId, "Signing request").toLowerCase();
  if (kind !== "drug") return { kind, priority, requestId, serviceId: uuid(data.serviceId, "Service").toLowerCase() };

  if (data.allergiesReviewed !== true) throw new BadRequestException("Confirm that you reviewed the chart allergies.");
  return {
    kind,
    priority,
    requestId,
    itemId: uuid(data.itemId, "Medication").toLowerCase(),
    dose: clinicalText(data.dose, "Dose", 200),
    route: clinicalText(data.route, "Route", 100),
    frequency: clinicalText(data.frequency, "Frequency", 200),
    durationDays: duration(data.durationDays),
    quantity: quantity(data.quantity),
    reviewedAllergyIds: allergyIds(data.reviewedAllergyIds),
  };
}

export function cancelOrderInput(value: unknown) {
  const data = bodyObject(value, ["action", "reason"]);
  if (data.action !== "cancel") throw new BadRequestException("Choose a valid order action.");
  return clinicalText(data.reason, "Cancellation reason", 500);
}
