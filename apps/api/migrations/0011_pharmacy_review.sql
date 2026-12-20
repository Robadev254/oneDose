ALTER TABLE prescription
    ADD COLUMN pharmacy_revision integer NOT NULL DEFAULT 1 CHECK (pharmacy_revision > 0),
    ADD COLUMN pharmacy_verified_at timestamptz,
    ADD COLUMN pharmacy_verified_by uuid,
    ADD COLUMN pharmacy_reviewed_allergy_ids uuid[],
    ADD CONSTRAINT prescription_verified_by_user_fk
        FOREIGN KEY (facility_id, pharmacy_verified_by) REFERENCES app_user (facility_id, user_id),
    ADD CONSTRAINT prescription_pharmacy_verification_complete CHECK (
        num_nonnulls(pharmacy_verified_at, pharmacy_verified_by, pharmacy_reviewed_allergy_ids) IN (0, 3)
    );

CREATE TABLE pharmacy_review_event (
    event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    rx_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    action text NOT NULL CHECK (action IN ('verify', 'hold', 'resume')),
    happened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    reason text,
    reviewed_allergy_ids uuid[],
    FOREIGN KEY (facility_id, rx_id) REFERENCES prescription (facility_id, rx_id),
    FOREIGN KEY (facility_id, actor_user_id) REFERENCES app_user (facility_id, user_id),
    CHECK (
        (action = 'verify' AND reason IS NULL AND reviewed_allergy_ids IS NOT NULL)
        OR (action IN ('hold', 'resume') AND reason IS NOT NULL
            AND char_length(btrim(reason)) BETWEEN 1 AND 500 AND reviewed_allergy_ids IS NULL)
    )
);

CREATE INDEX pharmacy_review_event_timeline ON pharmacy_review_event (facility_id, rx_id, happened_at DESC, event_id DESC);

CREATE TRIGGER pharmacy_review_event_no_edit BEFORE UPDATE OR DELETE ON pharmacy_review_event
    FOR EACH ROW EXECUTE FUNCTION reject_audit_changes();
CREATE TRIGGER pharmacy_review_event_no_truncate BEFORE TRUNCATE ON pharmacy_review_event
    FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_changes();
