CREATE TABLE patient (
    patient_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    mrn text NOT NULL,
    first_name text NOT NULL,
    last_name text NOT NULL,
    dob date,
    sex text NOT NULL CHECK (sex IN ('female', 'male', 'other', 'unknown')),
    identity_status text NOT NULL DEFAULT 'verified' CHECK (identity_status IN ('verified', 'temporary')),
    phone text,
    address text,
    county text,
    national_id_ciphertext bytea,
    national_id_fingerprint bytea,
    birth_cert_ciphertext bytea,
    birth_cert_fingerprint bytea,
    sha_member_no text,
    client_registry_id text,
    consent_data_processing boolean NOT NULL DEFAULT false,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'merged', 'deceased')),
    merged_into uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    UNIQUE (facility_id, mrn),
    UNIQUE (facility_id, patient_id),
    UNIQUE (facility_id, national_id_fingerprint),
    UNIQUE (facility_id, birth_cert_fingerprint),
    FOREIGN KEY (facility_id, merged_into) REFERENCES patient (facility_id, patient_id),
    CHECK (identity_status = 'temporary' OR dob IS NOT NULL),
    CHECK ((national_id_ciphertext IS NULL) = (national_id_fingerprint IS NULL)),
    CHECK ((birth_cert_ciphertext IS NULL) = (birth_cert_fingerprint IS NULL)),
    CHECK ((status = 'merged') = (merged_into IS NOT NULL)),
    CHECK (merged_into IS DISTINCT FROM patient_id)
);

CREATE INDEX patient_first_name_trgm ON patient USING gin (first_name gin_trgm_ops);
CREATE INDEX patient_last_name_trgm ON patient USING gin (last_name gin_trgm_ops);
CREATE INDEX patient_phone_lookup ON patient (facility_id, phone) WHERE phone IS NOT NULL;

CREATE TABLE next_of_kin (
    kin_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    patient_id uuid NOT NULL,
    name text NOT NULL,
    relationship text NOT NULL,
    phone text,
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (facility_id, patient_id) REFERENCES patient (facility_id, patient_id)
);

CREATE TABLE consent (
    consent_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    patient_id uuid NOT NULL,
    purpose text NOT NULL,
    status text NOT NULL CHECK (status IN ('granted', 'declined', 'withdrawn')),
    policy_version text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    recorded_by uuid,
    FOREIGN KEY (facility_id, patient_id) REFERENCES patient (facility_id, patient_id),
    FOREIGN KEY (facility_id, recorded_by) REFERENCES app_user (facility_id, user_id)
);

CREATE TABLE appointment (
    appointment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    patient_id uuid NOT NULL,
    staff_id uuid NOT NULL,
    department_id uuid NOT NULL,
    start_at timestamptz NOT NULL,
    end_at timestamptz NOT NULL CHECK (end_at > start_at),
    status text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'arrived', 'completed', 'cancelled', 'no_show')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (facility_id, patient_id) REFERENCES patient (facility_id, patient_id),
    FOREIGN KEY (facility_id, staff_id) REFERENCES staff (facility_id, staff_id),
    FOREIGN KEY (facility_id, department_id) REFERENCES department (facility_id, department_id),
    UNIQUE (facility_id, patient_id, appointment_id),
    EXCLUDE USING gist (
        staff_id WITH =,
        tstzrange(start_at, end_at, '[)') WITH &&
    ) WHERE (status IN ('booked', 'arrived'))
);

CREATE TABLE reservation (
    reservation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    department_id uuid NOT NULL,
    resource_key text NOT NULL,
    start_at timestamptz NOT NULL,
    end_at timestamptz NOT NULL CHECK (end_at > start_at),
    status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'released', 'completed')),
    FOREIGN KEY (facility_id, department_id) REFERENCES department (facility_id, department_id),
    EXCLUDE USING gist (
        facility_id WITH =,
        resource_key WITH =,
        tstzrange(start_at, end_at, '[)') WITH &&
    ) WHERE (status = 'reserved')
);

CREATE TABLE visit (
    visit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    patient_id uuid NOT NULL,
    appointment_id uuid,
    payer_id uuid,
    visit_no text NOT NULL,
    type text NOT NULL CHECK (type IN ('opd', 'ipd', 'emergency', 'day_case')),
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'cancelled')),
    opened_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz CHECK (closed_at >= opened_at),
    fhir_encounter_id text,
    FOREIGN KEY (facility_id, patient_id) REFERENCES patient (facility_id, patient_id),
    FOREIGN KEY (facility_id, patient_id, appointment_id)
        REFERENCES appointment (facility_id, patient_id, appointment_id),
    FOREIGN KEY (facility_id, payer_id) REFERENCES payer (facility_id, payer_id),
    UNIQUE (facility_id, visit_no),
    UNIQUE (facility_id, visit_id)
);

