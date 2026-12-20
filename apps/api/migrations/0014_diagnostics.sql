ALTER TABLE specimen
    ADD COLUMN collected_by_user uuid,
    ADD COLUMN received_at timestamptz,
    ADD COLUMN received_by_user uuid,
    ADD COLUMN rejected_at timestamptz,
    ADD COLUMN rejected_by_user uuid,
    ADD COLUMN rejection_reason text,
    ADD COLUMN replaces_specimen_id uuid,
    ADD CONSTRAINT specimen_collector_fk FOREIGN KEY (facility_id, collected_by_user) REFERENCES app_user (facility_id, user_id),
    ADD CONSTRAINT specimen_receiver_fk FOREIGN KEY (facility_id, received_by_user) REFERENCES app_user (facility_id, user_id),
    ADD CONSTRAINT specimen_rejector_fk FOREIGN KEY (facility_id, rejected_by_user) REFERENCES app_user (facility_id, user_id),
    ADD CONSTRAINT specimen_replacement_fk FOREIGN KEY (facility_id, order_id, replaces_specimen_id)
        REFERENCES specimen (facility_id, order_id, specimen_id),
    ADD CONSTRAINT specimen_one_replacement UNIQUE (facility_id, order_id, replaces_specimen_id),
    ADD CONSTRAINT specimen_collection_record CHECK (collected_by_user IS NULL OR
        (collected_at IS NOT NULL AND status IN ('collected', 'received', 'rejected'))),
    ADD CONSTRAINT specimen_receipt_record CHECK ((received_at IS NULL AND received_by_user IS NULL) OR
        (received_at IS NOT NULL AND received_by_user IS NOT NULL AND status = 'received')),
    ADD CONSTRAINT specimen_rejection_record CHECK (
        (rejected_at IS NULL AND rejected_by_user IS NULL AND rejection_reason IS NULL) OR
        (rejected_at IS NOT NULL AND rejected_by_user IS NOT NULL AND status = 'rejected'
         AND rejection_reason IS NOT NULL AND char_length(btrim(rejection_reason)) BETWEEN 1 AND 500)),
    ADD CONSTRAINT specimen_replacement_distinct CHECK (replaces_specimen_id <> specimen_id);
CREATE UNIQUE INDEX specimen_label_case_unique ON specimen (facility_id, upper(label_code))
    WHERE collected_by_user IS NOT NULL;

-- Discover the original unnamed checks by their columns to preserve unrelated legacy constraints.
DO $$
DECLARE pair record;
BEGIN
    FOR pair IN
        SELECT conrelid::regclass AS relation_name, conname FROM pg_constraint
        WHERE contype = 'c' AND (
          (conrelid = 'lab_result'::regclass AND pg_get_constraintdef(oid) LIKE '%(verified_by IS NULL)%') OR
          (conrelid = 'imaging_report'::regclass AND pg_get_constraintdef(oid) LIKE '%(signed_by IS NULL)%'))
    LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', pair.relation_name, pair.conname);
    END LOOP;
END $$;

ALTER TABLE lab_result
    ALTER COLUMN entered_by DROP NOT NULL,
    ADD COLUMN entered_by_user uuid,
    ADD COLUMN verified_by_user uuid,
    ADD COLUMN amendment_reason text CHECK (char_length(btrim(amendment_reason)) BETWEEN 1 AND 500),
    ADD COLUMN draft_revision integer NOT NULL DEFAULT 1 CHECK (draft_revision > 0),
    ADD CONSTRAINT lab_result_entered_user_fk FOREIGN KEY (facility_id, entered_by_user) REFERENCES app_user (facility_id, user_id),
    ADD CONSTRAINT lab_result_verified_user_fk FOREIGN KEY (facility_id, verified_by_user) REFERENCES app_user (facility_id, user_id),
    ADD CONSTRAINT lab_result_author CHECK (entered_by IS NOT NULL OR entered_by_user IS NOT NULL),
    ADD CONSTRAINT lab_result_verification CHECK ((verified_by IS NOT NULL OR verified_by_user IS NOT NULL) = (verified_at IS NOT NULL)),
    ADD CONSTRAINT lab_result_distinct_users CHECK (entered_by_user <> verified_by_user),
    ADD CONSTRAINT lab_result_local_lineage CHECK (entered_by_user IS NULL OR ((version > 1) = (amendment_reason IS NOT NULL))),
    ADD CONSTRAINT lab_result_facility_identity UNIQUE (facility_id, result_id);

ALTER TABLE imaging_study
    ADD COLUMN scheduled_by_user uuid,
    ADD COLUMN performed_at timestamptz,
    ADD COLUMN performed_by_user uuid,
    ADD CONSTRAINT imaging_scheduler_fk FOREIGN KEY (facility_id, scheduled_by_user) REFERENCES app_user (facility_id, user_id),
    ADD CONSTRAINT imaging_performer_fk FOREIGN KEY (facility_id, performed_by_user) REFERENCES app_user (facility_id, user_id),
    ADD CONSTRAINT imaging_schedule_record CHECK (scheduled_by_user IS NULL OR scheduled_at IS NOT NULL),
    ADD CONSTRAINT imaging_performed_record CHECK ((performed_at IS NULL AND performed_by_user IS NULL) OR
        (performed_at IS NOT NULL AND performed_by_user IS NOT NULL AND status IN ('performed', 'reported')));
