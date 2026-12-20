UPDATE role SET permissions=permissions || '["inventory"]'::jsonb
WHERE code IN ('admin','manager') AND NOT (permissions ? 'inventory');

CREATE SEQUENCE inventory_order_number_seq;
ALTER TABLE purchase_order
    ADD COLUMN created_by_user uuid,
    ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN approved_by_user uuid,
    ADD COLUMN cancelled_by_user uuid,
    ADD COLUMN cancelled_at timestamptz,
    ADD COLUMN cancellation_reason text,
    ADD FOREIGN KEY (facility_id, created_by_user) REFERENCES app_user (facility_id,user_id),
    ADD FOREIGN KEY (facility_id, approved_by_user) REFERENCES app_user (facility_id,user_id),
    ADD FOREIGN KEY (facility_id, cancelled_by_user) REFERENCES app_user (facility_id,user_id),
    ADD CHECK (approved_by_user IS NULL OR (approved_by_user<>created_by_user AND ordered_at IS NOT NULL));
ALTER TABLE purchase_order_line ADD UNIQUE (facility_id,po_id,line_id);
CREATE INDEX purchase_order_queue ON purchase_order (facility_id,status,created_at DESC);

ALTER TABLE stock_batch
    ADD COLUMN inventory_revision integer NOT NULL DEFAULT 1 CHECK (inventory_revision>0),
    ADD COLUMN return_of_batch_id uuid,
    ADD FOREIGN KEY (facility_id,item_id,return_of_batch_id) REFERENCES stock_batch (facility_id,item_id,batch_id),
    ADD CHECK (return_of_batch_id IS NULL OR
        (return_of_batch_id<>batch_id AND status IN ('quarantined','recalled','disposed')));
CREATE FUNCTION inventory_increment_batch_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.qty_on_hand,NEW.status,NEW.expiry_date) IS DISTINCT FROM (OLD.qty_on_hand,OLD.status,OLD.expiry_date) THEN
        NEW.inventory_revision := OLD.inventory_revision + 1;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER inventory_batch_revision BEFORE UPDATE ON stock_batch
    FOR EACH ROW EXECUTE FUNCTION inventory_increment_batch_revision();

ALTER TABLE stock_movement ADD UNIQUE (facility_id,movement_id);
ALTER TABLE dispense ADD UNIQUE (facility_id,dispense_id);

CREATE TABLE inventory_goods_receipt (
    receipt_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL,
    po_id uuid NOT NULL,
    line_id uuid NOT NULL,
    batch_id uuid NOT NULL,
    movement_id uuid NOT NULL,
    quantity numeric(14,3) NOT NULL CHECK (quantity>0),
    delivery_reference text NOT NULL CHECK (char_length(btrim(delivery_reference)) BETWEEN 1 AND 100),
    received_by_user uuid NOT NULL,
    received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (facility_id,receipt_id),
    UNIQUE (facility_id,movement_id),
    FOREIGN KEY (facility_id,po_id,line_id) REFERENCES purchase_order_line (facility_id,po_id,line_id),
    FOREIGN KEY (facility_id,batch_id) REFERENCES stock_batch (facility_id,batch_id),
    FOREIGN KEY (facility_id,movement_id) REFERENCES stock_movement (facility_id,movement_id),
    FOREIGN KEY (facility_id,received_by_user) REFERENCES app_user (facility_id,user_id)
);
CREATE INDEX inventory_goods_receipt_line ON inventory_goods_receipt (facility_id,po_id,line_id);
CREATE INDEX inventory_goods_receipt_batch ON inventory_goods_receipt (facility_id,batch_id,received_at DESC);

CREATE TABLE inventory_adjustment (
    adjustment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL,
    batch_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('count','supplier_return','receipt_reversal','patient_return','dispense_reversal','disposal')),
    amount numeric(14,3) NOT NULL CHECK (amount>=0 AND (kind='count' OR amount>0)),
    baseline_quantity numeric(14,3) NOT NULL CHECK (baseline_quantity>=0),
    batch_revision integer NOT NULL CHECK (batch_revision>0),
    receipt_id uuid,
    dispense_id uuid,
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
    requested_by_user uuid NOT NULL,
    requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    decided_by_user uuid,
    decided_at timestamptz,
    decision_reason text,
    movement_id uuid,
    FOREIGN KEY (facility_id,batch_id) REFERENCES stock_batch (facility_id,batch_id),
    FOREIGN KEY (facility_id,receipt_id) REFERENCES inventory_goods_receipt (facility_id,receipt_id),
    FOREIGN KEY (facility_id,dispense_id) REFERENCES dispense (facility_id,dispense_id),
    FOREIGN KEY (facility_id,requested_by_user) REFERENCES app_user (facility_id,user_id),
    FOREIGN KEY (facility_id,decided_by_user) REFERENCES app_user (facility_id,user_id),
    FOREIGN KEY (facility_id,movement_id) REFERENCES stock_movement (facility_id,movement_id),
    CHECK ((kind IN ('receipt_reversal','supplier_return'))=(receipt_id IS NOT NULL)),
    CHECK ((kind IN ('patient_return','dispense_reversal'))=(dispense_id IS NOT NULL)),
    CHECK (decided_by_user IS DISTINCT FROM requested_by_user),
    CHECK ((status='pending' AND num_nonnulls(decided_by_user,decided_at,decision_reason)=0)
      OR (status<>'pending' AND num_nonnulls(decided_by_user,decided_at,decision_reason)=3)),
    CHECK (movement_id IS NULL OR status='approved')
);
CREATE INDEX inventory_adjustment_queue ON inventory_adjustment (facility_id,status,requested_at DESC);
CREATE INDEX inventory_adjustment_receipt ON inventory_adjustment (facility_id,receipt_id) WHERE status='approved';
CREATE INDEX inventory_adjustment_dispense ON inventory_adjustment (facility_id,dispense_id) WHERE status='approved';

CREATE TABLE inventory_batch_event (
    event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    facility_id uuid NOT NULL,
    batch_id uuid NOT NULL,
    status text NOT NULL CHECK (status IN ('quarantined','recalled','disposed')),
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
    actor_id uuid NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (facility_id,batch_id) REFERENCES stock_batch (facility_id,batch_id),
    FOREIGN KEY (facility_id,actor_id) REFERENCES app_user (facility_id,user_id)
);
CREATE INDEX inventory_batch_event_history ON inventory_batch_event (facility_id,batch_id,recorded_at DESC);

CREATE TABLE inventory_command (
    facility_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    command_id uuid NOT NULL,
    fingerprint text NOT NULL CHECK (char_length(fingerprint)=64),
    result_id uuid NOT NULL,
    PRIMARY KEY (facility_id,actor_id,command_id),
    FOREIGN KEY (facility_id,actor_id) REFERENCES app_user (facility_id,user_id)
);

CREATE FUNCTION reject_final_inventory_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Finalized inventory decisions are immutable' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER inventory_final_adjustment BEFORE UPDATE OR DELETE ON inventory_adjustment
    FOR EACH ROW WHEN (OLD.status<>'pending') EXECUTE FUNCTION reject_final_inventory_changes();
