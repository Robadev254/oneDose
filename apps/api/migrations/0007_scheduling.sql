ALTER TABLE appointment
    ALTER COLUMN staff_id DROP NOT NULL,
    ADD COLUMN clinician_user_id uuid,
    ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    ADD CONSTRAINT appointment_clinician_facility_fk
        FOREIGN KEY (facility_id, clinician_user_id) REFERENCES app_user (facility_id, user_id);

UPDATE appointment a SET clinician_user_id = s.user_id
FROM staff s WHERE s.facility_id = a.facility_id AND s.staff_id = a.staff_id;

ALTER TABLE appointment ADD CONSTRAINT appointment_clinician_overlap
    EXCLUDE USING gist (
        clinician_user_id WITH =,
        tstzrange(start_at, end_at, '[)') WITH &&
    ) WHERE (status IN ('booked', 'arrived') AND clinician_user_id IS NOT NULL);

CREATE INDEX appointment_facility_day ON appointment (facility_id, start_at, appointment_id);
CREATE INDEX appointment_patient_booking ON appointment (facility_id, patient_id, start_at, end_at)
    WHERE status IN ('booked', 'arrived');

ALTER TABLE queue_ticket
    DROP CONSTRAINT queue_ticket_status_check,
    ADD CONSTRAINT queue_ticket_status_check
        CHECK (status IN ('waiting', 'called', 'in_service', 'done', 'cancelled', 'skipped', 'routed')),
    ADD COLUMN updated_at timestamptz,
    ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0);

UPDATE queue_ticket SET updated_at = created_at;
ALTER TABLE queue_ticket ALTER COLUMN updated_at SET NOT NULL, ALTER COLUMN updated_at SET DEFAULT now();

DROP INDEX queue_ticket_one_active;
CREATE UNIQUE INDEX queue_ticket_one_active ON queue_ticket (facility_id, visit_id, department_id)
    WHERE status IN ('waiting', 'called', 'in_service', 'skipped');
CREATE INDEX queue_ticket_facility_day ON queue_ticket (facility_id, service_day, created_at, ticket_id);
CREATE INDEX queue_ticket_waiting ON queue_ticket (facility_id, department_id, service_day, created_at, ticket_id)
    WHERE status = 'waiting';

CREATE TABLE scheduling_queue_counter (
    facility_id uuid NOT NULL,
    department_id uuid NOT NULL,
    service_day date NOT NULL,
    last_number bigint NOT NULL CHECK (last_number > 0),
    PRIMARY KEY (facility_id, department_id, service_day),
    FOREIGN KEY (facility_id, department_id) REFERENCES department (facility_id, department_id)
);

INSERT INTO scheduling_queue_counter (facility_id, department_id, service_day, last_number)
SELECT facility_id, department_id, service_day, MAX(number::bigint)
FROM queue_ticket WHERE number ~ '^[0-9]{1,15}$'
GROUP BY facility_id, department_id, service_day HAVING MAX(number::bigint) > 0;

CREATE SEQUENCE scheduling_visit_seq AS bigint;

SELECT setval('scheduling_visit_seq', COALESCE(MAX(substring(visit_no FROM '^VIS-([0-9]{1,15})$')::bigint), 0) + 1, false)
FROM visit;
