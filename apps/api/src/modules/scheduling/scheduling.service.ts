import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import type { Appointment, AppointmentChange, AppointmentSlot, QueueAction, QueueChange, QueueStatus, QueueTicket } from "./scheduling.types.js";
import { serviceDay } from "./scheduling.validation.js";

const pageSize = 25;
const outpatientDepartment = `d.type IN ('front_office', 'clinical', 'lab', 'radiology', 'pharmacy')`;
const pendingQueue = "('waiting', 'called', 'in_service', 'skipped')";
const patientFields = `p.patient_id AS "patientId", p.first_name AS "firstName", p.last_name AS "lastName", p.mrn`;
const appointmentRows = `
  SELECT a.appointment_id AS id, ${patientFields}, a.department_id AS "departmentId", d.name AS "departmentName",
    coalesce(a.clinician_user_id, s.user_id) AS "staffId", coalesce(s.display_name, u.username::text) AS "staffName",
    a.start_at AS "startAt", a.end_at AS "endAt", a.status, a.version
  FROM appointment a
  JOIN patient p USING (facility_id, patient_id)
  JOIN department d USING (facility_id, department_id)
  LEFT JOIN app_user u ON u.facility_id=a.facility_id AND u.user_id=a.clinician_user_id
  LEFT JOIN staff s ON s.facility_id=a.facility_id AND s.staff_id=a.staff_id
`;
const ticketRows = `
  SELECT q.ticket_id AS id, q.visit_id AS "visitId", ${patientFields},
    q.department_id AS "departmentId", d.name AS "departmentName", to_char(q.service_day, 'YYYY-MM-DD') AS "serviceDay",
    q.number, q.status, q.created_at AS "createdAt", q.updated_at AS "updatedAt", q.version
  FROM queue_ticket q
  JOIN visit v USING (facility_id, visit_id)
  JOIN patient p USING (facility_id, patient_id)
  JOIN department d USING (facility_id, department_id)
`;
const transitions = {
  call: { previous: ["waiting"], next: "called" },
  start: { previous: ["called"], next: "in_service" },
  complete: { previous: ["in_service"], next: "done" },
  skip: { previous: ["called"], next: "skipped" },
  recall: { previous: ["skipped"], next: "waiting" },
  cancel: { previous: ["waiting", "called", "skipped"], next: "cancelled" },
  route: { previous: ["waiting", "called", "in_service"], next: "routed" },
} satisfies Record<QueueAction, { previous: QueueStatus[]; next: QueueStatus }>;

type PreparedSlot = { startAt: Date; endAt: Date; profileId: string | null };
type OpenTicket = { id: string; visitId: string; visitType: string; appointmentId: string | null };

function canonicalTimezone(timezone: string) {
  return new Intl.DateTimeFormat("en", { timeZone: timezone }).resolvedOptions().timeZone;
}

function requireFrontOffice(actor: SessionUser) {
  if (actor.role !== "admin" && actor.role !== "registrar") {
    throw new ForbiddenException("Receptionist or administrator access is required.");
  }
}

function requireServiceOperator(actor: SessionUser) {
  if (actor.role === "registrar") throw new ForbiddenException("A nurse, doctor or administrator must perform this action.");
}

function checkVersion(current: number, requested: number) {
  if (current !== requested) throw new ConflictException("This record changed. Refresh the list and try again.");
}

function bookingConflict(error: unknown): never {
  if (error && typeof error === "object" && "code" in error && error.code === "23P01") {
    throw new ConflictException("This clinician is already booked at that time.");
  }
  throw error;
}

@Injectable()
export class SchedulingService {
  constructor(private readonly db: Database) {}

  async options(actor: SessionUser) {
    const [departments, clinicians] = await Promise.all([
      this.db.query(`SELECT d.department_id AS id, d.name, d.type FROM department d
        WHERE d.facility_id=$1 AND ${outpatientDepartment} ORDER BY d.name, d.department_id`, [actor.facility.id]),
      this.db.query(`SELECT u.user_id AS id, coalesce(s.display_name, u.username::text) AS name,
          s.department_id AS "departmentId"
        FROM app_user u JOIN role r USING (role_id)
        LEFT JOIN staff s ON s.facility_id=u.facility_id AND s.user_id=u.user_id
        WHERE u.facility_id=$1 AND u.status='active' AND NOT u.password_reset_required AND r.code='doctor'
        ORDER BY name, u.user_id`, [actor.facility.id]),
    ]);
    return { departments: departments.rows, clinicians: clinicians.rows };
  }

