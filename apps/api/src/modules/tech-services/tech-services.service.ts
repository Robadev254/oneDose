import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { canReportTechnicalIssue, canTriageTechnicalIssue } from "@onedose/shared";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import type { newTicket, ticketAction, ticketFilters } from "./tech-services.validation.js";

type TicketStatus = "open" | "in_progress" | "resolved" | "closed";
type TicketInput = ReturnType<typeof newTicket>;
type TicketAction = ReturnType<typeof ticketAction>;

type TicketState = {
  id: string;
  status: TicketStatus;
  reporterId: string;
  assigneeId: string | null;
  revision: number;
};

const ticketRows = `
  SELECT t.ticket_id AS id, 'TS-' || t.ticket_no AS reference, t.title, t.area, t.impact,
    t.status, t.reporter_id AS "reporterId", r.username AS reporter, t.assignee_id AS "assigneeId",
    a.username AS assignee, t.revision, t.created_at AS "createdAt", t.updated_at AS "updatedAt"
  FROM tech_ticket t
  JOIN app_user r ON r.facility_id=t.facility_id AND r.user_id=t.reporter_id
  LEFT JOIN app_user a ON a.facility_id=t.facility_id AND a.user_id=t.assignee_id
`;

function requireReporter(actor: SessionUser) {
  if (actor.mustChangePassword) throw new ForbiddenException("Change your temporary password to continue.");
  if (!canReportTechnicalIssue(actor.role)) throw new ForbiddenException("Use a staff account to access Tech Services.");
}

function nextState(ticket: TicketState, actor: SessionUser, triage: boolean, { action }: TicketAction) {
  const assigned = ticket.assigneeId === actor.id;
  const reporter = ticket.reporterId === actor.id;
  switch (action) {
    case "claim":
      if (!triage) throw new ForbiddenException("Tech Services access is required to claim tickets.");
      if (ticket.status === "open") return { status: "in_progress", assigneeId: actor.id };
      break;
    case "release":
      if (!triage) throw new ForbiddenException("Tech Services access is required to release tickets.");
      if (ticket.status === "in_progress") return { status: "open", assigneeId: null };
      break;
    case "resolve":
      if (!triage || !assigned) throw new ForbiddenException("The assigned Tech Services operator must resolve this ticket.");
      if (ticket.status === "in_progress") return { status: "resolved", assigneeId: ticket.assigneeId };
      break;
    case "close":
      if (!reporter && !triage) throw new ForbiddenException("Ticket close requires the reporter or Tech Services.");
      if (ticket.status === "resolved") return { status: "closed", assigneeId: ticket.assigneeId };
      break;
    case "reopen":
      if (!reporter && !triage) throw new ForbiddenException("Ticket reopen requires the reporter or Tech Services.");
      if (["resolved", "closed"].includes(ticket.status)) return { status: "open", assigneeId: null };
      break;
    case "comment":
      if (ticket.status !== "closed") return { status: ticket.status, assigneeId: ticket.assigneeId };
      break;
  }
  throw new ConflictException("This action is unavailable for the ticket's current state.");
}

@Injectable()
export class TechServices {
  constructor(private readonly db: Database) {}

  async attention(actor: SessionUser) {
    requireReporter(actor);
    const { rows: [summary] } = await this.db.query<{ total: number; unclaimed: number }>(`
      SELECT count(*)::int AS total,
        count(*) FILTER (WHERE status='open' AND assignee_id IS NULL)::int AS unclaimed
      FROM tech_ticket
      WHERE facility_id=$1 AND status IN ('open','in_progress') AND ($3 OR reporter_id=$2)
    `, [actor.facility.id, actor.id, canTriageTechnicalIssue(actor.role, actor.permissions)]);
    return summary!;
  }

  async tickets(actor: SessionUser, filters: ReturnType<typeof ticketFilters>, offset: number) {
    requireReporter(actor);
    const triage = canTriageTechnicalIssue(actor.role, actor.permissions);
    if (!triage && filters.scope !== "mine") throw new ForbiddenException("Tech Services access is required for this queue.");
    const { rows: [list] } = await this.db.query<{ tickets: unknown[]; total: number }>(`
      WITH matches AS (
        ${ticketRows}
        WHERE t.facility_id=$1
          AND CASE $3 WHEN 'mine' THEN t.reporter_id=$2 WHEN 'assigned' THEN t.assignee_id=$2 ELSE true END
          AND CASE $4
            WHEN 'all' THEN true
            WHEN 'active' THEN t.status IN ('open','in_progress')
            WHEN 'unclaimed' THEN t.status='open' AND t.assignee_id IS NULL
            ELSE t.status=$4
          END
          AND ($5='' OR strpos(lower(concat_ws(' ', 'TS-' || t.ticket_no, t.title, r.username, t.error_reference)),lower($5)) > 0)
      ), page AS (
        SELECT * FROM matches ORDER BY CASE impact WHEN 'blocked' THEN 0 WHEN 'degraded' THEN 1 ELSE 2 END,
          "updatedAt" DESC,id LIMIT 25 OFFSET $6
      )
      SELECT coalesce(jsonb_agg(to_jsonb(page) ORDER BY CASE impact WHEN 'blocked' THEN 0 WHEN 'degraded' THEN 1 ELSE 2 END,
        "updatedAt" DESC,id), '[]') AS tickets, (SELECT count(*)::int FROM matches) AS total FROM page
    `, [actor.facility.id, actor.id, filters.scope, filters.status, filters.query, offset]);
    return list!;
  }