CREATE UNIQUE INDEX visit_one_per_appointment ON visit (facility_id, appointment_id)
    WHERE appointment_id IS NOT NULL AND status <> 'cancelled';
CREATE INDEX visit_patient_history ON visit (facility_id, patient_id, opened_at DESC);
CREATE INDEX visit_open_worklist ON visit (facility_id, opened_at) WHERE status = 'open';

CREATE TABLE queue_ticket (
    ticket_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    visit_id uuid NOT NULL,
    department_id uuid NOT NULL,
    service_day date NOT NULL,
    number text NOT NULL,
    status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'called', 'in_service', 'done', 'cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (facility_id, visit_id) REFERENCES visit (facility_id, visit_id),
    FOREIGN KEY (facility_id, department_id) REFERENCES department (facility_id, department_id),
    UNIQUE (facility_id, department_id, service_day, number)
);

CREATE UNIQUE INDEX queue_ticket_one_active ON queue_ticket (facility_id, visit_id, department_id)
    WHERE status IN ('waiting', 'called', 'in_service');

CREATE TABLE encounter_note (
    note_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    visit_id uuid NOT NULL,
    staff_id uuid NOT NULL,
    note_key uuid NOT NULL DEFAULT gen_random_uuid(),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    soap jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(soap) = 'object'),
    diagnoses jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(diagnoses) = 'array'),
    created_at timestamptz NOT NULL DEFAULT now(),
    signed_at timestamptz,
    FOREIGN KEY (facility_id, visit_id) REFERENCES visit (facility_id, visit_id),
    FOREIGN KEY (facility_id, staff_id) REFERENCES staff (facility_id, staff_id),
    UNIQUE (facility_id, visit_id, note_key, version)
);

CREATE TABLE vital_sign (
    vital_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    visit_id uuid NOT NULL,
    taken_by uuid NOT NULL,
    taken_at timestamptz NOT NULL,
    temp_c numeric(4,1),
    systolic smallint CHECK (systolic > 0),
    diastolic smallint CHECK (diastolic > 0),
    heart_rate smallint CHECK (heart_rate >= 0),
    resp_rate smallint CHECK (resp_rate >= 0),
    spo2 numeric(5,2) CHECK (spo2 BETWEEN 0 AND 100),
    weight_kg numeric(7,3) CHECK (weight_kg > 0),
    height_cm numeric(6,2) CHECK (height_cm > 0),
    FOREIGN KEY (facility_id, visit_id) REFERENCES visit (facility_id, visit_id),
    FOREIGN KEY (facility_id, taken_by) REFERENCES staff (facility_id, staff_id)
);

CREATE TABLE allergy (
    allergy_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    patient_id uuid NOT NULL,
    substance text NOT NULL,
    reaction text,
    severity text NOT NULL DEFAULT 'unknown' CHECK (severity IN ('mild', 'moderate', 'severe', 'unknown')),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'entered_in_error')),
    recorded_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (facility_id, patient_id) REFERENCES patient (facility_id, patient_id)
);

CREATE TABLE order_item (
    order_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    visit_id uuid NOT NULL,
    ordered_by uuid NOT NULL,
    service_id uuid,
    kind text NOT NULL CHECK (kind IN ('lab', 'imaging', 'drug', 'procedure')),
    status text NOT NULL DEFAULT 'ordered' CHECK (status IN (
        'ordered', 'collected', 'in_progress', 'resulted', 'verified', 'cancelled', 'dispensed'
    )),
    priority smallint NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 3),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (facility_id, visit_id) REFERENCES visit (facility_id, visit_id),
    FOREIGN KEY (facility_id, ordered_by) REFERENCES staff (facility_id, staff_id),
    FOREIGN KEY (facility_id, service_id) REFERENCES service_catalogue (facility_id, service_id),
    UNIQUE (facility_id, order_id),
    UNIQUE (facility_id, order_id, kind)
);

CREATE INDEX order_item_visit_lookup ON order_item (facility_id, visit_id);
CREATE INDEX order_item_open_worklist ON order_item (facility_id, kind, priority, created_at)
    WHERE status NOT IN ('verified', 'cancelled', 'dispensed');

CREATE TABLE lab_analyte (
    analyte_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    code text NOT NULL,
    name text NOT NULL,
    unit text,
    ref_low numeric,
    ref_high numeric CHECK (ref_high >= ref_low),
    UNIQUE (facility_id, code),
    UNIQUE (facility_id, analyte_id)
);

CREATE TABLE specimen (
    specimen_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    order_id uuid NOT NULL,
    order_kind text GENERATED ALWAYS AS ('lab'::text) STORED,
    label_code text NOT NULL,
    type text NOT NULL,
    status text NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'collected', 'received', 'rejected')),
    collected_at timestamptz,
    collected_by uuid,
    FOREIGN KEY (facility_id, order_id, order_kind) REFERENCES order_item (facility_id, order_id, kind),
    FOREIGN KEY (facility_id, collected_by) REFERENCES staff (facility_id, staff_id),
    UNIQUE (facility_id, label_code),
    UNIQUE (facility_id, order_id, specimen_id)
);