  appointments(actor: SessionUser, date: string, departmentId: string | null, offset: number) {
    return this.db.transaction(async (tx) => {
      const where = `WHERE a.facility_id=$1 AND a.start_at >= ($2::date::timestamp AT TIME ZONE $3)
        AND a.start_at < (($2::date+1)::timestamp AT TIME ZONE $3) AND ($4::uuid IS NULL OR a.department_id=$4)`;
      const params = [actor.facility.id, date, canonicalTimezone(actor.facility.timezone), departmentId];
      const { rows: appointments } = await tx.query<Appointment>(`${appointmentRows} ${where}
        ORDER BY a.start_at, a.appointment_id LIMIT ${pageSize} OFFSET $5`, [...params, offset]);
      const { rows: [count] } = await tx.query<{ total: string }>(`SELECT count(*) AS total FROM appointment a ${where}`, params);
      await this.audit(tx, actor, "scheduling.appointments_viewed", "appointment", null, null, { date });
      return { date, appointments, total: Number(count?.total ?? 0) };
    });
  }

  queue(actor: SessionUser, date: string, departmentId: string | null, offset: number) {
    return this.db.transaction(async (tx) => {
      const where = "WHERE q.facility_id=$1 AND q.service_day=$2::date AND ($3::uuid IS NULL OR q.department_id=$3)";
      const params = [actor.facility.id, date, departmentId];
      const { rows: tickets } = await tx.query<QueueTicket>(`${ticketRows} ${where}
        ORDER BY (q.status IN ${pendingQueue}) DESC, q.created_at, q.ticket_id LIMIT ${pageSize} OFFSET $4`, [...params, offset]);
      const { rows: [count] } = await tx.query<{ total: string }>(`SELECT count(*) AS total FROM queue_ticket q ${where}`, params);
      await this.audit(tx, actor, "scheduling.queue_viewed", "queue_ticket", null, null, { date });
      return { date, tickets, total: Number(count?.total ?? 0) };
    });
  }

  book(actor: SessionUser, patientId: string, slot: AppointmentSlot) {
    requireFrontOffice(actor);
    return this.db.transaction(async (tx) => {
      const facility = actor.facility.id;
      await this.lockPatient(tx, facility, patientId);
      const times = await this.prepareSlot(tx, actor, patientId, slot, null);
      const { rows: [row] } = await tx.query<{ id: string }>(`
        INSERT INTO appointment (facility_id, patient_id, department_id, staff_id, clinician_user_id, start_at, end_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING appointment_id AS id
      `, [facility, patientId, slot.departmentId, times.profileId, slot.staffId, times.startAt, times.endAt]);
      const appointment = await this.appointment(tx, facility, row!.id);
      await this.audit(tx, actor, "scheduling.appointment_booked", "appointment", appointment.id, patientId);
      return appointment;
    }).catch(bookingConflict);
  }

  changeAppointment(actor: SessionUser, id: string, change: AppointmentChange) {
    if (change.action === "complete") requireServiceOperator(actor);
    else requireFrontOffice(actor);
    return this.db.transaction(async (tx) => {
      const facility = actor.facility.id;
      const current = await this.appointment(tx, facility, id, true);
      checkVersion(current.version, change.version);
      const details: Record<string, string> = change.reason ? { reason: change.reason } : {};
      if (change.action === "reschedule") {
        if (current.status !== "booked") throw new ConflictException("Only a booked appointment can be rescheduled.");
        await this.lockPatient(tx, facility, current.patientId);
        const times = await this.prepareSlot(tx, actor, current.patientId, change, id);
        await tx.query(`UPDATE appointment SET department_id=$3, staff_id=$4, clinician_user_id=$5,
            start_at=$6, end_at=$7, updated_at=clock_timestamp(), version=version+1
          WHERE facility_id=$1 AND appointment_id=$2`,
        [facility, id, change.departmentId, times.profileId, change.staffId, times.startAt, times.endAt]);
        details.previousStartAt = current.startAt.toISOString();
        details.previousEndAt = current.endAt.toISOString();
        details.previousDepartmentId = current.departmentId;
        if (current.staffId) details.previousClinicianId = current.staffId;
      } else {
        const status = await this.appointmentStatus(tx, facility, current, change.action);
        await tx.query(`UPDATE appointment SET status=$3, updated_at=clock_timestamp(), version=version+1
          WHERE facility_id=$1 AND appointment_id=$2`, [facility, id, status]);
      }
      await this.audit(tx, actor, `scheduling.appointment_${change.action}`, "appointment", id, current.patientId, details);
      return this.appointment(tx, facility, id);
    }).catch(bookingConflict);
  }

