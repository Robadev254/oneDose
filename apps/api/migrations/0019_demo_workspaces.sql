CREATE INDEX notification_facility_history ON notification (facility_id, created_at DESC, notification_id DESC);

CREATE TABLE demo_portal_snapshot (
    facility_id uuid PRIMARY KEY REFERENCES facility,
    snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object')
);
