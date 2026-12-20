import { BadRequestException } from "@nestjs/common";
import { bodyObject, textField, uuid } from "../identity/identity.validation.js";
import type { DispenseInput, StockReceiptInput } from "./pharmacy-stock.types.js";

function requiredText(value: unknown, label: string, max: number): string {
  const field = textField(typeof value === "string" ? value.trim() : value, label, 1, max);
  if (/[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(field)) {
    throw new BadRequestException(`Enter a valid ${label.toLowerCase()}.`);
  }
  return field;
}

function positiveQuantity(value: unknown): number {
  if (typeof value !== "number" || value <= 0 || !/^\d{1,11}(?:\.\d{1,3})?$/.test(String(value))) {
    throw new BadRequestException("Enter a positive quantity with up to three decimal places.");
  }
  return value;
}

function expiryDate(value: unknown): string {
  const field = textField(value, "Expiry date", 10, 10);
  const date = new Date(`${field}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(field) || !Number.isFinite(date.getTime()) ||
      field.startsWith("0000-") || date.toISOString().slice(0, 10) !== field) {
    throw new BadRequestException("Enter a valid expiry date in YYYY-MM-DD format.");
  }
  return field;
}

export function stockReceiptInput(input: unknown): StockReceiptInput {
  const data = bodyObject(input, ["itemId", "batchNo", "expiryDate", "quantity", "commandId"]);
  return {
    itemId: uuid(data.itemId, "Medication item").toLowerCase(),
    batchNo: requiredText(data.batchNo, "Batch number", 128),
    expiryDate: expiryDate(data.expiryDate),
    quantity: positiveQuantity(data.quantity),
    commandId: uuid(data.commandId, "Receipt command").toLowerCase(),
  };
}

export function dispenseInput(input: unknown): DispenseInput {
  const data = bodyObject(input, ["batchId", "quantity", "revision", "commandId", "mrn", "patientName"]);
  const { revision } = data;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1 || revision > 2147483647) {
    throw new BadRequestException("Refresh the prescription to get its current revision.");
  }
  return {
    batchId: uuid(data.batchId, "Batch").toLowerCase(),
    quantity: positiveQuantity(data.quantity),
    revision,
    commandId: uuid(data.commandId, "Dispense command").toLowerCase(),
    mrn: requiredText(data.mrn, "Medical record number", 128),
    patientName: requiredText(data.patientName, "Patient name", 256),
  };
}
