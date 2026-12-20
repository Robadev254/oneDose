CREATE TABLE item (
    item_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    code text NOT NULL,
    name text NOT NULL,
    category text NOT NULL CHECK (category IN ('drug', 'consumable', 'equipment')),
    unit text NOT NULL,
    form text,
    strength text,
    national_product_code text,
    reorder_level numeric(14,3) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
    deleted_at timestamptz,
    UNIQUE (facility_id, code),
    UNIQUE (facility_id, item_id)
);

CREATE TABLE stock_batch (
    batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    item_id uuid NOT NULL,
    batch_no text NOT NULL,
    expiry_date date,
    qty_on_hand numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_on_hand >= 0),
    unit_cost numeric(12,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
    status text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'quarantined', 'recalled', 'disposed')),
    received_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (facility_id, item_id) REFERENCES item (facility_id, item_id),
    UNIQUE (facility_id, item_id, batch_no),
    UNIQUE (facility_id, item_id, batch_id),
    UNIQUE (facility_id, batch_id)
);

CREATE INDEX stock_batch_fefo ON stock_batch (facility_id, item_id, expiry_date, received_at)
    WHERE status = 'available' AND qty_on_hand > 0;

CREATE TABLE prescription (
    rx_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    order_id uuid NOT NULL,
    order_kind text GENERATED ALWAYS AS ('drug'::text) STORED,
    item_id uuid NOT NULL,
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    dose text NOT NULL,
    route text NOT NULL,
    frequency text NOT NULL,
    duration_days integer CHECK (duration_days > 0),
    qty numeric(14,3) NOT NULL CHECK (qty > 0),
    status text NOT NULL DEFAULT 'ordered' CHECK (status IN (
        'ordered', 'verified', 'held', 'partially_dispensed', 'dispensed', 'stopped'
    )),
    FOREIGN KEY (facility_id, order_id, order_kind) REFERENCES order_item (facility_id, order_id, kind),
    FOREIGN KEY (facility_id, item_id) REFERENCES item (facility_id, item_id),
    UNIQUE (facility_id, order_id, version),
    UNIQUE (facility_id, item_id, rx_id),
    UNIQUE (facility_id, rx_id)
);

CREATE TABLE dispense (
    dispense_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    rx_id uuid NOT NULL,
    item_id uuid NOT NULL,
    batch_id uuid NOT NULL,
    quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
    dispensed_by uuid NOT NULL,
    dispensed_at timestamptz NOT NULL DEFAULT now(),
    command_id uuid NOT NULL,
    FOREIGN KEY (facility_id, item_id, rx_id) REFERENCES prescription (facility_id, item_id, rx_id),
    FOREIGN KEY (facility_id, item_id, batch_id) REFERENCES stock_batch (facility_id, item_id, batch_id),
    FOREIGN KEY (facility_id, dispensed_by) REFERENCES staff (facility_id, staff_id),
    UNIQUE (facility_id, command_id)
);

CREATE TABLE medication_administration (
    administration_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    rx_id uuid NOT NULL,
    scheduled_at timestamptz NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    performed_at timestamptz,
    staff_id uuid NOT NULL,
    outcome text NOT NULL CHECK (outcome IN ('given', 'held', 'refused', 'omitted')),
    reason text,
    FOREIGN KEY (facility_id, rx_id) REFERENCES prescription (facility_id, rx_id),
    FOREIGN KEY (facility_id, staff_id) REFERENCES staff (facility_id, staff_id),
    CHECK ((outcome = 'given' AND performed_at IS NOT NULL) OR (outcome <> 'given' AND reason IS NOT NULL)),
    UNIQUE (facility_id, rx_id, scheduled_at)
);

CREATE TABLE stock_movement (
    movement_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    batch_id uuid NOT NULL,
    quantity_delta numeric(14,3) NOT NULL CHECK (quantity_delta <> 0),
    type text NOT NULL CHECK (type IN ('receipt', 'dispense', 'transfer', 'adjustment', 'return', 'disposal')),
    reference text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (facility_id, batch_id) REFERENCES stock_batch (facility_id, batch_id),
    UNIQUE (facility_id, type, reference, batch_id)
);

CREATE TABLE supplier (
    supplier_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    name text NOT NULL,
    UNIQUE (facility_id, name),
    UNIQUE (facility_id, supplier_id)
);