  async detail(actor: SessionUser, ticketId: string, offset: number) {
    requireReporter(actor);
    const { rows: [detail] } = await this.db.query<{ ticket: unknown; events: unknown[]; total: number }>(`
      WITH ticket AS (
        SELECT found.*, t.description, t.error_reference AS "errorReference"
        FROM (${ticketRows} WHERE t.facility_id=$1 AND t.ticket_id=$2 AND ($4 OR t.reporter_id=$3)) found
        JOIN tech_ticket t ON t.facility_id=$1 AND t.ticket_id=found.id
      ), events AS (
        SELECT e.event_id AS id,e.action,e.message,e.revision,e.recorded_at AS "recordedAt",u.username AS actor
        FROM ticket t JOIN tech_ticket_event e ON e.ticket_id=t.id AND e.facility_id=$1
        JOIN app_user u ON u.facility_id=e.facility_id AND u.user_id=e.actor_id
      ), page AS (SELECT * FROM events ORDER BY revision DESC LIMIT 25 OFFSET $5)
      SELECT to_jsonb(ticket) AS ticket,
        (SELECT coalesce(jsonb_agg(to_jsonb(page) ORDER BY revision DESC), '[]') FROM page) AS events,
        (SELECT count(*)::int FROM events) AS total FROM ticket
    `, [actor.facility.id, ticketId, actor.id, canTriageTechnicalIssue(actor.role, actor.permissions), offset]);
    if (!detail) throw new NotFoundException("Support ticket not found.");
    return detail;
  }

  create(actor: SessionUser, input: TicketInput) {
    requireReporter(actor);
    return this.db.transaction(async (tx) => {
      const params = [actor.facility.id, actor.id, input.requestId, input.title, input.description, input.area, input.impact, input.errorReference];
      const { rows: [ticket] } = await tx.query<{ id: string; reference: string }>(`
        INSERT INTO tech_ticket (facility_id,reporter_id,request_id,title,description,area,impact,error_reference)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (facility_id,reporter_id,request_id) DO NOTHING
        RETURNING ticket_id AS id,'TS-' || ticket_no AS reference
      `, params);
      if (ticket) {
        await this.audit(tx, actor, ticket.id, "reported");
        return ticket;
      }
      const { rows: [existing] } = await tx.query<{ id: string; reference: string }>(`
        SELECT ticket_id AS id,'TS-' || ticket_no AS reference FROM tech_ticket
        WHERE facility_id=$1 AND reporter_id=$2 AND request_id=$3 AND title=$4 AND description=$5
          AND area=$6 AND impact=$7 AND error_reference IS NOT DISTINCT FROM $8
      `, params);
      if (!existing) throw new ConflictException("That submission ID is already linked to another report.");
      return existing;
    });
  }

  update(actor: SessionUser, ticketId: string, input: TicketAction) {
    requireReporter(actor);
    const triage = canTriageTechnicalIssue(actor.role, actor.permissions);
    return this.db.transaction(async (tx) => {
      const params = [actor.facility.id, ticketId, actor.id];
      const { rows: [ticket] } = await tx.query<TicketState>(`
        SELECT ticket_id AS id,status,reporter_id AS "reporterId",assignee_id AS "assigneeId",revision
        FROM tech_ticket WHERE facility_id=$1 AND ticket_id=$2 AND ($4 OR reporter_id=$3) FOR NO KEY UPDATE
      `, [...params, triage]);
      if (!ticket) throw new NotFoundException("Support ticket not found.");
      const { rows: [prior] } = await tx.query<{ action: string; message: string | null; revision: number }>(`
        SELECT action,message,revision FROM tech_ticket_event
        WHERE facility_id=$1 AND ticket_id=$2 AND actor_id=$3 AND command_id=$4
      `, [...params, input.commandId]);
      if (prior) {
        if (prior.action === input.action && prior.message === input.message && prior.revision === input.revision + 1) {
          return { id: ticketId };
        }
        throw new ConflictException("That submission ID is already linked to another update.");
      }
      if (ticket.revision !== input.revision) throw new ConflictException("The ticket changed. Refresh before updating it.");
      const next = nextState(ticket, actor, triage, input);
      await tx.query(`
        UPDATE tech_ticket SET status=$3,assignee_id=$4,revision=revision+1,updated_at=greatest(updated_at,clock_timestamp())
        WHERE facility_id=$1 AND ticket_id=$2
      `, [actor.facility.id, ticketId, next.status, next.assigneeId]);
      await tx.query(`
        INSERT INTO tech_ticket_event (facility_id,ticket_id,actor_id,command_id,revision,action,message)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
      `, [...params, input.commandId, ticket.revision + 1, input.action, input.message]);
      await this.audit(tx, actor, ticketId, input.action);
      return { id: ticketId };
    });
  }

  private async audit(tx: PoolClient, actor: SessionUser, id: string, action: string) {
    await tx.query(`
      INSERT INTO audit_log (facility_id,user_id,action,entity,entity_id)
      VALUES ($1,$2,$3,'tech_ticket',$4)
    `, [actor.facility.id, actor.id, `tech_services.${action}`, id]);
  }
}
