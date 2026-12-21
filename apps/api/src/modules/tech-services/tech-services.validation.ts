import { BadRequestException } from "@nestjs/common";
import { techAreas } from "@onedose/shared";
import type { TechArea } from "@onedose/shared";
import { bodyObject, textField, uuid } from "../identity/identity.validation.js";

function trimmed(value: unknown, label: string, limit: number, required = true): string {
  const text = textField(value, label, 0, limit).trim();
  if (required && !text) throw new BadRequestException(`${label} is required.`);
  return text;
}

function select<const T extends readonly string[]>(value: unknown, label: string, choices: T): T[number] {
  if (typeof value !== "string" || !choices.includes(value)) throw new BadRequestException(`${label} is invalid.`);
  return value;
}

export const techId = (value: unknown, label: string) => uuid(value, label).toLowerCase();

export function ticketFilters(query: Record<string, unknown>) {
  return {
    query: query.query === undefined ? "" : trimmed(query.query, "Search", 120, false),
    scope: select(query.scope ?? "mine", "Ticket scope", ["mine", "assigned", "queue"]),
    status: select(query.status ?? "active", "Ticket status", ["active", "unclaimed", "open", "in_progress", "resolved", "closed", "all"]),
  };
}

export function newTicket(value: unknown) {
  const body = bodyObject(value, ["title", "description", "area", "impact", "errorReference", "requestId"]);
  const area = body.area;
  if (typeof area !== "string" || !Object.hasOwn(techAreas, area)) throw new BadRequestException("Workspace is invalid.");
  return {
    title: trimmed(body.title, "Summary", 120),
    description: trimmed(body.description, "Description", 1500),
    area: area as TechArea,
    impact: select(body.impact, "Impact", ["routine", "degraded", "blocked"]),
    errorReference: body.errorReference == null ? null : techId(body.errorReference, "Error reference"),
    requestId: techId(body.requestId, "Request ID"),
  };
}

export function ticketAction(value: unknown) {
  const body = bodyObject(value, ["action", "message", "revision", "commandId"]);
  const action = select(body.action, "Ticket action", ["claim", "release", "comment", "resolve", "close", "reopen"]);
  const revision = body.revision;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1 || revision > 2147483646) {
    throw new BadRequestException("Ticket revision is invalid.");
  }
  const requiresMessage = action === "comment" || action === "resolve" || action === "reopen";
  const message = body.message == null && !requiresMessage ? null
    : trimmed(body.message, action === "resolve" ? "Resolution" : "Update", 1500, requiresMessage) || null;
  return { action, message, revision, commandId: techId(body.commandId, "Command ID") };
}