CREATE TABLE purchase_order (
    po_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    supplier_id uuid NOT NULL,
    number text NOT NULL,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ordered', 'part_received', 'received', 'cancelled')),
    ordered_at timestamptz,
    FOREIGN KEY (facility_id, supplier_id) REFERENCES supplier (facility_id, supplier_id),
    UNIQUE (facility_id, number),
    UNIQUE (facility_id, po_id)
);

CREATE TABLE purchase_order_line (
    line_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    po_id uuid NOT NULL,
    item_id uuid NOT NULL,
    quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
    unit_cost numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
    FOREIGN KEY (facility_id, po_id) REFERENCES purchase_order (facility_id, po_id),
    FOREIGN KEY (facility_id, item_id) REFERENCES item (facility_id, item_id)
);

CREATE TABLE equipment (
    equip_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    department_id uuid NOT NULL,
    serial_no text NOT NULL,
    name text NOT NULL,
    next_service_due date,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'under_service', 'retired')),
    FOREIGN KEY (facility_id, department_id) REFERENCES department (facility_id, department_id),
    UNIQUE (facility_id, serial_no)
);

CREATE TABLE payer_price_list (
    price_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    payer_id uuid NOT NULL,
    service_id uuid NOT NULL,
    effective_from date NOT NULL,
    currency char(3) NOT NULL DEFAULT 'KES' CHECK (currency ~ '^[A-Z]{3}$'),
    unit_price numeric(12,2) NOT NULL CHECK (unit_price >= 0),
    FOREIGN KEY (facility_id, payer_id) REFERENCES payer (facility_id, payer_id),
    FOREIGN KEY (facility_id, service_id) REFERENCES service_catalogue (facility_id, service_id),
    UNIQUE (facility_id, payer_id, service_id, currency, effective_from)
);

CREATE TABLE invoice (
    invoice_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    invoice_no text NOT NULL,
    visit_id uuid NOT NULL,
    payer_id uuid,
    currency char(3) NOT NULL DEFAULT 'KES' CHECK (currency ~ '^[A-Z]{3}$'),
    total numeric(12,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
    amount_covered numeric(12,2) NOT NULL DEFAULT 0 CHECK (amount_covered >= 0),
    amount_patient numeric(12,2) NOT NULL DEFAULT 0 CHECK (amount_patient >= 0),
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'partially_paid', 'paid', 'void')),
    created_at timestamptz NOT NULL DEFAULT now(),
    issued_at timestamptz,
    FOREIGN KEY (facility_id, visit_id) REFERENCES visit (facility_id, visit_id),
    FOREIGN KEY (facility_id, payer_id) REFERENCES payer (facility_id, payer_id),
    CHECK (amount_covered + amount_patient = total),
    UNIQUE (facility_id, invoice_no),
    UNIQUE (facility_id, invoice_id),
    UNIQUE (facility_id, invoice_id, currency)
);

CREATE INDEX invoice_visit_lookup ON invoice (facility_id, visit_id);

CREATE TABLE invoice_line (
    line_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    invoice_id uuid NOT NULL,
    service_id uuid,
    item_id uuid,
    description text NOT NULL,
    qty numeric(14,3) NOT NULL CHECK (qty > 0),
    unit_price numeric(12,2) NOT NULL CHECK (unit_price >= 0),
    line_total numeric(12,2) GENERATED ALWAYS AS (round(qty * unit_price, 2)) STORED,
    source_key text NOT NULL,
    FOREIGN KEY (facility_id, invoice_id) REFERENCES invoice (facility_id, invoice_id),
    FOREIGN KEY (facility_id, service_id) REFERENCES service_catalogue (facility_id, service_id),
    FOREIGN KEY (facility_id, item_id) REFERENCES item (facility_id, item_id),
    CHECK (num_nonnulls(service_id, item_id) = 1),
    UNIQUE (facility_id, invoice_id, source_key)
);

CREATE TABLE payment (
    payment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    invoice_id uuid NOT NULL,
    method text NOT NULL CHECK (method IN ('cash', 'mpesa', 'card', 'insurance')),
    currency char(3) NOT NULL DEFAULT 'KES',
    amount numeric(12,2) NOT NULL CHECK (amount > 0),
    reference text,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'settled', 'failed', 'reversed')),
    paid_at timestamptz,
    command_id uuid NOT NULL,
    FOREIGN KEY (facility_id, invoice_id, currency) REFERENCES invoice (facility_id, invoice_id, currency),
    CHECK (status <> 'settled' OR paid_at IS NOT NULL),
    CHECK (method <> 'mpesa' OR status <> 'settled' OR reference IS NOT NULL),
    UNIQUE (facility_id, command_id)
);

