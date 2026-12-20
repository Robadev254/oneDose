ALTER TABLE order_item
    ALTER COLUMN ordered_by DROP NOT NULL,
    ADD COLUMN ordered_by_user uuid,
    ADD COLUMN signed_at timestamptz,
    ADD COLUMN catalogue_snapshot jsonb,
    ADD COLUMN reviewed_allergy_ids uuid[],
    ADD COLUMN request_id uuid,
    ADD COLUMN request_fingerprint text,
    ADD COLUMN cancelled_at timestamptz,
    ADD COLUMN cancelled_by_user uuid,
    ADD COLUMN cancellation_reason text,
    ADD CONSTRAINT order_item_author_user_fk
        FOREIGN KEY (facility_id, ordered_by_user) REFERENCES app_user (facility_id, user_id),
    ADD CONSTRAINT order_item_cancel_user_fk
        FOREIGN KEY (facility_id, cancelled_by_user) REFERENCES app_user (facility_id, user_id),
    ADD CONSTRAINT order_item_has_author CHECK (ordered_by IS NOT NULL OR ordered_by_user IS NOT NULL),
    ADD CONSTRAINT order_item_signature CHECK (
        signed_at IS NULL OR (ordered_by_user IS NOT NULL
            AND catalogue_snapshot IS NOT NULL AND signed_at >= created_at)
    ),
    ADD CONSTRAINT order_item_allergy_review CHECK (
        signed_at IS NULL OR (kind = 'drug') = (reviewed_allergy_ids IS NOT NULL)
    ),
    ADD CONSTRAINT order_item_request_fingerprint CHECK (
        (request_id IS NULL AND request_fingerprint IS NULL)
        OR (request_id IS NOT NULL AND request_fingerprint IS NOT NULL AND ordered_by_user IS NOT NULL)
    ),
    ADD CONSTRAINT order_item_cancellation CHECK (
        (cancelled_at IS NULL AND cancelled_by_user IS NULL AND cancellation_reason IS NULL)
        OR (status = 'cancelled' AND cancelled_at IS NOT NULL AND cancelled_by_user IS NOT NULL
            AND cancellation_reason IS NOT NULL AND char_length(btrim(cancellation_reason)) BETWEEN 1 AND 500)
    );

CREATE UNIQUE INDEX order_item_sign_request_once
    ON order_item (facility_id, ordered_by_user, request_id)
    WHERE request_id IS NOT NULL;