  checkIn(actor: SessionUser, id: string, version: number) {
    requireFrontOffice(actor);
    return this.db.transaction(async (tx) => {
      const facility = actor.facility.id;
      const appointment = await this.appointment(tx, facility, id, true);
      if (appointment.status === "arrived" || appointment.status === "completed") {
        const { rows: [ticket] } = await tx.query<QueueTicket>(`${ticketRows}
          WHERE q.facility_id=$1 AND v.appointment_id=$2 AND q.department_id=$3 AND v.status<>'cancelled'
          ORDER BY q.created_at, q.ticket_id LIMIT 1`, [facility, id, appointment.departmentId]);
        if (ticket) return { appointment, ticket };
      }
      if (appointment.status !== "booked" && appointment.status !== "arrived") {
        throw new ConflictException("This appointment cannot be checked in.");
      }
      checkVersion(appointment.version, version);
      const today = serviceDay(undefined, actor.facility.timezone);
      const { rows: [day] } = await tx.query<{ today: boolean }>(
        `SELECT ($1::timestamptz AT TIME ZONE $2)::date = $3::date AS today`,
        [appointment.startAt, canonicalTimezone(actor.facility.timezone), today],
      );
      if (!day?.today) throw new ConflictException("Check in on the appointment date at this facility.");
      await this.lockPatient(tx, facility, appointment.patientId);
      const { rows: [existingVisit] } = await tx.query<{ id: string; status: string }>(`
        SELECT visit_id AS id, status FROM visit WHERE facility_id=$1 AND appointment_id=$2 AND status<>'cancelled' FOR NO KEY UPDATE
      `, [facility, id]);
      if (existingVisit && existingVisit.status !== "open") throw new ConflictException("This appointment's encounter is no longer open.");
      const active = await this.activeIntake(tx, facility, appointment.patientId, appointment.departmentId, today);
      if (active && (existingVisit ? active.visitId !== existingVisit.id : active.visitType !== "opd" || active.appointmentId !== null)) {
        throw new ConflictException("This patient already has a pending ticket for this department.");
      }
      if (active && !existingVisit) {
        await tx.query("UPDATE visit SET appointment_id=$3 WHERE facility_id=$1 AND visit_id=$2", [facility, active.visitId, id]);
      }
      const visitId = existingVisit?.id ?? active?.visitId ?? await this.openVisit(tx, facility, appointment.patientId, id);
      const ticketId = active?.id ?? await this.issueTicket(tx, facility, visitId, appointment.departmentId, today);
      await tx.query(`UPDATE appointment SET status='arrived', updated_at=clock_timestamp(), version=version+1
        WHERE facility_id=$1 AND appointment_id=$2`, [facility, id]);
      await this.audit(tx, actor, "scheduling.appointment_checked_in", "appointment", id, appointment.patientId, { visitId, ticketId });
      return { appointment: await this.appointment(tx, facility, id), ticket: await this.ticket(tx, facility, ticketId) };
    });
  }

  walkIn(actor: SessionUser, patientId: string, departmentId: string) {
    requireFrontOffice(actor);
    return this.db.transaction(async (tx) => {
      const facility = actor.facility.id;
      const today = serviceDay(undefined, actor.facility.timezone);
      await this.lockPatient(tx, facility, patientId);
      await this.outpatientDepartment(tx, facility, departmentId);
      const active = await this.activeIntake(tx, facility, patientId, departmentId, today);
      if (active) return this.ticket(tx, facility, active.id);
      const visitId = await this.openVisit(tx, facility, patientId, null);
      const ticketId = await this.issueTicket(tx, facility, visitId, departmentId, today);
      await this.audit(tx, actor, "scheduling.walk_in_checked_in", "queue_ticket", ticketId, patientId, { visitId });
      return this.ticket(tx, facility, ticketId);
    });
  }

