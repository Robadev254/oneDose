ALTER TABLE app_user
    ADD COLUMN deleted_at timestamptz,
    ALTER COLUMN password_hash DROP NOT NULL,
    ADD CONSTRAINT app_user_deletion_state CHECK (
        (deleted_at IS NULL AND password_hash IS NOT NULL)
        OR (deleted_at IS NOT NULL AND status = 'disabled' AND password_hash IS NULL AND mfa_secret_ciphertext IS NULL)
    );
