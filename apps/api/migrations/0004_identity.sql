ALTER TABLE app_user
    ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;

CREATE TABLE identity_login_attempt (
    username text PRIMARY KEY,
    failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
    window_started_at timestamptz NOT NULL,
    blocked_until timestamptz
);

CREATE INDEX identity_login_attempt_window ON identity_login_attempt (window_started_at);

CREATE TABLE identity_login_bucket (
    client_key text PRIMARY KEY,
    attempts integer NOT NULL CHECK (attempts >= 0),
    window_started_at timestamptz NOT NULL
);

CREATE INDEX identity_login_bucket_window ON identity_login_bucket (window_started_at);

CREATE TABLE identity_session (
    token_hash text PRIMARY KEY,
    facility_id uuid NOT NULL,
    user_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    FOREIGN KEY (facility_id, user_id) REFERENCES app_user (facility_id, user_id) ON DELETE CASCADE
);

CREATE INDEX identity_session_user ON identity_session (facility_id, user_id);
CREATE INDEX identity_session_expiry ON identity_session (expires_at);
CREATE INDEX identity_session_activity ON identity_session (last_seen_at);
