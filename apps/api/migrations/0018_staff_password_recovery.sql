ALTER TABLE app_user
    ADD COLUMN recovery_email citext,
    ADD COLUMN password_reset_required boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX app_user_recovery_email_unique
    ON app_user (recovery_email) WHERE recovery_email IS NOT NULL AND deleted_at IS NULL;

-- Preserve administrator locks. Convert only locks created by the old sign-in policy.
UPDATE app_user u SET status='active', password_reset_required=(a.blocked_until > now())
FROM identity_login_attempt a
WHERE u.username=a.username::citext AND u.status='locked' AND a.blocked_until IS NOT NULL AND u.deleted_at IS NULL;

DELETE FROM identity_login_attempt
WHERE blocked_until IS NOT NULL OR window_started_at <= now() - interval '15 minutes';

UPDATE app_user u SET password_reset_required=true
FROM identity_login_attempt a
WHERE u.username=a.username::citext AND u.status='active' AND u.deleted_at IS NULL AND a.failure_count>=3;

DELETE FROM identity_session s USING app_user u
WHERE s.user_id=u.user_id AND s.facility_id=u.facility_id AND u.password_reset_required;

ALTER TABLE identity_login_attempt DROP COLUMN blocked_until;

CREATE TABLE identity_password_reset (
    token_hash text PRIMARY KEY,
    facility_id uuid NOT NULL,
    user_id uuid NOT NULL,
    expires_at timestamptz NOT NULL,
    FOREIGN KEY (facility_id,user_id) REFERENCES app_user (facility_id,user_id) ON DELETE CASCADE
);
CREATE INDEX identity_password_reset_user ON identity_password_reset (facility_id,user_id);
CREATE INDEX identity_password_reset_expiry ON identity_password_reset (expires_at);

CREATE TABLE identity_rate_bucket (
    bucket_key text PRIMARY KEY,
    attempts integer NOT NULL CHECK (attempts > 0),
    expires_at timestamptz NOT NULL
);
CREATE INDEX identity_rate_bucket_expiry ON identity_rate_bucket (expires_at);

INSERT INTO identity_rate_bucket (bucket_key,attempts,expires_at)
SELECT 'login-client:' || encode(digest(client_key,'sha256'),'hex'),attempts,window_started_at+interval '1 minute'
FROM identity_login_bucket WHERE window_started_at+interval '1 minute'>now() AND attempts>0;
DROP TABLE identity_login_bucket;
