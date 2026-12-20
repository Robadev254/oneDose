import { BadRequestException } from "@nestjs/common";
import { bodyObject, textField, uuid } from "../identity/identity.validation.js";
import type { PharmacyReviewAction, PrescriptionFilter } from "./pharmacy-review.types.js";

export function pharmacyFilter(value: unknown): PrescriptionFilter {
  switch (value) {
    case undefined:
    case "open": return "open";
    case "all":
    case "ordered":
    case "verified":
    case "held":
    case "partially_dispensed":
    case "dispensed": return value;
    default: throw new BadRequestException("Choose a valid prescription status.");
  }
}

export function pharmacyRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 2147483647) {
    throw new BadRequestException("A valid prescription revision is required.");
  }
  return value;
}

function pharmacyReason(value: unknown): string {
  const reason = textField(typeof value === "string" ? value.trim() : value, "Review reason", 1, 500);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u.test(reason)) {
    throw new BadRequestException("Enter a valid review reason.");
  }
  return reason;
}

export function pharmacyReviewInput(value: unknown): PharmacyReviewAction {
  const body = bodyObject(value, ["action", "revision", "allergiesReviewed", "reviewedAllergyIds", "reason"]);
  const revision = pharmacyRevision(body.revision);
  if (body.action === "hold" || body.action === "resume") {
    bodyObject(body, ["action", "revision", "reason"]);
    return { action: body.action, revision, reason: pharmacyReason(body.reason) };
  }
  if (body.action !== "verify") throw new BadRequestException("Choose a valid pharmacy action.");
  bodyObject(body, ["action", "revision", "allergiesReviewed", "reviewedAllergyIds"]);
  if (body.allergiesReviewed !== true || !Array.isArray(body.reviewedAllergyIds)) {
    throw new BadRequestException("Confirm which chart allergies you reviewed.");
  }
  const reviewedAllergyIds = body.reviewedAllergyIds.map((id) => uuid(id, "Reviewed allergy").toLowerCase()).sort();
  if (new Set(reviewedAllergyIds).size !== reviewedAllergyIds.length) {
    throw new BadRequestException("Reviewed allergy entries must be unique.");
  }
  return { action: "verify", revision, reviewedAllergyIds };
}
