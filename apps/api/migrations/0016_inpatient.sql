ALTER TABLE bed ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);

CREATE TABLE inpatient_request (
    request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    visit_id uuid NOT NULL,
    requested_ward_id uuid NOT NULL,
    requested_by_user uuid NOT NULL,
    requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 1000),
    status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','reserved','admitted','cancelled')),
    bed_id uuid,
    reserved_by_user uuid,
    reserved_at timestamptz,
    cancelled_by_user uuid,
    cancelled_at timestamptz,
    cancellation_reason text,
    FOREIGN KEY (facility_id, visit_id) REFERENCES visit (facility_id, visit_id),
    FOREIGN KEY (facility_id, requested_ward_id) REFERENCES ward (facility_id, ward_id),
    FOREIGN KEY (facility_id, bed_id) REFERENCES bed (facility_id, bed_id),
    FOREIGN KEY (facility_id, requested_by_user) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, reserved_by_user) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, cancelled_by_user) REFERENCES app_user (facility_id, user_id),
    UNIQUE (facility_id, request_id),
    CHECK ((status IN ('reserved','admitted') AND num_nonnulls(bed_id,reserved_by_user,reserved_at)=3)
        OR (status IN ('requested','cancelled') AND num_nonnulls(bed_id,reserved_by_user,reserved_at)=0)),
    CHECK ((status='cancelled' AND num_nonnulls(cancelled_by_user,cancelled_at,cancellation_reason)=3)
        OR (status<>'cancelled' AND num_nonnulls(cancelled_by_user,cancelled_at,cancellation_reason)=0))
);
CREATE UNIQUE INDEX inpatient_request_open_visit ON inpatient_request (facility_id, visit_id)
    WHERE status IN ('requested','reserved');
CREATE UNIQUE INDEX inpatient_request_reserved_bed ON inpatient_request (facility_id, bed_id) WHERE status='reserved';
CREATE INDEX inpatient_request_queue ON inpatient_request (facility_id, status, requested_at DESC);

ALTER TABLE admission
    ADD COLUMN request_id uuid,
    ADD COLUMN admitted_by_user uuid,
    ADD COLUMN responsible_user_id uuid,
    ADD COLUMN departed_by_user uuid,
    ADD COLUMN departure_note text CHECK (char_length(btrim(departure_note)) BETWEEN 1 AND 1000),
    ADD FOREIGN KEY (facility_id, request_id) REFERENCES inpatient_request (facility_id, request_id),
    ADD FOREIGN KEY (facility_id, admitted_by_user) REFERENCES app_user (facility_id, user_id),
    ADD FOREIGN KEY (facility_id, responsible_user_id) REFERENCES app_user (facility_id, user_id),
    ADD FOREIGN KEY (facility_id, departed_by_user) REFERENCES app_user (facility_id, user_id),
    ADD UNIQUE (facility_id, request_id),
    ADD CHECK (request_id IS NULL OR admitted_by_user IS NOT NULL),
    ADD CHECK (departed_by_user IS NULL OR (discharged_at IS NOT NULL AND departure_note IS NOT NULL));

-- The active admission is the occupancy record for pre-existing beds as well.
UPDATE bed b SET status='occupied'
WHERE EXISTS (SELECT 1 FROM admission a WHERE a.facility_id=b.facility_id AND a.bed_id=b.bed_id AND a.discharged_at IS NULL);

CREATE INDEX admission_visit_history ON admission (facility_id, visit_id, admitted_at DESC);

CREATE TABLE inpatient_transfer (
    transfer_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL,
    admission_id uuid NOT NULL,
    from_bed_id uuid NOT NULL,
    to_bed_id uuid NOT NULL CHECK (to_bed_id<>from_bed_id),
    sender_id uuid NOT NULL,
    receiver_id uuid NOT NULL CHECK (receiver_id<>sender_id),
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 1000),
    offered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined','cancelled')),
    decided_at timestamptz,
    decided_by_user uuid,
    decision_note text,
    FOREIGN KEY (facility_id, admission_id) REFERENCES admission (facility_id, admission_id),
    FOREIGN KEY (facility_id, from_bed_id) REFERENCES bed (facility_id, bed_id),
    FOREIGN KEY (facility_id, to_bed_id) REFERENCES bed (facility_id, bed_id),
    FOREIGN KEY (facility_id, sender_id) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, receiver_id) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, decided_by_user) REFERENCES app_user (facility_id, user_id),
    UNIQUE (facility_id, transfer_id),
    CHECK ((status='pending' AND num_nonnulls(decided_at,decided_by_user,decision_note)=0)
        OR (status='accepted' AND decided_at IS NOT NULL AND decided_by_user=receiver_id AND decision_note IS NULL)
        OR (status IN ('declined','cancelled') AND num_nonnulls(decided_at,decided_by_user,decision_note)=3))
);
CREATE UNIQUE INDEX inpatient_transfer_pending_admission ON inpatient_transfer (facility_id, admission_id) WHERE status='pending';
CREATE UNIQUE INDEX inpatient_transfer_reserved_bed ON inpatient_transfer (facility_id, to_bed_id) WHERE status='pending';
CREATE INDEX inpatient_transfer_history ON inpatient_transfer (facility_id, admission_id, offered_at DESC);

ALTER TABLE bed_transfer
    ADD COLUMN inpatient_transfer_id uuid,
    ADD FOREIGN KEY (facility_id, inpatient_transfer_id) REFERENCES inpatient_transfer (facility_id, transfer_id),
    ADD UNIQUE (facility_id, inpatient_transfer_id);
