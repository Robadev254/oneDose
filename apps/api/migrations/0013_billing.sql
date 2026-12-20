UPDATE role SET permissions = permissions || '["billing"]'::jsonb
WHERE code = 'admin' AND NOT permissions ? 'billing';

CREATE SEQUENCE billing_invoice_seq AS bigint;
SELECT setval('billing_invoice_seq',
    coalesce(max(substring(invoice_no FROM '^INV-([0-9]{1,15})$')::bigint), 0) + 1, false)
FROM invoice;
CREATE SEQUENCE billing_receipt_seq AS bigint;

ALTER TABLE invoice
    ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    ADD COLUMN created_by_user uuid,
    ADD COLUMN issued_by_user uuid,
    ADD COLUMN request_id uuid,
    ADD COLUMN request_fingerprint text,
    ADD COLUMN void_reason text,
    ADD FOREIGN KEY (facility_id, created_by_user) REFERENCES app_user (facility_id, user_id),
    ADD FOREIGN KEY (facility_id, issued_by_user) REFERENCES app_user (facility_id, user_id),
    ADD CHECK ((request_id IS NULL) = (request_fingerprint IS NULL)),
    ADD CHECK (void_reason IS NULL OR status = 'void');
CREATE UNIQUE INDEX invoice_request_once ON invoice (facility_id, request_id) WHERE request_id IS NOT NULL;
CREATE UNIQUE INDEX invoice_one_active_new_per_visit ON invoice (facility_id, visit_id)
    WHERE status <> 'void' AND created_by_user IS NOT NULL;
CREATE INDEX invoice_facility_recent ON invoice (facility_id, created_at DESC, invoice_id);

ALTER TABLE payer_price_list ADD UNIQUE (facility_id, price_id);
ALTER TABLE invoice_line
    ADD COLUMN price_id uuid,
    ADD FOREIGN KEY (facility_id, price_id) REFERENCES payer_price_list (facility_id, price_id);

CREATE TABLE billing_shift (
    shift_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    cashier_id uuid NOT NULL,
    request_id uuid NOT NULL,
    opening_minor bigint NOT NULL CHECK (opening_minor BETWEEN 0 AND 999999999999),
    opened_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz,
    counted_minor bigint CHECK (counted_minor BETWEEN 0 AND 999999999999),
    expected_minor bigint CHECK (expected_minor >= 0),
    note text,
    FOREIGN KEY (facility_id, cashier_id) REFERENCES app_user (facility_id, user_id),
    UNIQUE (facility_id, shift_id),
    UNIQUE (facility_id, request_id),
    CHECK ((closed_at IS NULL AND counted_minor IS NULL AND expected_minor IS NULL AND note IS NULL)
      OR (closed_at IS NOT NULL AND counted_minor IS NOT NULL AND expected_minor IS NOT NULL
        AND (counted_minor = expected_minor OR nullif(btrim(note), '') IS NOT NULL)))
);
CREATE UNIQUE INDEX billing_one_open_shift ON billing_shift (facility_id, cashier_id) WHERE closed_at IS NULL;
CREATE INDEX billing_shift_recent ON billing_shift (facility_id, opened_at DESC, shift_id);

ALTER TABLE payment
    ADD COLUMN receipt_no text,
    ADD COLUMN recorded_by_user uuid,
    ADD COLUMN billing_shift_id uuid,
    ADD COLUMN request_fingerprint text,
    ADD FOREIGN KEY (facility_id, recorded_by_user) REFERENCES app_user (facility_id, user_id),
    ADD FOREIGN KEY (facility_id, billing_shift_id) REFERENCES billing_shift (facility_id, shift_id),
    ADD CHECK (receipt_no IS NULL OR (recorded_by_user IS NOT NULL AND billing_shift_id IS NOT NULL
        AND request_fingerprint IS NOT NULL AND status = 'settled' AND method IN ('cash', 'mpesa')));
CREATE UNIQUE INDEX payment_receipt_once ON payment (facility_id, receipt_no) WHERE receipt_no IS NOT NULL;
CREATE INDEX billing_payment_invoice ON payment (facility_id, invoice_id);
CREATE INDEX billing_payment_shift ON payment (facility_id, billing_shift_id) WHERE billing_shift_id IS NOT NULL;

CREATE TABLE billing_credit (
    credit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    invoice_id uuid NOT NULL,
    request_id uuid NOT NULL,
    request_fingerprint text NOT NULL,
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 999999999999),
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
    requested_by uuid NOT NULL,
    requested_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    decided_by uuid,
    decided_at timestamptz,
    decision_reason text,
    FOREIGN KEY (facility_id, invoice_id) REFERENCES invoice (facility_id, invoice_id),
    FOREIGN KEY (facility_id, requested_by) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, decided_by) REFERENCES app_user (facility_id, user_id),
    UNIQUE (facility_id, request_id),
    CHECK (decided_by IS DISTINCT FROM requested_by),
    CHECK ((status = 'pending' AND num_nonnulls(decided_by, decided_at, decision_reason) = 0)
      OR (status <> 'pending' AND num_nonnulls(decided_by, decided_at, decision_reason) = 3
        AND char_length(btrim(decision_reason)) BETWEEN 1 AND 500))
);
CREATE INDEX billing_credit_invoice ON billing_credit (facility_id, invoice_id, requested_at DESC, credit_id);

CREATE FUNCTION reject_final_billing_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Finalized billing records are immutable' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER billing_final_payment BEFORE UPDATE OR DELETE ON payment
    FOR EACH ROW WHEN (OLD.receipt_no IS NOT NULL) EXECUTE FUNCTION reject_final_billing_changes();
CREATE TRIGGER billing_final_credit BEFORE UPDATE OR DELETE ON billing_credit
    FOR EACH ROW WHEN (OLD.status <> 'pending') EXECUTE FUNCTION reject_final_billing_changes();
CREATE TRIGGER billing_final_shift BEFORE UPDATE OR DELETE ON billing_shift
    FOR EACH ROW WHEN (OLD.closed_at IS NOT NULL) EXECUTE FUNCTION reject_final_billing_changes();
