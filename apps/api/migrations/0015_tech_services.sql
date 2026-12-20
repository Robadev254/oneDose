INSERT INTO role (code, name, permissions)
VALUES ('tech', 'Tech Services', '["tech_services"]')
ON CONFLICT (code) DO NOTHING;

CREATE SEQUENCE tech_ticket_number_seq;

CREATE TABLE tech_ticket (
    ticket_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    ticket_no bigint NOT NULL DEFAULT nextval('tech_ticket_number_seq'),
    reporter_id uuid NOT NULL,
    assignee_id uuid,
    title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
    description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 1500),
    area text NOT NULL CHECK (area IN (
        'general', 'account', 'registration', 'scheduling', 'ehr', 'lab', 'radiology',
        'pharmacy', 'billing', 'admin', 'tech_services', 'network', 'device'
    )),
    impact text NOT NULL CHECK (impact IN ('routine', 'degraded', 'blocked')),
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
    error_reference uuid,
    request_id uuid NOT NULL,
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    FOREIGN KEY (facility_id, reporter_id) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, assignee_id) REFERENCES app_user (facility_id, user_id),
    UNIQUE (facility_id, ticket_id),
    UNIQUE (facility_id, ticket_no),
    UNIQUE (facility_id, reporter_id, request_id),
    CHECK (status <> 'in_progress' OR assignee_id IS NOT NULL),
    CHECK (updated_at >= created_at)
);
ALTER SEQUENCE tech_ticket_number_seq OWNED BY tech_ticket.ticket_no;
CREATE INDEX tech_ticket_facility_queue ON tech_ticket (facility_id, status, updated_at DESC);
CREATE INDEX tech_ticket_reporter ON tech_ticket (facility_id, reporter_id, updated_at DESC);

CREATE TABLE tech_ticket_event (
    event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL,
    ticket_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    command_id uuid NOT NULL,
    revision integer NOT NULL CHECK (revision > 1),
    action text NOT NULL CHECK (action IN ('claim', 'release', 'comment', 'resolve', 'close', 'reopen')),
    message text CHECK (char_length(btrim(message)) BETWEEN 1 AND 1500),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (facility_id, ticket_id) REFERENCES tech_ticket (facility_id, ticket_id),
    FOREIGN KEY (facility_id, actor_id) REFERENCES app_user (facility_id, user_id),
    UNIQUE (facility_id, ticket_id, actor_id, command_id),
    UNIQUE (facility_id, ticket_id, revision),
    CHECK (action NOT IN ('comment','resolve','reopen') OR message IS NOT NULL)
);