CREATE INDEX bed_transfer_admission_history ON bed_transfer (facility_id, admission_id, transferred_at DESC);

CREATE TABLE inpatient_handoff (
    handoff_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL,
    admission_id uuid NOT NULL,
    sender_id uuid NOT NULL,
    receiver_id uuid NOT NULL CHECK (receiver_id<>sender_id),
    situation text NOT NULL CHECK (char_length(btrim(situation)) BETWEEN 1 AND 1500),
    next_actions text NOT NULL CHECK (char_length(btrim(next_actions)) BETWEEN 1 AND 1500),
    offered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined','cancelled')),
    decided_at timestamptz,
    decided_by_user uuid,
    decision_note text,
    FOREIGN KEY (facility_id, admission_id) REFERENCES admission (facility_id, admission_id),
    FOREIGN KEY (facility_id, sender_id) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, receiver_id) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, decided_by_user) REFERENCES app_user (facility_id, user_id),
    UNIQUE (facility_id, handoff_id),
    CHECK ((status='pending' AND num_nonnulls(decided_at,decided_by_user,decision_note)=0)
        OR (status='accepted' AND decided_at IS NOT NULL AND decided_by_user=receiver_id AND decision_note IS NULL)
        OR (status IN ('declined','cancelled') AND num_nonnulls(decided_at,decided_by_user,decision_note)=3))
);
CREATE UNIQUE INDEX inpatient_handoff_pending ON inpatient_handoff (facility_id, admission_id) WHERE status='pending';
CREATE INDEX inpatient_handoff_history ON inpatient_handoff (facility_id, admission_id, offered_at DESC);

CREATE TABLE inpatient_discharge (
    plan_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL,
    admission_id uuid NOT NULL,
    signed_by_user uuid NOT NULL,
    summary text NOT NULL CHECK (char_length(btrim(summary)) BETWEEN 1 AND 4000),
    follow_up text NOT NULL CHECK (char_length(btrim(follow_up)) BETWEEN 1 AND 2000),
    signed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    status text NOT NULL DEFAULT 'signed' CHECK (status IN ('signed','withdrawn','departed')),
    ended_at timestamptz,
    ended_by_user uuid,
    withdrawal_reason text,
    FOREIGN KEY (facility_id, admission_id) REFERENCES admission (facility_id, admission_id),
    FOREIGN KEY (facility_id, signed_by_user) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, ended_by_user) REFERENCES app_user (facility_id, user_id),
    CHECK ((status='signed' AND num_nonnulls(ended_at,ended_by_user,withdrawal_reason)=0)
        OR (status='departed' AND ended_at IS NOT NULL AND ended_by_user IS NOT NULL AND withdrawal_reason IS NULL)
        OR (status='withdrawn' AND num_nonnulls(ended_at,ended_by_user,withdrawal_reason)=3))
);
CREATE UNIQUE INDEX inpatient_discharge_current ON inpatient_discharge (facility_id, admission_id) WHERE status IN ('signed','departed');
CREATE INDEX inpatient_discharge_history ON inpatient_discharge (facility_id, admission_id, signed_at DESC);

ALTER TABLE task
    ADD COLUMN admission_id uuid,
    ADD COLUMN created_by_user uuid,
    ADD COLUMN assigned_to_user uuid,
    ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    ADD FOREIGN KEY (facility_id, admission_id) REFERENCES admission (facility_id, admission_id),
    ADD FOREIGN KEY (facility_id, created_by_user) REFERENCES app_user (facility_id, user_id),
    ADD FOREIGN KEY (facility_id, assigned_to_user) REFERENCES app_user (facility_id, user_id),
    ADD CHECK (admission_id IS NULL OR num_nonnulls(created_by_user,assigned_to_user)=2);
CREATE INDEX task_inpatient_history ON task (facility_id, admission_id, created_at DESC) WHERE admission_id IS NOT NULL;
CREATE INDEX task_user_inbox ON task (facility_id, assigned_to_user, status, due_at) WHERE admission_id IS NOT NULL;

CREATE TABLE inpatient_task_event (
    event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL,
    task_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    action text NOT NULL CHECK (action IN ('created','started','completed','cancelled','reassigned')),
    note text,
    from_user_id uuid,
    to_user_id uuid,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (facility_id, task_id) REFERENCES task (facility_id, task_id),
    FOREIGN KEY (facility_id, actor_id) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, from_user_id) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, to_user_id) REFERENCES app_user (facility_id, user_id)
);
CREATE INDEX inpatient_task_event_history ON inpatient_task_event (facility_id, task_id, recorded_at DESC);

CREATE TABLE inpatient_command (
    facility_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    command_id uuid NOT NULL,
    fingerprint text NOT NULL CHECK (char_length(fingerprint)=64),
    result_id uuid NOT NULL,
    PRIMARY KEY (facility_id, actor_id, command_id),
    FOREIGN KEY (facility_id, actor_id) REFERENCES app_user (facility_id, user_id)
);

CREATE TABLE inpatient_custody_claim (
    claim_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL,
    admission_id uuid NOT NULL,
    previous_user_id uuid,
    claimed_by_user uuid NOT NULL,
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 1000),
    claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (facility_id, admission_id) REFERENCES admission (facility_id, admission_id),
    FOREIGN KEY (facility_id, previous_user_id) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, claimed_by_user) REFERENCES app_user (facility_id, user_id)
);
CREATE INDEX inpatient_custody_claim_history ON inpatient_custody_claim (facility_id, admission_id, claimed_at DESC);
