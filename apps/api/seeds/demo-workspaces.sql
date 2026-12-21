-- Add these scenarios to existing training installs without resetting prior cases.
DO $demo_workspaces$
DECLARE
    demo facility%ROWTYPE;
    local_day date;
    started timestamptz := now() - interval '90 minutes';
    follow_up timestamptz;
    clinician uuid;
    nurse_user uuid;
    registrar_user uuid;
    storekeeper uuid;
    manager_user uuid;
    lab_author uuid;
    lab_reviewer uuid;
    support_user uuid;
    patient_key uuid;
    visit_key uuid;
    ward_key uuid;
    bed_key uuid;
    request_key uuid;
    admission_key uuid;
    task_key uuid;
    order_key uuid;
    specimen_key uuid;
    result_key uuid;
    ticket_key uuid;
    purchase_key uuid;
    line_key uuid;
    batch_key uuid;
    movement_key uuid;
    item_key uuid;
BEGIN
    SELECT * INTO STRICT demo FROM facility WHERE code='DEMO';
    IF EXISTS (SELECT FROM demo_portal_snapshot WHERE facility_id=demo.facility_id) THEN
        RETURN;
    END IF;
    local_day := (now() AT TIME ZONE demo.timezone)::date;
    follow_up := (local_day + 4 + time '10:30') AT TIME ZONE demo.timezone;

    SELECT user_id INTO STRICT clinician FROM app_user WHERE facility_id=demo.facility_id AND username='onedose-fixture-doctor';
    SELECT user_id INTO STRICT nurse_user FROM app_user WHERE facility_id=demo.facility_id AND username='onedose-fixture-nurse';
    SELECT user_id INTO STRICT registrar_user FROM app_user WHERE facility_id=demo.facility_id AND username='onedose-fixture-registrar';
    SELECT user_id INTO STRICT storekeeper FROM app_user WHERE facility_id=demo.facility_id AND username='onedose-fixture-inventory';
    SELECT user_id INTO STRICT manager_user FROM app_user WHERE facility_id=demo.facility_id AND username='onedose-fixture-manager';

    INSERT INTO app_user (facility_id, role_id, username, password_hash, status)
    SELECT demo.facility_id, r.role_id, a.username, '!', 'disabled'
    FROM (VALUES ('lab', 'onedose-fixture-lab-author'), ('lab', 'onedose-fixture-lab-reviewer'),
                 ('tech', 'onedose-fixture-support')) a(role_code, username)
    JOIN role r ON r.code=a.role_code;
    SELECT user_id INTO STRICT lab_author FROM app_user WHERE username='onedose-fixture-lab-author';
    SELECT user_id INTO STRICT lab_reviewer FROM app_user WHERE username='onedose-fixture-lab-reviewer';
    SELECT user_id INTO STRICT support_user FROM app_user WHERE username='onedose-fixture-support';

    INSERT INTO patient (facility_id, mrn, first_name, last_name, dob, sex, identity_status, county,
        consent_data_processing, payer_id, created_at, updated_at)
    SELECT demo.facility_id, 'DEMO-CASE-07', 'Maya', 'Achieng', DATE '1986-11-16', 'female', 'verified', 'Nairobi',
        true, payer_id, started, started FROM payer WHERE facility_id=demo.facility_id AND code='DEMO-SELF'
    RETURNING patient_id INTO STRICT patient_key;
    INSERT INTO consent (facility_id, patient_id, purpose, status, policy_version, recorded_at, recorded_by)
    VALUES (demo.facility_id, patient_key, 'data_processing', 'granted', 'demo-training', started, registrar_user);
    INSERT INTO appointment (facility_id, patient_id, department_id, start_at, end_at, created_at, updated_at)
    SELECT demo.facility_id, patient_key, department_id, follow_up, follow_up + interval '30 minutes', started, started
    FROM department WHERE facility_id=demo.facility_id AND name='Outpatient';
    INSERT INTO visit (facility_id, patient_id, payer_id, visit_no, type, opened_at)
    SELECT facility_id, patient_id, payer_id, 'DEMO-VIS-07', 'ipd', started FROM patient WHERE patient_id=patient_key
    RETURNING visit_id INTO STRICT visit_key;

    SELECT ward_id INTO STRICT ward_key FROM ward WHERE facility_id=demo.facility_id AND name='Demo Ward';
    INSERT INTO bed (facility_id, ward_id, code, status)
    VALUES (demo.facility_id, ward_key, 'DEMO-OBS-01', 'occupied') RETURNING bed_id INTO bed_key;
    INSERT INTO inpatient_request (facility_id, visit_id, requested_ward_id, requested_by_user, requested_at, reason,
        status, bed_id, reserved_by_user, reserved_at)
    VALUES (demo.facility_id, visit_key, ward_key, clinician, started, 'Fictional ward observation for training.',
        'admitted', bed_key, registrar_user, started + interval '5 minutes') RETURNING request_id INTO request_key;
    INSERT INTO admission (facility_id, visit_id, bed_id, admitted_at, request_id, admitted_by_user, responsible_user_id)
    VALUES (demo.facility_id, visit_key, bed_key, started + interval '10 minutes', request_key, nurse_user, nurse_user)
    RETURNING admission_id INTO admission_key;
    INSERT INTO task (facility_id, type, title, due_at, status, priority_score, admission_id, created_by_user,
        assigned_to_user, created_at, started_at, completed_at, revision)
    VALUES (demo.facility_id, 'inpatient_care', 'Review training handoff checklist', started + interval '45 minutes',
        'done', 2, admission_key, clinician, nurse_user, started + interval '10 minutes',
        started + interval '20 minutes', started + interval '30 minutes', 3)
    RETURNING task_id INTO task_key;
    INSERT INTO inpatient_task_event (facility_id, task_id, actor_id, action, to_user_id, recorded_at)
    VALUES (demo.facility_id, task_key, clinician, 'created', nurse_user, started + interval '10 minutes'),
           (demo.facility_id, task_key, nurse_user, 'started', NULL, started + interval '20 minutes'),
           (demo.facility_id, task_key, nurse_user, 'completed', NULL, started + interval '30 minutes');
    INSERT INTO audit_log (facility_id, user_id, patient_id, action, entity, entity_id, at)
    VALUES (demo.facility_id, nurse_user, patient_key, 'inpatient.admission_received', 'admission', admission_key,
        started + interval '10 minutes');

    INSERT INTO order_item (facility_id, visit_id, ordered_by_user, service_id, kind, status, created_at, signed_at, catalogue_snapshot)
    SELECT demo.facility_id, visit_key, clinician, service_id, kind, 'verified', started, started,
        jsonb_build_object('id', service_id, 'code', code, 'name', name, 'kind', kind)
    FROM service_catalogue WHERE facility_id=demo.facility_id AND code='DEMO-LAB'
    RETURNING order_id INTO STRICT order_key;
    INSERT INTO specimen (facility_id, order_id, label_code, type, status, collected_at, collected_by_user, received_at, received_by_user)
    VALUES (demo.facility_id, order_key, 'DEMO-SP-07', 'Training specimen', 'received',
        started + interval '15 minutes', nurse_user, started + interval '25 minutes', lab_author)
    RETURNING specimen_id INTO specimen_key;
    INSERT INTO lab_result (facility_id, order_id, specimen_id, analyte_id, value, unit, flag,
        entered_by_user, entered_at, verified_by_user, verified_at)
    SELECT demo.facility_id, order_key, specimen_key, analyte_id, '12', unit, 'N',
        lab_author, started + interval '35 minutes', lab_reviewer, started + interval '50 minutes'
    FROM lab_analyte WHERE facility_id=demo.facility_id AND code='DEMO-OBS'
    RETURNING result_id INTO STRICT result_key;
    INSERT INTO diagnostic_result_review (facility_id, lab_result_id, acknowledged_at, acknowledged_by_user)
    VALUES (demo.facility_id, result_key, started + interval '65 minutes', clinician);

    SELECT item_id INTO STRICT item_key FROM item WHERE facility_id=demo.facility_id AND code='DEMO-SUPPLY';
    INSERT INTO purchase_order (facility_id, supplier_id, number, status, ordered_at, created_at, created_by_user, approved_by_user)
    SELECT demo.facility_id, supplier_id, 'DEMO-PO-02', 'received', started, started - interval '1 day', storekeeper, manager_user
    FROM supplier WHERE facility_id=demo.facility_id AND name='Demo Medical Supplies'
    RETURNING po_id INTO STRICT purchase_key;
    INSERT INTO purchase_order_line (facility_id, po_id, item_id, quantity, unit_cost)
    VALUES (demo.facility_id, purchase_key, item_key, 24, 12.50) RETURNING line_id INTO line_key;
    INSERT INTO stock_batch (facility_id, item_id, batch_no, expiry_date, qty_on_hand)
    VALUES (demo.facility_id, item_key, 'DEMO-SUPPLY-01', local_day + 120, 24) RETURNING batch_id INTO batch_key;
    INSERT INTO stock_movement (facility_id, batch_id, quantity_delta, type, reference, recorded_by_user)
    VALUES (demo.facility_id, batch_key, 24, 'receipt', 'DEMO-GRN-02', storekeeper) RETURNING movement_id INTO movement_key;
    INSERT INTO inventory_goods_receipt (facility_id, po_id, line_id, batch_id, movement_id, quantity, delivery_reference, received_by_user)
    VALUES (demo.facility_id, purchase_key, line_key, batch_key, movement_key, 24, 'DEMO-GRN-02', storekeeper);

    INSERT INTO tech_ticket (facility_id, reporter_id, assignee_id, request_id, title, description, area, impact,
        status, revision, created_at, updated_at)
    VALUES (demo.facility_id, registrar_user, support_user, gen_random_uuid(), 'Training workstation connection restored',
        'A fictional reception workstation lost its connection during practice.', 'network', 'routine',
        'closed', 4, started, started + interval '30 minutes') RETURNING ticket_id INTO ticket_key;
    INSERT INTO tech_ticket_event (facility_id, ticket_id, actor_id, command_id, revision, action, message, recorded_at)
    VALUES (demo.facility_id, ticket_key, support_user, gen_random_uuid(), 2, 'claim', NULL, started + interval '5 minutes'),
           (demo.facility_id, ticket_key, support_user, gen_random_uuid(), 3, 'resolve', 'Reconnected the training workstation.',
              started + interval '15 minutes'),
           (demo.facility_id, ticket_key, registrar_user, gen_random_uuid(), 4, 'close', NULL, started + interval '30 minutes');

    INSERT INTO notification (facility_id, channel, template_key, status, created_at)
    VALUES (demo.facility_id, 'sms', 'Training appointment reminder', 'queued', now()),
           (demo.facility_id, 'in_app', 'Training result available', 'sent', started + interval '50 minutes'),
           (demo.facility_id, 'email', 'Training invoice reminder', 'failed', started + interval '25 minutes'),
           (demo.facility_id, 'sms', 'Training booking update', 'cancelled', started);

    -- This is an isolated fictional portal snapshot. Staff chart edits never populate it.
    INSERT INTO demo_portal_snapshot (facility_id, snapshot) VALUES (demo.facility_id, jsonb_build_object(
        'patient', jsonb_build_object('name', 'Maya Achieng', 'reference', 'DEMO-CASE-07', 'email', 'maya@example.invalid'),
        'appointments', jsonb_build_array(jsonb_build_object(
            'department', 'Outpatient follow-up', 'startsAt', follow_up, 'status', 'Booked')),
        'results', jsonb_build_array(jsonb_build_object(
            'title', 'Training laboratory result', 'releasedAt', started + interval '50 minutes',
            'summary', 'Fictional observation for training. Recorded value: 12 demo units.')),
        'invoices', jsonb_build_array(jsonb_build_object(
            'reference', 'DEMO-PORTAL-INV-07', 'status', 'Partially paid', 'currency', 'KES', 'total', 800, 'paid', 500))
    ));
END
$demo_workspaces$;
