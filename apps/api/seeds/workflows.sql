-- Install once as a coherent snapshot. The support ticket is retained through
-- the ticket lifecycle, so rerunning the seed cannot reset progressed cases.
DO $workflows$
DECLARE
    demo facility%ROWTYPE;
    installed_ticket constant uuid := '26965742-ddb9-4db6-a302-6a969bfe9f5c';
    local_day date;
    opened timestamptz;
    opd uuid;
    self_pay uuid;
    clinician uuid;
    nurse_user uuid;
    registrar_user uuid;
    cashier uuid;
    storekeeper uuid;
    manager_user uuid;
    patient_key uuid;
    visit_key uuid;
    order_key uuid;
    invoice_key uuid;
    shift_key uuid;
    purchase_key uuid;
    medicine item%ROWTYPE;
    charge payer_price_list%ROWTYPE;
    actor record;
    scenario record;
BEGIN
    SELECT * INTO STRICT demo FROM facility WHERE code = 'DEMO';
    IF EXISTS (SELECT FROM tech_ticket WHERE ticket_id = installed_ticket AND facility_id = demo.facility_id) THEN
        RETURN;
    END IF;
    local_day := (now() AT TIME ZONE demo.timezone)::date;
    opened := greatest(now() - interval '2 hours', local_day::timestamp AT TIME ZONE demo.timezone);
    SELECT department_id INTO STRICT opd FROM department WHERE facility_id = demo.facility_id AND name = 'Outpatient';
    SELECT payer_id INTO STRICT self_pay FROM payer WHERE facility_id = demo.facility_id AND code = 'DEMO-SELF';
    SELECT * INTO STRICT medicine FROM item WHERE facility_id = demo.facility_id AND code = 'DEMO-MED';

    -- These accounts only attribute the records that precede the trainee's shift.
    FOR actor IN SELECT * FROM (VALUES
        ('doctor', 'Dr. Neema (Training)', 'Outpatient'),
        ('nurse', 'Nurse Wanjiku (Training)', 'General ward'),
        ('registrar', 'Front Desk (Training)', 'Reception'),
        ('billing', 'Cashier (Training)', 'Billing'),
        ('inventory', 'Stores (Training)', 'Stores'),
        ('manager', 'Facility Manager (Training)', 'Stores')
    ) AS staff_seed(role_code, label, department_name) LOOP
        INSERT INTO app_user (facility_id, role_id, username, password_hash, status)
        SELECT demo.facility_id, role_id, 'onedose-fixture-' || actor.role_code, '!', 'disabled'
        FROM role WHERE code = actor.role_code;

        INSERT INTO staff (facility_id, user_id, department_id, display_name, cadre)
        SELECT demo.facility_id, u.user_id, d.department_id, actor.label, actor.role_code
        FROM app_user u JOIN department d USING (facility_id)
        WHERE u.facility_id = demo.facility_id AND u.username = 'onedose-fixture-' || actor.role_code
          AND d.name = actor.department_name;
    END LOOP;
    SELECT user_id INTO clinician FROM app_user WHERE username = 'onedose-fixture-doctor';
    SELECT user_id INTO nurse_user FROM app_user WHERE username = 'onedose-fixture-nurse';
    SELECT user_id INTO registrar_user FROM app_user WHERE username = 'onedose-fixture-registrar';
    SELECT user_id INTO cashier FROM app_user WHERE username = 'onedose-fixture-billing';
    SELECT user_id INTO storekeeper FROM app_user WHERE username = 'onedose-fixture-inventory';
    SELECT user_id INTO manager_user FROM app_user WHERE username = 'onedose-fixture-manager';

    FOR scenario IN SELECT * FROM (VALUES
        ('01', 'Amina', 'Wekesa', DATE '1989-03-14', 'female', 'booking', 'waiting', NULL),
        ('02', 'Daniel', 'Omondi', DATE '1977-06-28', 'male', 'laboratory', 'in_service', 'Follow-up after a report of ongoing fatigue. Specimen collected for the training laboratory order.'),
        ('03', 'Faith', 'Kiptoo', DATE '1996-09-08', 'female', 'radiology', 'in_service', 'Persistent ankle discomfort after a fall. Imaging requested in this training case.'),
        ('04', 'Brian', 'Mutua', DATE '1992-02-19', 'male', 'pharmacy', 'done', 'Consultation completed. A simulated prescription is ready for pharmacy review.'),
        ('05', 'Grace', 'Njeri', DATE '1965-04-24', 'female', 'ward', 'in_service', 'Observation requested. Ward placement is pending.'),
        ('06', 'Unknown', 'Training Arrival', NULL::date, 'unknown', 'arrival', 'waiting', NULL)
    ) AS cases(code, first_name, last_name, dob, sex, workflow, queue_status, note) LOOP
        INSERT INTO patient (facility_id, mrn, first_name, last_name, dob, sex, identity_status, county,
            consent_data_processing, payer_id, created_at, updated_at)
        VALUES (demo.facility_id, 'DEMO-CASE-' || scenario.code, scenario.first_name, scenario.last_name,
            scenario.dob, scenario.sex, CASE WHEN scenario.dob IS NULL THEN 'temporary' ELSE 'verified' END,
            'Nairobi', scenario.dob IS NOT NULL, self_pay, opened, opened)
        RETURNING patient_id INTO patient_key;

        IF scenario.dob IS NOT NULL THEN
            INSERT INTO consent (facility_id, patient_id, purpose, status, policy_version, recorded_at, recorded_by)
            VALUES (demo.facility_id, patient_key, 'data_processing', 'granted', 'demo-training', opened, registrar_user);
        END IF;

        IF scenario.workflow = 'booking' THEN
            INSERT INTO appointment (facility_id, patient_id, department_id, start_at, end_at, created_at, updated_at)
            VALUES (demo.facility_id, patient_key, opd, (local_day + time '11:15') AT TIME ZONE demo.timezone,
                (local_day + time '11:45') AT TIME ZONE demo.timezone, opened, opened);
            CONTINUE;
        END IF;

        INSERT INTO visit (facility_id, patient_id, payer_id, visit_no, type, opened_at)
        VALUES (demo.facility_id, patient_key, self_pay, 'DEMO-VIS-' || scenario.code,
            CASE WHEN scenario.workflow = 'arrival' THEN 'emergency' ELSE 'opd' END, opened)
        RETURNING visit_id INTO visit_key;

        INSERT INTO queue_ticket (facility_id, visit_id, department_id, service_day, number, status, created_at, updated_at)
        VALUES (demo.facility_id, visit_key, opd, local_day, 'D-' || scenario.code, scenario.queue_status, opened, opened);

        IF scenario.note IS NOT NULL THEN
            INSERT INTO vital_sign (facility_id, visit_id, recorded_by_user_id, taken_at, temp_c, systolic, diastolic,
                heart_rate, resp_rate, spo2)
            VALUES (demo.facility_id, visit_key, nurse_user, opened, 36.8, 122, 78, 77, 16, 98);
            INSERT INTO encounter_note (facility_id, visit_id, author_user_id, soap, created_at, signed_at)
            VALUES (demo.facility_id, visit_key, clinician, jsonb_build_object('subjective', scenario.note,
                'objective', '', 'assessment', 'Simulated encounter for staff training.', 'plan', ''), opened, opened);
        END IF;

        IF scenario.workflow IN ('laboratory', 'radiology') THEN
            INSERT INTO order_item (facility_id, visit_id, ordered_by_user, service_id, kind, status,
                created_at, signed_at, catalogue_snapshot)
            SELECT demo.facility_id, visit_key, clinician, service_id, kind,
                CASE WHEN kind = 'lab' THEN 'collected' ELSE 'ordered' END,
                opened, opened, jsonb_build_object('id', service_id, 'code', code, 'name', name, 'kind', kind)
            FROM service_catalogue WHERE facility_id = demo.facility_id
              AND code = CASE WHEN scenario.workflow = 'laboratory' THEN 'DEMO-LAB' ELSE 'DEMO-IMG' END
            RETURNING order_id INTO STRICT order_key;

            IF scenario.workflow = 'laboratory' THEN
                INSERT INTO specimen (facility_id, order_id, label_code, type, status, collected_at, collected_by_user)
                VALUES (demo.facility_id, order_key, 'DEMO-SP-02', 'EDTA whole blood', 'collected', opened, nurse_user);
            END IF;
        ELSIF scenario.workflow = 'pharmacy' THEN
            INSERT INTO order_item (facility_id, visit_id, ordered_by_user, kind, created_at, signed_at,
                catalogue_snapshot, reviewed_allergy_ids)
            VALUES (demo.facility_id, visit_key, clinician, 'drug', opened, opened,
                jsonb_build_object('id', medicine.item_id, 'name', medicine.name, 'code', medicine.code,
                    'form', medicine.form, 'strength', medicine.strength, 'unit', medicine.unit), '{}'::uuid[])
            RETURNING order_id INTO order_key;
            INSERT INTO prescription (facility_id, order_id, item_id, dose, route, frequency, duration_days, qty)
            VALUES (demo.facility_id, order_key, medicine.item_id, '1 training tablet', 'Oral (simulation)', 'Once daily (simulation)', 3, 3);

            SELECT p.* INTO STRICT charge FROM payer_price_list p JOIN service_catalogue s USING (facility_id, service_id)
            WHERE p.facility_id = demo.facility_id AND p.payer_id = self_pay AND s.code = 'DEMO-CONSULT'
              AND p.effective_from = DATE '2025-01-01' AND p.currency = 'KES';

            INSERT INTO invoice (facility_id, invoice_no, visit_id, payer_id, currency, total, amount_patient,
                status, created_at, issued_at, created_by_user, issued_by_user)
            VALUES (demo.facility_id, 'DEMO-INV-04', visit_key, self_pay, charge.currency, charge.unit_price,
                charge.unit_price, CASE WHEN charge.unit_price > 100 THEN 'partially_paid' ELSE 'issued' END,
                opened, opened, cashier, cashier) RETURNING invoice_id INTO invoice_key;
            INSERT INTO invoice_line (facility_id, invoice_id, service_id, description, qty, unit_price, source_key, price_id)
            VALUES (demo.facility_id, invoice_key, charge.service_id, 'Outpatient consultation (training)',
                1, charge.unit_price, 'service:' || charge.service_id, charge.price_id);

            IF charge.unit_price > 100 THEN
                INSERT INTO billing_shift (facility_id, cashier_id, request_id, opening_minor, opened_at,
                    closed_at, counted_minor, expected_minor)
                VALUES (demo.facility_id, cashier, gen_random_uuid(), 0, opened, now(), 10000, 10000)
                RETURNING shift_id INTO shift_key;
                INSERT INTO payment (facility_id, invoice_id, method, amount, currency, status, paid_at,
                    command_id, receipt_no, recorded_by_user, billing_shift_id, request_fingerprint)
                VALUES (demo.facility_id, invoice_key, 'cash', 100, charge.currency, 'settled', opened,
                    gen_random_uuid(), 'DEMO-RCPT-04', cashier, shift_key, 'training-fixture');
            END IF;
        ELSIF scenario.workflow = 'ward' THEN
            INSERT INTO inpatient_request (facility_id, visit_id, requested_ward_id, requested_by_user, requested_at, reason)
            SELECT demo.facility_id, visit_key, ward_id, clinician, opened, 'Training scenario. Reserve a general ward bed for observation.'
            FROM ward WHERE facility_id = demo.facility_id AND name = 'Demo Ward';
        END IF;
    END LOOP;

    INSERT INTO purchase_order (facility_id, supplier_id, number, status, ordered_at,
        created_at, created_by_user, approved_by_user)
    SELECT demo.facility_id, supplier_id, 'DEMO-PO-01', 'ordered', opened, opened, storekeeper, manager_user
    FROM supplier WHERE facility_id = demo.facility_id AND name = 'Demo Medical Supplies'
    RETURNING po_id INTO STRICT purchase_key;
    INSERT INTO purchase_order_line (facility_id, po_id, item_id, quantity, unit_cost)
    SELECT demo.facility_id, purchase_key, item_id,
        CASE WHEN code = 'DEMO-MED' THEN 40 ELSE 100 END,
        CASE WHEN code = 'DEMO-MED' THEN 8.00 ELSE 12.50 END
    FROM item WHERE facility_id = demo.facility_id AND code IN ('DEMO-MED', 'DEMO-SUPPLY');

    INSERT INTO tech_ticket (ticket_id, facility_id, reporter_id, request_id, title, description, area, impact)
    VALUES (installed_ticket, demo.facility_id, registrar_user, gen_random_uuid(), 'Training label printer offline',
        'The reception training label printer is powered on but does not accept jobs. The backup printer is available.',
        'device', 'degraded');
END
$workflows$;
