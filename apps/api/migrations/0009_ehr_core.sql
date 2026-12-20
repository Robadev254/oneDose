ALTER TABLE visit
    ADD COLUMN clinical_completed_at timestamptz,
    ADD COLUMN clinical_completed_by uuid,
    ADD FOREIGN KEY (facility_id, clinical_completed_by) REFERENCES app_user (facility_id, user_id),
    ADD CHECK ((clinical_completed_at IS NULL) = (clinical_completed_by IS NULL)),
    ADD CHECK (clinical_completed_at >= opened_at);

CREATE INDEX visit_clinical_worklist ON visit (facility_id, opened_at DESC, visit_id)
    WHERE status = 'open' AND clinical_completed_at IS NULL;
CREATE INDEX queue_ticket_visit_recent ON queue_ticket (facility_id, visit_id, updated_at DESC, ticket_id);

ALTER TABLE encounter_note
    ALTER COLUMN staff_id DROP NOT NULL,
    ADD COLUMN author_user_id uuid,
    ADD COLUMN kind text NOT NULL DEFAULT 'soap' CHECK (kind IN ('soap', 'nursing')),
    ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    ADD COLUMN addendum text,
    ADD COLUMN amendment_reason text,
    ADD FOREIGN KEY (facility_id, author_user_id) REFERENCES app_user (facility_id, user_id),
    ADD CHECK (num_nonnulls(staff_id, author_user_id) >= 1),
    ADD CHECK ((addendum IS NULL) = (amendment_reason IS NULL)),
    ADD CHECK (addendum IS NULL OR (version > 1 AND signed_at IS NOT NULL));

UPDATE encounter_note n
SET kind = 'nursing'
FROM staff s
WHERE n.facility_id = s.facility_id AND n.staff_id = s.staff_id
    AND strpos(lower(s.cadre), 'nurs') > 0;

CREATE OR REPLACE FUNCTION ehr_keep_signed_notes() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.signed_at IS NOT NULL THEN
        RAISE EXCEPTION 'A signed clinical note cannot be changed or deleted' USING ERRCODE = '55000';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER encounter_note_signed_immutable
    BEFORE UPDATE OR DELETE ON encounter_note
    FOR EACH ROW EXECUTE FUNCTION ehr_keep_signed_notes();

CREATE INDEX encounter_note_visit_recent ON encounter_note (facility_id, visit_id, created_at DESC, note_id);

ALTER TABLE vital_sign
    ALTER COLUMN taken_by DROP NOT NULL,
    ADD COLUMN recorded_by_user_id uuid,
    ADD FOREIGN KEY (facility_id, recorded_by_user_id) REFERENCES app_user (facility_id, user_id),
    ADD CHECK (num_nonnulls(taken_by, recorded_by_user_id) >= 1);

CREATE INDEX vital_sign_visit_recent ON vital_sign (facility_id, visit_id, taken_at DESC, vital_id);

ALTER TABLE allergy
    ADD COLUMN recorded_by_user_id uuid,
    ADD FOREIGN KEY (facility_id, recorded_by_user_id) REFERENCES app_user (facility_id, user_id),
    ADD UNIQUE (facility_id, allergy_id);

CREATE INDEX allergy_patient_lookup ON allergy (facility_id, patient_id, recorded_at DESC, allergy_id);

CREATE TABLE allergy_status_change (
    facility_id uuid NOT NULL,
    allergy_id uuid NOT NULL,
    previous_status text NOT NULL CHECK (previous_status IN ('active', 'inactive')),
    status text NOT NULL CHECK (status IN ('inactive', 'entered_in_error')),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
    changed_by uuid NOT NULL,
    changed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (facility_id, allergy_id, status),
    FOREIGN KEY (facility_id, allergy_id) REFERENCES allergy (facility_id, allergy_id),
    FOREIGN KEY (facility_id, changed_by) REFERENCES app_user (facility_id, user_id),
    CHECK (previous_status <> status)
);
