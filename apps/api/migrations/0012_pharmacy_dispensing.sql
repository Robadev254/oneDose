ALTER TABLE dispense
    ALTER COLUMN dispensed_by DROP NOT NULL,
    ADD COLUMN dispensed_by_user uuid,
    ADD COLUMN request_fingerprint text,
    ADD COLUMN remaining_after numeric(14,3),
    ADD CONSTRAINT dispense_user_author_fk
        FOREIGN KEY (facility_id, dispensed_by_user) REFERENCES app_user (facility_id, user_id),
    ADD CONSTRAINT dispense_author_present CHECK (num_nonnulls(dispensed_by, dispensed_by_user) >= 1),
    ADD CONSTRAINT dispense_command_details CHECK (
        (request_fingerprint IS NULL AND remaining_after IS NULL)
        OR (request_fingerprint IS NOT NULL AND request_fingerprint ~ '^[0-9a-f]{64}$'
            AND remaining_after IS NOT NULL AND remaining_after >= 0 AND dispensed_by_user IS NOT NULL)
    );

CREATE INDEX dispense_prescription_history
    ON dispense (facility_id, rx_id, dispensed_at DESC, dispense_id);

ALTER TABLE stock_movement
    ADD COLUMN recorded_by_user uuid,
    ADD COLUMN receipt_command_id uuid,
    ADD COLUMN receipt_command_fingerprint text,
    ADD CONSTRAINT stock_movement_user_author_fk
        FOREIGN KEY (facility_id, recorded_by_user) REFERENCES app_user (facility_id, user_id),
    ADD CONSTRAINT stock_movement_receipt_command CHECK (
        (receipt_command_id IS NULL AND receipt_command_fingerprint IS NULL)
        OR (type = 'receipt' AND receipt_command_id IS NOT NULL AND receipt_command_fingerprint IS NOT NULL
            AND receipt_command_fingerprint ~ '^[0-9a-f]{64}$' AND recorded_by_user IS NOT NULL AND quantity_delta > 0)
    );

CREATE UNIQUE INDEX stock_movement_receipt_command_once
    ON stock_movement (facility_id, receipt_command_id) WHERE receipt_command_id IS NOT NULL;

CREATE INDEX stock_movement_batch_history
    ON stock_movement (facility_id, batch_id, recorded_at DESC, movement_id);