CREATE TABLE lab_result (
    result_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    order_id uuid NOT NULL,
    specimen_id uuid NOT NULL,
    analyte_id uuid NOT NULL,
    value text NOT NULL,
    unit text,
    ref_low numeric,
    ref_high numeric CHECK (ref_high >= ref_low),
    flag text CHECK (flag IN ('N', 'L', 'H', 'LL', 'HH')),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    entered_by uuid NOT NULL,
    entered_at timestamptz NOT NULL DEFAULT now(),
    verified_by uuid,
    verified_at timestamptz,
    FOREIGN KEY (facility_id, order_id, specimen_id) REFERENCES specimen (facility_id, order_id, specimen_id),
    FOREIGN KEY (facility_id, analyte_id) REFERENCES lab_analyte (facility_id, analyte_id),
    FOREIGN KEY (facility_id, entered_by) REFERENCES staff (facility_id, staff_id),
    FOREIGN KEY (facility_id, verified_by) REFERENCES staff (facility_id, staff_id),
    CHECK ((verified_by IS NULL) = (verified_at IS NULL)),
    CHECK (verified_by <> entered_by),
    CHECK (verified_at >= entered_at),
    UNIQUE (facility_id, order_id, specimen_id, analyte_id, version)
);

CREATE TABLE imaging_study (
    study_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    order_id uuid NOT NULL,
    order_kind text GENERATED ALWAYS AS ('imaging'::text) STORED,
    accession_no text NOT NULL,
    study_uid text,
    modality text,
    scheduled_at timestamptz,
    status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'scheduled', 'performed', 'reported', 'cancelled')),
    FOREIGN KEY (facility_id, order_id, order_kind) REFERENCES order_item (facility_id, order_id, kind),
    UNIQUE (facility_id, accession_no),
    UNIQUE (facility_id, study_id)
);

CREATE TABLE imaging_report (
    report_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    study_id uuid NOT NULL,
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    findings text NOT NULL,
    impression text,
    signed_by uuid,
    signed_at timestamptz,
    FOREIGN KEY (facility_id, study_id) REFERENCES imaging_study (facility_id, study_id),
    FOREIGN KEY (facility_id, signed_by) REFERENCES staff (facility_id, staff_id),
    CHECK ((signed_by IS NULL) = (signed_at IS NULL)),
    UNIQUE (facility_id, study_id, version)
);

CREATE TABLE ward (
    ward_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    department_id uuid NOT NULL,
    name text NOT NULL,
    FOREIGN KEY (facility_id, department_id) REFERENCES department (facility_id, department_id),
    UNIQUE (facility_id, name),
    UNIQUE (facility_id, ward_id)
);

CREATE TABLE bed (
    bed_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    ward_id uuid NOT NULL,
    code text NOT NULL,
    status text NOT NULL DEFAULT 'free' CHECK (status IN ('free', 'reserved', 'occupied', 'cleaning', 'out_of_service')),
    FOREIGN KEY (facility_id, ward_id) REFERENCES ward (facility_id, ward_id),
    UNIQUE (facility_id, ward_id, code),
    UNIQUE (facility_id, bed_id)
);

CREATE TABLE admission (
    admission_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    visit_id uuid NOT NULL,
    bed_id uuid NOT NULL,
    admitted_at timestamptz NOT NULL DEFAULT now(),
    discharged_at timestamptz CHECK (discharged_at >= admitted_at),
    discharge_summary jsonb,
    FOREIGN KEY (facility_id, visit_id) REFERENCES visit (facility_id, visit_id),
    FOREIGN KEY (facility_id, bed_id) REFERENCES bed (facility_id, bed_id),
    UNIQUE (facility_id, admission_id)
);

CREATE UNIQUE INDEX admission_one_active_per_bed ON admission (facility_id, bed_id) WHERE discharged_at IS NULL;
CREATE UNIQUE INDEX admission_one_active_per_visit ON admission (facility_id, visit_id) WHERE discharged_at IS NULL;

CREATE TABLE bed_transfer (
    transfer_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    admission_id uuid NOT NULL,
    from_bed_id uuid NOT NULL,
    to_bed_id uuid NOT NULL CHECK (to_bed_id <> from_bed_id),
    reason text NOT NULL,
    transferred_at timestamptz NOT NULL,
    FOREIGN KEY (facility_id, admission_id) REFERENCES admission (facility_id, admission_id),
    FOREIGN KEY (facility_id, from_bed_id) REFERENCES bed (facility_id, bed_id),
    FOREIGN KEY (facility_id, to_bed_id) REFERENCES bed (facility_id, bed_id)
);