  callNext(actor: SessionUser, departmentId: string) {
    return this.db.transaction(async (tx) => {
      const facility = actor.facility.id;
      const today = serviceDay(undefined, actor.facility.timezone);
      await this.outpatientDepartment(tx, facility, departmentId);
      const { rows: [next] } = await tx.query<{ id: string; patientId: string }>(`
        SELECT q.ticket_id AS id, v.patient_id AS "patientId" FROM queue_ticket q JOIN visit v USING (facility_id, visit_id)
        WHERE q.facility_id=$1 AND q.department_id=$2 AND q.service_day=$3::date AND q.status='waiting' AND v.status='open'
        ORDER BY q.created_at, q.ticket_id LIMIT 1 FOR UPDATE OF q SKIP LOCKED
      `, [facility, departmentId, today]);
      if (!next) throw new ConflictException("No waiting tickets are available for this department.");
      await this.writeTicketStatus(tx, facility, next.id, "called");
      await this.audit(tx, actor, "scheduling.queue_call", "queue_ticket", next.id, next.patientId);
      return this.ticket(tx, facility, next.id);
    });
  }

  changeTicket(actor: SessionUser, id: string, change: QueueChange) {
    if (change.action === "start" || change.action === "complete") requireServiceOperator(actor);
    if (change.action === "cancel") requireFrontOffice(actor);
    return this.db.transaction(async (tx) => {
      const facility = actor.facility.id;
      if (change.departmentId) {
        const { rows: [patient] } = await tx.query<{ id: string }>(`SELECT v.patient_id AS id
          FROM visit v JOIN queue_ticket q USING (facility_id, visit_id) WHERE q.facility_id=$1 AND q.ticket_id=$2`, [facility, id]);
        if (!patient) throw new NotFoundException("Queue ticket not found.");
        await this.lockPatient(tx, facility, patient.id);
      }
      const { rows: [visit] } = await tx.query<{ status: string }>(`
        SELECT v.status FROM visit v JOIN queue_ticket q USING (facility_id, visit_id)
        WHERE q.facility_id=$1 AND q.ticket_id=$2 FOR NO KEY UPDATE OF v
      `, [facility, id]);
      if (!visit) throw new NotFoundException("Queue ticket not found.");
      if (visit.status !== "open") throw new ConflictException("This encounter is no longer open.");
      const current = await this.ticket(tx, facility, id, true);
      checkVersion(current.version, change.version);
      const step = transitions[change.action];
      const previous: readonly QueueStatus[] = step.previous;
      if (!previous.includes(current.status)) throw new ConflictException("This action is unavailable for the current ticket status.");
      const details: Record<string, string> = change.reason ? { reason: change.reason } : {};
      if (change.departmentId) {
        if (current.status === "in_service") requireServiceOperator(actor);
        if (change.departmentId === current.departmentId) throw new BadRequestException("Choose a different department to route to.");
        await this.outpatientDepartment(tx, facility, change.departmentId);
        const today = serviceDay(undefined, actor.facility.timezone);
        const destination = await this.activeIntake(tx, facility, current.patientId, change.departmentId, today);
        if (destination && destination.visitId !== current.visitId) {
          throw new ConflictException("This patient already has a pending ticket for this department in another encounter.");
        }
        const oldTicket = await tx.query(`SELECT 1 FROM queue_ticket WHERE facility_id=$1 AND visit_id=$2
          AND department_id=$3 AND service_day<>$4 AND status IN ${pendingQueue}`,
        [facility, current.visitId, change.departmentId, today]);
        if (oldTicket.rowCount) throw new ConflictException("Resolve the pending ticket from the previous queue day before routing.");
        details.destinationTicketId = destination?.id ?? await this.issueTicket(tx, facility, current.visitId, change.departmentId, today);
      }
      await this.writeTicketStatus(tx, facility, id, step.next);
      await this.audit(tx, actor, `scheduling.queue_${change.action}`, "queue_ticket", id, current.patientId, details);
      return this.ticket(tx, facility, id);
    });
  }

  private async appointment(tx: PoolClient, facility: string, id: string, lock = false) {
    const { rows: [row] } = await tx.query<Appointment>(`${appointmentRows}
      WHERE a.facility_id=$1 AND a.appointment_id=$2 ${lock ? "FOR NO KEY UPDATE OF a" : ""}`, [facility, id]);
    if (!row) throw new NotFoundException("Appointment not found.");
    return row;
  }

