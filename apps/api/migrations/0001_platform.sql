CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE facility (
    facility_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE,
    name text NOT NULL,
    mfl_code text UNIQUE,
    level smallint CHECK (level BETWEEN 1 AND 6),
    county text,
    address text,
    timezone text NOT NULL DEFAULT 'Africa/Nairobi',
    settings jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE department (
    department_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    name text NOT NULL,
    type text NOT NULL CHECK (type IN (
        'front_office', 'clinical', 'lab', 'radiology', 'pharmacy', 'ward', 'theatre', 'icu', 'back_office'
    )),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (facility_id, name),
    UNIQUE (facility_id, department_id)
);

CREATE TABLE role (
    role_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE,
    name citext NOT NULL UNIQUE,
    permissions jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(permissions) = 'array')
);

CREATE TABLE app_user (
    user_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    role_id uuid NOT NULL REFERENCES role,
    username citext NOT NULL UNIQUE,
    password_hash text NOT NULL,
    mfa_secret_ciphertext bytea,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'locked', 'disabled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (facility_id, user_id)
);

CREATE TABLE staff (
    staff_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    user_id uuid NOT NULL UNIQUE,
    department_id uuid NOT NULL,
    display_name text NOT NULL,
    cadre text NOT NULL,
    licence_no text,
    health_worker_registry_id text,
    FOREIGN KEY (facility_id, user_id) REFERENCES app_user (facility_id, user_id),
    FOREIGN KEY (facility_id, department_id) REFERENCES department (facility_id, department_id),
    UNIQUE (facility_id, staff_id)
);

CREATE TABLE payer (
    payer_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    code text NOT NULL,
    name text NOT NULL,
    type text NOT NULL CHECK (type IN ('self', 'sha', 'private_insurer', 'corporate')),
    UNIQUE (facility_id, code),
    UNIQUE (facility_id, payer_id)
);

CREATE TABLE service_catalogue (
    service_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL REFERENCES facility,
    code text NOT NULL,
    name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('consultation', 'lab', 'imaging', 'drug', 'procedure', 'bed_day')),
    national_code text,
    active boolean NOT NULL DEFAULT true,
    UNIQUE (facility_id, code),
    UNIQUE (facility_id, service_id)
);

CREATE TABLE icd11_code (
    version text NOT NULL,
    code text NOT NULL,
    label text NOT NULL,
    PRIMARY KEY (version, code)
);

CREATE TABLE facility_registry (
    mfl_code text PRIMARY KEY,
    name text NOT NULL,
    county text,
    refreshed_at timestamptz NOT NULL DEFAULT now()
);
