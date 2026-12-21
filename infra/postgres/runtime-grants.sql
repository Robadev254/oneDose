\set ON_ERROR_STOP on

-- Run as the schema owner with -v runtime_role=onedose_api.
BEGIN;

GRANT USAGE ON SCHEMA public TO :"runtime_role";
GRANT SELECT ON schema_migration, facility, department, role, app_user, staff, payer, service_catalogue,
    patient, next_of_kin, consent, appointment, visit, queue_ticket, scheduling_queue_counter,
    identity_session, identity_login_attempt,
    encounter_note, vital_sign, allergy, allergy_status_change, order_item, lab_analyte,
    specimen, lab_result, imaging_study, imaging_report, released_diagnostic_version, diagnostic_result_review,
    item, prescription, dispense, medication_administration, stock_batch, stock_movement,
    audit_log, pharmacy_review_event, payer_price_list, invoice, invoice_line, payment, billing_shift, billing_credit, tech_ticket, tech_ticket_event,
    ward, bed, admission, bed_transfer, inpatient_request, inpatient_transfer, inpatient_handoff,
    inpatient_discharge, task, inpatient_task_event, inpatient_command, inpatient_custody_claim,
    supplier, purchase_order, purchase_order_line, inventory_goods_receipt, inventory_adjustment, inventory_batch_event, inventory_command,
    notification, demo_portal_snapshot TO :"runtime_role";

GRANT INSERT, UPDATE ON app_user, identity_session, identity_login_attempt,
    patient, next_of_kin, appointment, visit, queue_ticket, scheduling_queue_counter, encounter_note, allergy,
    order_item, prescription, stock_batch, invoice, invoice_line, billing_shift, billing_credit TO :"runtime_role";
GRANT INSERT ON consent, vital_sign, allergy_status_change, dispense, stock_movement, audit_log,
    pharmacy_review_event, payer_price_list, payment, diagnostic_result_review, specimen, lab_result, imaging_study, imaging_report TO :"runtime_role";
GRANT INSERT ON tech_ticket, tech_ticket_event TO :"runtime_role";
GRANT UPDATE (assignee_id, status, revision, updated_at) ON tech_ticket TO :"runtime_role";
GRANT INSERT ON admission, bed_transfer, inpatient_request, inpatient_transfer, inpatient_handoff,
    inpatient_discharge, task, inpatient_task_event, inpatient_command, inpatient_custody_claim TO :"runtime_role";
GRANT UPDATE (status, revision) ON bed TO :"runtime_role";
GRANT UPDATE (bed_id, responsible_user_id, discharged_at, discharge_summary, departed_by_user, departure_note)
    ON admission TO :"runtime_role";
GRANT UPDATE (status, bed_id, reserved_by_user, reserved_at, cancelled_by_user, cancelled_at, cancellation_reason)
    ON inpatient_request TO :"runtime_role";
GRANT UPDATE (status, decided_at, decided_by_user, decision_note) ON inpatient_transfer, inpatient_handoff TO :"runtime_role";
GRANT UPDATE (status, ended_at, ended_by_user, withdrawal_reason) ON inpatient_discharge TO :"runtime_role";
GRANT UPDATE (status, started_at, completed_at, assigned_to_user, revision) ON task TO :"runtime_role";
GRANT INSERT ON supplier,purchase_order,purchase_order_line,inventory_goods_receipt,inventory_adjustment,
    inventory_batch_event,inventory_command TO :"runtime_role";
GRANT UPDATE (status, ordered_at, approved_by_user, cancelled_by_user, cancelled_at, cancellation_reason)
    ON purchase_order TO :"runtime_role";
GRANT UPDATE (status, decided_by_user, decided_at, decision_reason, movement_id) ON inventory_adjustment TO :"runtime_role";
GRANT DELETE ON identity_session, identity_login_attempt, encounter_note, invoice_line TO :"runtime_role";
GRANT SELECT, INSERT, DELETE ON identity_password_reset TO :"runtime_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON identity_rate_bucket TO :"runtime_role";
REVOKE UPDATE ON specimen, lab_result, imaging_study, imaging_report, diagnostic_result_review FROM :"runtime_role";
REVOKE UPDATE (specimen_id) ON specimen FROM :"runtime_role";
REVOKE UPDATE (study_id) ON imaging_study FROM :"runtime_role";
GRANT UPDATE (type, status, collected_at, collected_by_user, received_at, received_by_user,
    rejected_at, rejected_by_user, rejection_reason) ON specimen TO :"runtime_role";
GRANT UPDATE (value, flag, amendment_reason, draft_revision, verified_at, verified_by_user)
    ON lab_result TO :"runtime_role";
GRANT UPDATE (status, modality, scheduled_at, scheduled_by_user, study_uid, performed_at, performed_by_user)
    ON imaging_study TO :"runtime_role";
GRANT UPDATE (findings, impression, critical, amendment_reason, draft_revision, authored_by_user, signed_at, signed_by_user)
    ON imaging_report TO :"runtime_role";
GRANT UPDATE (closed_at, closed_by_user, outcome) ON diagnostic_result_review TO :"runtime_role";
GRANT UPDATE (name, timezone, updated_at) ON facility TO :"runtime_role";

-- PostgreSQL requires UPDATE on a column to take row locks on reference tables.
GRANT UPDATE (department_id) ON department TO :"runtime_role";
GRANT UPDATE (payer_id) ON payer TO :"runtime_role";
GRANT UPDATE (service_id) ON service_catalogue TO :"runtime_role";
GRANT UPDATE (item_id) ON item TO :"runtime_role";
GRANT USAGE ON SEQUENCE patient_mrn_seq, scheduling_visit_seq, billing_invoice_seq, billing_receipt_seq, tech_ticket_number_seq, inventory_order_number_seq TO :"runtime_role";
COMMIT;
