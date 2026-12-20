INSERT INTO role (code, name, permissions) VALUES
    ('registrar', 'Receptionist', '["registration","scheduling","adt"]'),
    ('nurse', 'Nurse', '["scheduling","adt","ehr","tasks"]'),
    ('doctor', 'Doctor', '["scheduling","adt","ehr","tasks","reports"]'),
    ('pharmacist', 'Pharmacist', '["pharmacy","inventory"]'),
    ('lab', 'Lab technologist', '["lab","tasks"]'),
    ('radiology', 'Radiology', '["radiology","tasks"]'),
    ('billing', 'Billing officer', '["billing"]'),
    ('inventory', 'Store officer', '["inventory"]'),
    ('manager', 'Facility manager', '["reports","notifications","inventory"]'),
    ('admin', 'Administrator', '["admin","reports","notifications","registration","scheduling","billing","inventory"]'),
    ('patient', 'Patient', '["portal"]')
ON CONFLICT (code) DO NOTHING;

INSERT INTO facility (code, name, level, county)
VALUES ('DEMO', 'OneDose Demo Facility', 3, 'Nairobi')
ON CONFLICT (code) DO NOTHING;

INSERT INTO department (facility_id, name, type)
SELECT facility.facility_id, seed.name, seed.type
FROM facility CROSS JOIN (VALUES
    ('Reception', 'front_office'),
    ('Outpatient', 'clinical'),
    ('General ward', 'ward'),
    ('Laboratory', 'lab'),
    ('Radiology', 'radiology'),
    ('Pharmacy', 'pharmacy'),
    ('Billing', 'back_office'),
    ('Stores', 'back_office')
) AS seed(name, type)
WHERE facility.code = 'DEMO'
ON CONFLICT (facility_id, name) DO NOTHING;

INSERT INTO payer (facility_id, code, name, type)
SELECT facility_id, 'DEMO-SELF', 'Self-pay (demo)', 'self'
FROM facility WHERE code = 'DEMO'
ON CONFLICT (facility_id, code) DO NOTHING;

INSERT INTO service_catalogue (facility_id, code, name, kind)
SELECT f.facility_id, seed.code, seed.name, seed.kind
FROM facility f CROSS JOIN (VALUES
    ('DEMO-CONSULT', 'Outpatient consultation (demo)', 'consultation'),
    ('DEMO-LAB', 'Training laboratory test (demo)', 'lab'),
    ('DEMO-IMG', 'Training imaging exam (demo)', 'imaging'),
    ('DEMO-PROC', 'Training procedure (demo)', 'procedure')
) AS seed(code, name, kind)
WHERE f.code = 'DEMO'
ON CONFLICT (facility_id, code) DO NOTHING;

INSERT INTO item (facility_id, code, name, category, unit, form)
SELECT facility_id, 'DEMO-MED', 'Training medication (demo)', 'drug', 'tablet', 'Tablet'
FROM facility WHERE code = 'DEMO'
ON CONFLICT (facility_id, code) DO NOTHING;

WITH received AS (
    INSERT INTO stock_batch (facility_id, item_id, batch_no, expiry_date, qty_on_hand)
    SELECT i.facility_id, i.item_id, seed.batch_no, (now() AT TIME ZONE f.timezone)::date + seed.expiry_days, seed.quantity
    FROM item i JOIN facility f USING (facility_id)
    CROSS JOIN (VALUES ('DEMO-LOT-A', 90, 25), ('DEMO-LOT-B', 180, 60)) AS seed(batch_no, expiry_days, quantity)
    WHERE f.code = 'DEMO' AND i.code = 'DEMO-MED'
    ON CONFLICT (facility_id, item_id, batch_no) DO NOTHING
    RETURNING facility_id, batch_id, batch_no, qty_on_hand
)
INSERT INTO stock_movement (facility_id, batch_id, quantity_delta, type, reference)
SELECT facility_id, batch_id, qty_on_hand, 'receipt', 'seed:' || batch_no FROM received;

INSERT INTO payer_price_list (facility_id, payer_id, service_id, effective_from, unit_price)
SELECT p.facility_id, p.payer_id, s.service_id, DATE '2025-01-01', 500.00
FROM payer p JOIN service_catalogue s USING (facility_id) JOIN facility f USING (facility_id)
WHERE f.code = 'DEMO' AND p.code = 'DEMO-SELF' AND s.code = 'DEMO-CONSULT'
ON CONFLICT (facility_id, payer_id, service_id, currency, effective_from) DO NOTHING;

INSERT INTO ward (facility_id, department_id, name)
SELECT d.facility_id, d.department_id, 'Demo Ward'
FROM department d JOIN facility f USING (facility_id)
WHERE f.code = 'DEMO' AND d.name = 'General ward'
ON CONFLICT (facility_id, name) DO NOTHING;

INSERT INTO bed (facility_id, ward_id, code)
SELECT w.facility_id, w.ward_id, seed.code
FROM ward w JOIN facility f USING (facility_id) CROSS JOIN (VALUES ('D01'), ('D02')) AS seed(code)
WHERE f.code = 'DEMO' AND w.name = 'Demo Ward'
ON CONFLICT (facility_id, ward_id, code) DO NOTHING;

INSERT INTO patient (facility_id, mrn, first_name, last_name, dob, sex)
SELECT facility_id, 'DEMO-0001', 'Example', 'Patient', DATE '1990-01-01', 'unknown'
FROM facility WHERE code = 'DEMO'
ON CONFLICT (facility_id, mrn) DO NOTHING;

INSERT INTO lab_analyte (facility_id, code, name, unit)
SELECT facility_id, 'DEMO-OBS', 'Training observation (demo)', 'demo units'
FROM facility WHERE code = 'DEMO'
ON CONFLICT (facility_id, code) DO NOTHING;

INSERT INTO ward (facility_id, department_id, name)
SELECT w.facility_id,w.department_id,'Demo Step-down Ward' FROM ward w JOIN facility f USING (facility_id)
WHERE f.code='DEMO' AND w.name='Demo Ward'
ON CONFLICT (facility_id, name) DO NOTHING;

INSERT INTO bed (facility_id, ward_id, code)
SELECT w.facility_id,w.ward_id,seed.code
FROM ward w JOIN facility f USING (facility_id) CROSS JOIN (VALUES ('S01'),('S02')) AS seed(code)
WHERE f.code='DEMO' AND w.name='Demo Step-down Ward'
ON CONFLICT (facility_id, ward_id, code) DO NOTHING;

INSERT INTO supplier (facility_id,name)
SELECT facility_id,'Demo Medical Supplies' FROM facility WHERE code='DEMO' ON CONFLICT (facility_id,name) DO NOTHING;

INSERT INTO item (facility_id,code,name,category,unit,reorder_level)
SELECT facility_id,'DEMO-SUPPLY','Training supply (demo)','consumable','each',10 FROM facility WHERE code='DEMO'
ON CONFLICT (facility_id,code) DO NOTHING;
