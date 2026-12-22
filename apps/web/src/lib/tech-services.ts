import { techAreas } from "@onedose/shared";
import type { TechArea } from "@onedose/shared";

export const techKey = ["tech-services"] as const;
export const techRoute = "/modules/tech-services";
export const techReportRoute = `${techRoute}/new`;
export const techServicesRoute = `${techRoute}/services`;
export const techTicketsRoute = `${techRoute}/tickets`;
export const ticketApi = "tech-services/tickets";
export const technicalFailureEvent = "onedose-technical-failure";

export const ticketStatuses = { open: "Open", in_progress: "In progress", resolved: "Resolved", closed: "Closed" } as const;
export const ticketImpacts = { routine: "Routine", degraded: "Work slowed", blocked: "Work blocked" } as const;
export const ticketActions = {
  claim: "Claim ticket", release: "Return to queue", comment: "Add update",
  resolve: "Resolve ticket", close: "Close ticket", reopen: "Reopen ticket",
} as const;
export type TicketAction = keyof typeof ticketActions;

export interface TechFailure {
  area: TechArea;
  reference: string | null;
}

export interface TechTicket {
  id: string;
  reference: string;
  title: string;
  area: TechArea;
  impact: keyof typeof ticketImpacts;
  status: keyof typeof ticketStatuses;
  reporterId: string;
  reporter: string;
  assigneeId: string | null;
  assignee: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface TechTicketDetails {
  ticket: TechTicket & { description: string; errorReference: string | null };
  events: { id: string; action: TicketAction; actor: string; message: string | null; recordedAt: string }[];
  total: number;
}

const referencePattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function techArea(value: string): TechArea {
  const aliases: Record<string, TechArea> = { auth: "account", patients: "registration", identity: "admin", "tech-services": "tech_services" };
  if (Object.hasOwn(aliases, value)) return aliases[value]!;
  return Object.hasOwn(techAreas, value) ? value as TechArea : "general";
}

export function techReference(value: string | null) {
  return value && referencePattern.test(value) ? value.toLowerCase() : null;
}

export function recordTechnicalFailure(route: string, reference: string | null) {
  const root = route.split(/[/?]/, 1)[0] ?? "";
  const area = techArea(root);
  if (root !== "health" && root !== "ready" && area !== "tech_services" && area !== "account") {
    window.dispatchEvent(new CustomEvent<TechFailure>(technicalFailureEvent, { detail: { area, reference } }));
  }
}