CREATE UNIQUE INDEX payment_mpesa_reference ON payment (reference)
    WHERE method = 'mpesa' AND reference IS NOT NULL;

CREATE TABLE claim (
    claim_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    invoice_id uuid NOT NULL,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'validated', 'submitted', 'approved', 'rejected', 'paid')),
    external_reference text,
    fhir_bundle_ref text,
    reject_reason text,
    submitted_at timestamptz,
    FOREIGN KEY (facility_id, invoice_id) REFERENCES invoice (facility_id, invoice_id),
    UNIQUE (facility_id, external_reference)
);

CREATE INDEX claim_worklist ON claim (facility_id, status, submitted_at);

CREATE TABLE task (
    task_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    type text NOT NULL,
    title text NOT NULL,
    source_entity text,
    source_id uuid,
    priority_score numeric NOT NULL DEFAULT 0 CHECK (priority_score >= 0),
    assigned_to uuid,
    due_at timestamptz,
    started_at timestamptz,
    completed_at timestamptz,
    status text NOT NULL DEFAULT 'open' CHECK (status IN (
        'open', 'assigned', 'in_progress', 'done', 'escalated', 'cancelled'
    )),
    FOREIGN KEY (facility_id, assigned_to) REFERENCES staff (facility_id, staff_id),
    UNIQUE (facility_id, task_id)
);

CREATE INDEX task_assignee_worklist ON task (facility_id, assigned_to, status, priority_score DESC);

CREATE TABLE task_assignment (
    assignment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    task_id uuid NOT NULL,
    staff_id uuid NOT NULL,
    assigned_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (facility_id, task_id) REFERENCES task (facility_id, task_id),
    FOREIGN KEY (facility_id, staff_id) REFERENCES staff (facility_id, staff_id)
);

CREATE TABLE notification (
    notification_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    user_id uuid,
    channel text NOT NULL CHECK (channel IN ('in_app', 'email', 'sms')),
    template_key text NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (facility_id, user_id) REFERENCES app_user (facility_id, user_id)
);

CREATE TABLE report_schedule (
    schedule_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    report_key text NOT NULL,
    requested_by uuid NOT NULL,
    next_run_at timestamptz,
    enabled boolean NOT NULL DEFAULT false,
    FOREIGN KEY (facility_id, requested_by) REFERENCES app_user (facility_id, user_id)
);

CREATE TABLE integration_outbox (
    event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    adapter text NOT NULL CHECK (adapter IN ('fhir', 'sha', 'mpesa', 'notifications')),
    event_type text NOT NULL,
    idempotency_key text NOT NULL,
    payload jsonb NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    ready_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (facility_id, adapter, idempotency_key)
);

CREATE INDEX integration_outbox_pending ON integration_outbox (ready_at) WHERE status = 'pending';

CREATE TABLE audit_log (
    log_id bigint GENERATED ALWAYS AS IDENTITY,
    at timestamptz NOT NULL DEFAULT now(),
    facility_id uuid NOT NULL REFERENCES facility,
    user_id uuid,
    patient_id uuid,
    action text NOT NULL,
    entity text NOT NULL,
    entity_id uuid,
    ip_address inet,
    details jsonb NOT NULL DEFAULT '{}',
    PRIMARY KEY (log_id, at),
    FOREIGN KEY (facility_id, user_id) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, patient_id) REFERENCES patient (facility_id, patient_id)
) PARTITION BY RANGE (at);

CREATE TABLE audit_log_default PARTITION OF audit_log DEFAULT;
CREATE INDEX audit_log_by_patient ON audit_log (facility_id, patient_id, at DESC);
CREATE INDEX audit_log_by_user ON audit_log (facility_id, user_id, at DESC);

CREATE FUNCTION reject_audit_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Audit records are append-only' USING ERRCODE = '23000';
END;
$$;

CREATE TRIGGER audit_log_no_edit BEFORE UPDATE OR DELETE ON audit_log
    FOR EACH ROW EXECUTE FUNCTION reject_audit_changes();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
    FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_changes();
CREATE TRIGGER audit_log_default_no_truncate BEFORE TRUNCATE ON audit_log_default
    FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_changes();
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log, audit_log_default FROM PUBLIC;