CREATE INDEX imaging_study_order_lookup ON imaging_study (facility_id, order_id);

ALTER TABLE imaging_report
    ADD COLUMN authored_by_user uuid,
    ADD COLUMN signed_by_user uuid,
    ADD COLUMN critical boolean NOT NULL DEFAULT false,
    ADD COLUMN amendment_reason text CHECK (char_length(btrim(amendment_reason)) BETWEEN 1 AND 500),
    ADD COLUMN draft_revision integer NOT NULL DEFAULT 1 CHECK (draft_revision > 0),
    ADD CONSTRAINT imaging_report_author_user_fk FOREIGN KEY (facility_id, authored_by_user) REFERENCES app_user (facility_id, user_id),
    ADD CONSTRAINT imaging_report_signer_user_fk FOREIGN KEY (facility_id, signed_by_user) REFERENCES app_user (facility_id, user_id),
    ADD CONSTRAINT imaging_report_signature CHECK ((signed_by IS NOT NULL OR signed_by_user IS NOT NULL) = (signed_at IS NOT NULL)),
    ADD CONSTRAINT imaging_report_local_lineage CHECK (authored_by_user IS NULL OR ((version > 1) = (amendment_reason IS NOT NULL))),
    ADD CONSTRAINT imaging_report_facility_identity UNIQUE (facility_id, report_id);

CREATE FUNCTION preserve_released_diagnostic() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Released diagnostic versions are immutable' USING ERRCODE = '23514';
END $$;
CREATE TRIGGER lab_result_immutable_release BEFORE UPDATE OR DELETE ON lab_result
    FOR EACH ROW WHEN (OLD.verified_at IS NOT NULL) EXECUTE FUNCTION preserve_released_diagnostic();
CREATE TRIGGER imaging_report_immutable_release BEFORE UPDATE OR DELETE ON imaging_report
    FOR EACH ROW WHEN (OLD.signed_at IS NOT NULL) EXECUTE FUNCTION preserve_released_diagnostic();

CREATE TABLE diagnostic_result_review (
    review_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    lab_result_id uuid,
    imaging_report_id uuid,
    acknowledged_at timestamptz NOT NULL DEFAULT now(),
    acknowledged_by_user uuid NOT NULL,
    follow_up_plan text CHECK (char_length(btrim(follow_up_plan)) BETWEEN 1 AND 1000),
    closed_at timestamptz,
    closed_by_user uuid,
    outcome text CHECK (char_length(btrim(outcome)) BETWEEN 1 AND 1000),
    FOREIGN KEY (facility_id, lab_result_id) REFERENCES lab_result (facility_id, result_id),
    FOREIGN KEY (facility_id, imaging_report_id) REFERENCES imaging_report (facility_id, report_id),
    FOREIGN KEY (facility_id, acknowledged_by_user) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, closed_by_user) REFERENCES app_user (facility_id, user_id),
    UNIQUE (facility_id, lab_result_id),
    UNIQUE (facility_id, imaging_report_id),
    CHECK (num_nonnulls(lab_result_id, imaging_report_id) = 1),
    CHECK ((closed_at IS NULL AND closed_by_user IS NULL AND outcome IS NULL) OR
        (closed_at IS NOT NULL AND closed_at >= acknowledged_at AND follow_up_plan IS NOT NULL
         AND closed_by_user IS NOT NULL AND outcome IS NOT NULL))
);

CREATE VIEW released_diagnostic_version WITH (security_invoker = true) AS
WITH versions AS (
SELECT facility_id, order_id, result_id AS id, 'lab'::text AS kind, version,
       verified_at AS released_at, flag IN ('LL', 'HH') IS TRUE AS critical,
       row_number() OVER (PARTITION BY facility_id, order_id, specimen_id, analyte_id ORDER BY version DESC) = 1 AS latest
FROM lab_result WHERE verified_at IS NOT NULL
UNION ALL
SELECT r.facility_id, i.order_id, r.report_id, 'imaging', r.version, r.signed_at, r.critical,
       row_number() OVER (PARTITION BY r.facility_id, r.study_id ORDER BY r.version DESC) = 1
FROM imaging_report r JOIN imaging_study i USING (facility_id, study_id)
WHERE r.signed_at IS NOT NULL
)
SELECT v.*,
       CASE WHEN review.closed_at IS NOT NULL THEN 'closed'
            WHEN review.follow_up_plan IS NOT NULL THEN 'follow_up'
            WHEN review.review_id IS NOT NULL THEN 'acknowledged'
            ELSE 'pending' END AS review_status,
       CASE WHEN review.review_id IS NOT NULL THEN jsonb_build_object(
         'acknowledgedAt', review.acknowledged_at, 'acknowledgedBy', reviewer.username::text,
         'plan', review.follow_up_plan, 'closedAt', review.closed_at, 'closedBy', closer.username::text,
         'outcome', review.outcome) END AS review
FROM versions v
LEFT JOIN diagnostic_result_review review ON review.facility_id=v.facility_id AND (
    (v.kind='lab' AND review.lab_result_id=v.id) OR (v.kind='imaging' AND review.imaging_report_id=v.id))
LEFT JOIN app_user reviewer ON reviewer.facility_id=review.facility_id AND reviewer.user_id=review.acknowledged_by_user
LEFT JOIN app_user closer ON closer.facility_id=review.facility_id AND closer.user_id=review.closed_by_user;