  private async ticket(tx: PoolClient, facility: string, id: string, lock = false) {
    const { rows: [row] } = await tx.query<QueueTicket>(`${ticketRows}
      WHERE q.facility_id=$1 AND q.ticket_id=$2 ${lock ? "FOR UPDATE OF q" : ""}`, [facility, id]);
    if (!row) throw new NotFoundException("Queue ticket not found.");
    return row;
  }

  private async appointmentStatus(tx: PoolClient, facility: string, appointment: Appointment, action: "cancel" | "no_show" | "complete") {
    if (action === "no_show" && appointment.status === "booked") {
      if (appointment.startAt.getTime() > Date.now()) throw new ConflictException("Wait until the appointment starts before marking it a no-show.");
      return "no_show";
    }
    if (action === "cancel" && appointment.status === "booked") return "cancelled";
    if (appointment.status === "arrived" && action !== "no_show") {
      const { rows: [visit] } = await tx.query<{ id: string }>(`SELECT visit_id AS id FROM visit
        WHERE facility_id=$1 AND appointment_id=$2 AND status<>'cancelled' FOR NO KEY UPDATE`, [facility, appointment.id]);
      const { rows: [queue] } = await tx.query<{ pending: boolean; done: boolean }>(`SELECT
        coalesce(bool_or(status IN ${pendingQueue}), false) AS pending, coalesce(bool_or(status='done'), false) AS done
        FROM queue_ticket WHERE facility_id=$1 AND visit_id=$2`, [facility, visit?.id ?? null]);
      if (queue?.pending) throw new ConflictException("Resolve the encounter's pending queue tickets first.");
      if (action === "complete" && queue?.done) return "completed";
      if (action === "cancel" && !queue?.done) return "cancelled";
    }
    throw new ConflictException("This action is unavailable for the current appointment or queue status.");
  }

  private async lockPatient(tx: PoolClient, facility: string, patientId: string) {
    // This lock serializes patient intake and protects against a concurrent registration merge.
    const result = await tx.query(`SELECT 1 FROM patient
      WHERE facility_id=$1 AND patient_id=$2 AND status='active' AND deleted_at IS NULL FOR NO KEY UPDATE`, [facility, patientId]);
    if (!result.rowCount) throw new NotFoundException("An active patient record was not found at this facility.");
  }

  private async outpatientDepartment(tx: PoolClient, facility: string, departmentId: string) {
    const result = await tx.query(`SELECT 1 FROM department d
      WHERE d.facility_id=$1 AND d.department_id=$2 AND ${outpatientDepartment} FOR KEY SHARE`, [facility, departmentId]);
    if (!result.rowCount) throw new NotFoundException("Outpatient department not found.");
  }

  private async prepareSlot(tx: PoolClient, actor: SessionUser, patientId: string, slot: AppointmentSlot, excludeId: string | null): Promise<PreparedSlot> {
    const facility = actor.facility.id;
    await this.outpatientDepartment(tx, facility, slot.departmentId);
    const { rows: [times] } = await tx.query<{ startAt: Date; endAt: Date; valid: boolean; pastDate: boolean }>(`
      WITH inputs AS (
        SELECT $1::text AS start_input, $2::text AS end_input, $3::text AS timezone, 'Z$' AS utc_pattern
      ),
      slots AS (SELECT *,
        CASE WHEN start_input ~ utc_pattern THEN start_input::timestamptz ELSE start_input::timestamp AT TIME ZONE timezone END AS start_at,
        CASE WHEN end_input ~ utc_pattern THEN end_input::timestamptz ELSE end_input::timestamp AT TIME ZONE timezone END AS end_at
        FROM inputs)
      SELECT start_at AS "startAt", end_at AS "endAt",
        (start_input ~ utc_pattern OR start_at AT TIME ZONE timezone=start_input::timestamp)
        AND (end_input ~ utc_pattern OR end_at AT TIME ZONE timezone=end_input::timestamp) AS valid,
        (start_at AT TIME ZONE timezone)::date < (now() AT TIME ZONE timezone)::date AS "pastDate"
      FROM slots
    `, [slot.startAt, slot.endAt, canonicalTimezone(actor.facility.timezone)]);
    if (!times?.valid) throw new BadRequestException("This time does not exist in the facility timezone.");
    if (times.pastDate) throw new BadRequestException("Choose today or a future date at this facility.");
    const duration = times.endAt.getTime() - times.startAt.getTime();
    if (duration <= 0 || duration > 86400000) throw new BadRequestException("End time must be after the start time and within 24 hours.");

    const conflict = await tx.query(`SELECT 1 FROM appointment
      WHERE facility_id=$1 AND patient_id=$2 AND ($3::uuid IS NULL OR appointment_id<>$3)
        AND status IN ('booked','arrived') AND start_at < $5 AND end_at > $4 LIMIT 1`,
    [facility, patientId, excludeId, times.startAt, times.endAt]);
    if (conflict.rowCount) throw new ConflictException("This patient already has an appointment at that time.");

    let profileId: string | null = null;
    if (slot.staffId) {
      const { rows: [clinician] } = await tx.query<{ profileId: string | null }>(`SELECT s.staff_id AS "profileId"
        FROM app_user u JOIN role r USING (role_id)
        LEFT JOIN staff s ON s.facility_id=u.facility_id AND s.user_id=u.user_id
        WHERE u.facility_id=$1 AND u.user_id=$2 AND u.status='active' AND NOT u.password_reset_required AND r.code='doctor'
          AND (s.department_id IS NULL OR s.department_id=$3) FOR SHARE OF u`, [facility, slot.staffId, slot.departmentId]);
      if (!clinician) throw new NotFoundException("An active clinician was not found for this department.");
      profileId = clinician.profileId;
    }
    return { startAt: times.startAt, endAt: times.endAt, profileId };
  }

