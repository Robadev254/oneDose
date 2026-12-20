ALTER TABLE patient
    ADD COLUMN payer_id uuid,
    ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    ADD COLUMN merge_reason text CHECK (merge_reason IS NULL OR status = 'merged'),
    ADD CONSTRAINT patient_payer_facility_fk
        FOREIGN KEY (facility_id, payer_id) REFERENCES payer (facility_id, payer_id);

CREATE SEQUENCE patient_mrn_seq AS bigint START WITH 100000;

SELECT setval(
    'patient_mrn_seq',
    GREATEST(100000, COALESCE(MAX(substring(mrn FROM '^MRN-([0-9]{1,15})$')::bigint) + 1, 100000)),
    false
)
FROM patient;

ALTER TABLE next_of_kin ADD COLUMN superseded_at timestamptz;

CREATE INDEX next_of_kin_current
    ON next_of_kin (facility_id, patient_id, created_at DESC)
    WHERE superseded_at IS NULL;
CREATE INDEX patient_registration_identity
    ON patient (facility_id, lower(first_name), lower(last_name), dob)
    WHERE deleted_at IS NULL;
CREATE INDEX patient_merge_target
    ON patient (facility_id, merged_into)
    WHERE merged_into IS NOT NULL;
CREATE INDEX consent_patient_history
    ON consent (facility_id, patient_id, recorded_at DESC, consent_id DESC);