  private async activeIntake(tx: PoolClient, facility: string, patientId: string, departmentId: string, date: string) {
    const { rows: [row] } = await tx.query<OpenTicket>(`SELECT q.ticket_id AS id, v.visit_id AS "visitId",
        v.type AS "visitType", v.appointment_id AS "appointmentId"
      FROM visit v JOIN queue_ticket q USING (facility_id, visit_id)
      WHERE v.facility_id=$1 AND v.patient_id=$2 AND q.department_id=$3 AND q.service_day=$4::date
        AND v.status='open' AND q.status IN ${pendingQueue}
      ORDER BY q.created_at, q.ticket_id LIMIT 1 FOR NO KEY UPDATE OF v, q`, [facility, patientId, departmentId, date]);
    return row;
  }

  private async openVisit(tx: PoolClient, facility: string, patientId: string, appointmentId: string | null) {
    const { rows: [row] } = await tx.query<{ id: string }>(`
      INSERT INTO visit (facility_id, patient_id, appointment_id, payer_id, visit_no, type)
      SELECT facility_id, patient_id, $3, payer_id, 'VIS-' || nextval('scheduling_visit_seq'), 'opd'
      FROM patient WHERE facility_id=$1 AND patient_id=$2 RETURNING visit_id AS id
    `, [facility, patientId, appointmentId]);
    return row!.id;
  }

  private async issueTicket(tx: PoolClient, facility: string, visitId: string, departmentId: string, date: string) {
    const { rows: [row] } = await tx.query<{ id: string }>(`
      WITH counter AS (
        INSERT INTO scheduling_queue_counter (facility_id, department_id, service_day, last_number) VALUES ($1,$3,$4,1)
        ON CONFLICT (facility_id, department_id, service_day) DO UPDATE SET last_number=scheduling_queue_counter.last_number + 1
        RETURNING last_number::text AS number
      )
      INSERT INTO queue_ticket (facility_id, visit_id, department_id, service_day, number, created_at, updated_at)
      SELECT $1,$2,$3,$4,lpad(number, greatest(3, length(number)), '0'), clock_timestamp(), clock_timestamp() FROM counter
      RETURNING ticket_id AS id
    `, [facility, visitId, departmentId, date]);
    return row!.id;
  }

  private async writeTicketStatus(tx: PoolClient, facility: string, id: string, status: QueueStatus) {
    await tx.query(`UPDATE queue_ticket SET status=$3, updated_at=clock_timestamp(), version=version+1
      WHERE facility_id=$1 AND ticket_id=$2`, [facility, id, status]);
  }

  private async audit(tx: PoolClient, actor: SessionUser, action: string, entity: "appointment" | "queue_ticket",
    entityId: string | null, patientId: string | null, details: Record<string, string> = {}) {
    await tx.query(`INSERT INTO audit_log (facility_id, user_id, patient_id, action, entity, entity_id, details)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`, [actor.facility.id, actor.id, patientId, action, entity, entityId, details]);
  }
}
