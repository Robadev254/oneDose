import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { authCookie, createHttpTestHarness, expectStatus } from "./http-test-harness.mjs";

const harness = createHttpTestHarness("inventory");
const password = "Inventory-test-only-8053!";
const staff = {};
const command = (fields) => ({ ...fields, commandId: randomUUID() });
const domains = { store:"inventory", pharmacist:"pharmacist", manager:"manager", admin:"admin", doctor:"doctor", colleague:"inventory", foreign:"manager" };
let db, supply, drug, supplier, order, supplyLine, drugLine, supplyReceipt, supplyBatch, drugBatch, rx, fixturePatient;
function http(method, path, actor, body, override={}) {
  return harness.request(method,path,{cookie:staff[actor]?.cookie,body,...override});
}
function inv(method,path,actor,body,override={}) {
  return http(method,`inventory/${path}`,actor,body,override);
}
const get = (path, actor="store") => inv("GET",path,actor).then((r)=>expectStatus(r,200));
const post = (path, actor, fields) => inv("POST",path,actor,command(fields));
async function batch(id) { return get(`batches/${id}`); }
async function request(id, actor, kind, amount, source) {
  const { batch: current } = await batch(id);
  return post(`batches/${id}/adjustments`,actor,{kind,amount,revision:current.revision,reason:"Synthetic stock record",source});
}
const approve = (id) => post(`adjustments/${id}/decision`,"manager",{decision:"approved",reason:"Fixture independently reviewed"});

before(async () => {
  db=await harness.start({overrides:{REGISTRATION_DATA_KEY:randomBytes(32).toString("hex")},fixtures:async (db)=>{
    const { hashPassword }=await import("../dist/modules/identity/password.js");
    await db.query("INSERT INTO facility(code,name) VALUES ('INV-OTHER','Other inventory facility')");
    const people=Object.entries(domains).map(([name,role])=>({name,role,facility:name==="foreign"?"INV-OTHER":"DEMO"}));
    await db.query(`INSERT INTO app_user(facility_id,role_id,username,password_hash)
      SELECT f.facility_id,r.role_id,'inventory_test_'||x.name,$2
      FROM jsonb_to_recordset($1::jsonb) AS x(name text,role text,facility text)
      JOIN facility f ON f.code=x.facility JOIN role r ON r.code=x.role`,[JSON.stringify(people),await hashPassword(password)]);
  }});
  for (const actor of Object.keys(domains)) {
    const response=await http("POST","auth/login",undefined,{username:`inventory_test_${actor}`,password});
    staff[actor]={user:expectStatus(response,200),cookie:authCookie(response)};
  }
  const { items,suppliers }=await get("catalogue");
  supply=items.find(({code})=>code==="DEMO-SUPPLY");
  drug=items.find(({code})=>code==="DEMO-MED");
  supplier=suppliers.find(({name})=>name==="Demo Medical Supplies");
});
after(()=>harness.stop());

test("inventory and reports enforce roles, facility, session and mutation guards", async ()=>{
  expectStatus(await inv("GET","catalogue"),401);
  expectStatus(await inv("GET","catalogue","doctor"),403);
  expectStatus(await inv("POST","suppliers","store",command({name:"Denied receipt"}),{marker:false}),403);
  expectStatus(await http("GET","reports/summary?scope=finance&from=2026-01-01&to=2026-01-02","doctor"),403);
  expectStatus(await http("GET","reports/summary?scope=operations&from=2026-01-01&to=2026-12-31","manager"),400);
  assert.equal((await get("catalogue","foreign")).suppliers.length,0);
});

test("a store officer adds a supplier, drafts a multi-line order, and an independent manager approves it",async ()=>{
  const name="Synthetic regional supplier";
  const add=command({name});
  const created=expectStatus(await inv("POST","suppliers","store",add),201);
  assert.deepEqual(expectStatus(await inv("POST","suppliers","store",add),201),created);
  const draft=command({supplier:supplier.id,lines:[
    {itemId:supply.id,quantity:"10",unitCost:"13.25"},
    {itemId:drug.id,quantity:"5",unitCost:"5.10"},
  ]});
  order=expectStatus(await inv("POST","orders","store",draft),201).id;
  assert.equal(expectStatus(await inv("POST","orders","store",draft),201).id,order);
  expectStatus(await inv("POST","orders","store",{...draft,supplier:created.id}),409);
  expectStatus(await inv("GET",`orders/${order}`,"foreign"),404);
  expectStatus(await post(`orders/${order}/decision`,"store",{action:"approve"}),403);
  expectStatus(await post(`orders/${order}/decision`,"manager",{action:"approve"}),201);
  const detail=await get(`orders/${order}`);
  assert.equal(detail.order.status,"ordered");
  supplyLine=detail.lines.find(({code})=>code===supply.code);
  drugLine=detail.lines.find(({code})=>code===drug.code);
});

test("partial receipts post once with stock, concurrent overreceipts stop, and the final line completes the order",async ()=>{
  const partial=command({lineId:supplyLine.id,batchNo:"SUPPLY-FIXTURE",quantity:"6",reference:"Training delivery one"});
  supplyReceipt=expectStatus(await inv("POST",`orders/${order}/receipts`,"store",partial),201).id;
  assert.equal(expectStatus(await inv("POST",`orders/${order}/receipts`,"store",partial),201).id,supplyReceipt);
  assert.equal((await get(`orders/${order}`)).order.status,"part_received");
  const extra={...partial,quantity:"4",reference:"Training delivery two"};
  const race=await Promise.all(["store","colleague"].map((actor)=>post(`orders/${order}/receipts`,actor,extra)));
  assert.deepEqual(race.map(({status})=>status).sort(),[201,409]);
  const drugFields={lineId:drugLine.id,batchNo:"DRUG-FIXTURE",quantity:"5",reference:"Training medication delivery"};
  expectStatus(await post(`orders/${order}/receipts`,"store",drugFields),409);
  expectStatus(await post(`orders/${order}/receipts`,"store",{...drugFields,expiry:"2020-02-29"}),409);
  const expiry=`${new Date().getUTCFullYear()+3}-06-21`;
  expectStatus(await post(`orders/${order}/receipts`,"store",{...drugFields,expiry}),201);
  const detail=await get(`orders/${order}`);
  assert.equal(detail.order.status,"received");
  assert.equal(detail.receipts.length,3);
  supplyBatch=detail.receipts.find((r)=>r.batchNo==="SUPPLY-FIXTURE").batchId;
  drugBatch=detail.receipts.find((r)=>r.batchNo==="DRUG-FIXTURE").batchId;
  assert.equal(Number((await batch(supplyBatch)).ledgerQuantity),10);
});

test("counts require independent approval and a changed stock revision forces a recount",async ()=>{
  const older=expectStatus(await request(supplyBatch,"store","count","7"),201).id;
  const newer=expectStatus(await request(supplyBatch,"colleague","count","9.500"),201).id;
  expectStatus(await post(`adjustments/${older}/decision`,"store",{decision:"approved",reason:"Own approval"}),403);
  expectStatus(await approve(newer),201);
  expectStatus(await approve(older),409);
  expectStatus(await post(`adjustments/${older}/decision`,"manager",{decision:"rejected",reason:"Stale physical count"}),201);
  const detail=await batch(supplyBatch);
  assert.equal(Number(detail.batch.quantity),9.5);
  assert.equal(Number(detail.ledgerQuantity),9.5);
  assert.ok(detail.history.some(({quantity})=>Number(quantity)===-0.5));
});

test("supplier returns and receipt reversals share the source cap, while only a reversal reopens the balance",async ()=>{
  const supplierReturn=expectStatus(await request(supplyBatch,"store","supplier_return","2",supplyReceipt),201).id;
  expectStatus(await approve(supplierReturn),201);
  assert.equal((await get(`orders/${order}`)).order.status,"received");
  const reversal=expectStatus(await request(supplyBatch,"store","receipt_reversal","3",supplyReceipt),201).id;
  expectStatus(await approve(reversal),201);
  const beyond=expectStatus(await request(supplyBatch,"store","supplier_return","2",supplyReceipt),201).id;
  expectStatus(await approve(beyond),409);
  const detail=await get(`orders/${order}`);
  assert.equal(detail.order.status,"part_received");
  assert.equal(Number(detail.lines.find(({id})=>id===supplyLine.id).received),7);
  assert.equal(Number((await batch(supplyBatch)).batch.quantity),4.5);
});

test("recall blocks pharmacy eligibility; patient returns and dispense reversals stay in quarantine",async ()=>{
  const facility=staff.pharmacist.user.facility.id;
  const { rows:[known] }=await db.query(`SELECT patient_id AS id FROM patient WHERE facility_id=$1 AND mrn='DEMO-0001'`,[facility]);
  fixturePatient=known.id;
  const {rows:[visit]}=await db.query(`INSERT INTO visit(facility_id,patient_id,visit_no,type)
      VALUES ($1,$2,'VIS-INV-FIXTURE','opd') RETURNING visit_id AS id`,[facility,fixturePatient]);
  const { rows:[signed] }=await db.query(`INSERT INTO order_item(facility_id,visit_id,ordered_by_user,kind,signed_at,catalogue_snapshot,
      status,reviewed_allergy_ids) VALUES ($1,$2,$3,'drug',now(),jsonb_build_object('id',$4::text),'dispensed','{}')
      RETURNING order_id AS id`,[facility,visit.id,staff.doctor.user.id,drug.id]);
  const { rows:[prescription] }=await db.query(`
      INSERT INTO prescription(facility_id,order_id,item_id,dose,route,frequency,qty,status)
      VALUES ($1,$2,$3,'fixture','fixture','fixture',2,'dispensed') RETURNING rx_id AS id`,[facility,signed.id,drug.id]);
  rx=prescription.id;
  const { rows:[dispense] }=await db.query(`
      INSERT INTO dispense(facility_id,rx_id,item_id,batch_id,quantity,dispensed_by_user,command_id)
      VALUES ($1,$2,$3,$4,2,$5,$6) RETURNING dispense_id AS id`,[facility,rx,drug.id,drugBatch,staff.pharmacist.user.id,randomUUID()]);
  await db.query("UPDATE stock_batch SET qty_on_hand=qty_on_hand-2 WHERE batch_id=$1",[drugBatch]);
  await db.query(`INSERT INTO stock_movement(facility_id,batch_id,quantity_delta,type,reference)
      VALUES ($1,$2,-2,'dispense',$3)`,[facility,drugBatch,dispense.id]);
  assert.equal((await get(`batches/${drugBatch}/sources`)).items.some(({type})=>type==="dispense"),false);
  expectStatus(await post(`batches/${drugBatch}/safety`,"pharmacist",{status:"recalled",reason:"Synthetic lot alert"}),201);
  expectStatus(await post(`batches/${drugBatch}/safety`,"store",{status:"quarantined",reason:"Cannot downgrade"}),409);
  const eligible=expectStatus(await http("GET","pharmacy/stock?query=DRUG-FIXTURE","pharmacist"),200);
  assert.equal(eligible.batches[0].eligible,false);
  expectStatus(await request(drugBatch,"store","patient_return","1",dispense.id),403);
  for (const kind of ["patient_return","dispense_reversal"]) {
    const queued=expectStatus(await request(drugBatch,"pharmacist",kind,"1",dispense.id),201).id;
    expectStatus(await approve(queued),201);
  }
  const capped=expectStatus(await request(drugBatch,"pharmacist","patient_return","1",dispense.id),201).id;
  expectStatus(await approve(capped),409);
  const { rows: lots }=await db.query("SELECT status,qty_on_hand::text AS quantity FROM stock_batch WHERE return_of_batch_id=$1",[drugBatch]);
  assert.deepEqual(lots,[{status:"quarantined",quantity:"1.000"},{status:"quarantined",quantity:"1.000"}]);
  assert.equal((await db.query("SELECT status FROM prescription WHERE rx_id=$1",[rx])).rows[0].status,"dispensed");
});

test("cancelled drafts, approved disposal, and live reports reconcile without patient detail",async ()=>{
  const draft=expectStatus(await post("orders","store",{supplier:supplier.id,lines:[{itemId:supply.id,quantity:"1",unitCost:"0"}]}),201).id;
  expectStatus(await post(`orders/${draft}/decision`,"store",{action:"cancel",reason:"Duplicate paper request"}),201);
  assert.equal((await get(`orders/${draft}`)).order.status,"cancelled");
  const dispose=expectStatus(await request(supplyBatch,"store","disposal","4.5"),201).id;
  expectStatus(await approve(dispose),201);
  assert.equal((await batch(supplyBatch)).batch.status,"disposed");
  const date=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Nairobi",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  const run=(kind,actor)=>http("GET",`reports/summary?scope=${kind}&from=${date}&to=${date}`,actor);
  const stock=expectStatus(await run("stock","manager"),200);
  assert.ok(stock.rows[0].movements.some(({type})=>type==="return"));
  assert.equal(stock.rows[0].ledgerDifferences,0);
  assert.ok(stock.rows[0].heldLots>=3);
  const clinical=expectStatus(await run("operations","doctor"),200);
  assert.ok(clinical.rows[0].handovers>=1);
  assert.ok(!JSON.stringify(clinical).includes(fixturePatient));
  const facility=staff.admin.user.facility.id;
  const {rows:[invoice]}=await db.query(`
    INSERT INTO invoice (facility_id,invoice_no,visit_id,currency,total,amount_patient,status,issued_at)
    SELECT facility_id,'INV-REPORT-FIXTURE',visit_id,'KES',125.50,125.50,'partially_paid',now()
    FROM visit WHERE facility_id=$1 AND visit_no='VIS-INV-FIXTURE' RETURNING invoice_id AS id
  `,[facility]);
  await db.query(`INSERT INTO payment (facility_id,invoice_id,method,currency,amount,status,paid_at,command_id)
    VALUES ($1,$2,'cash','KES',40.25,'settled',now(),$3)`,[facility,invoice.id,randomUUID()]);
  await db.query(`INSERT INTO billing_credit (facility_id,invoice_id,request_id,request_fingerprint,amount_minor,reason,requested_by,
    status,decided_by,decided_at,decision_reason) VALUES ($1,$2,$3,'fixture',725,'Synthetic adjustment',$4,
    'approved',$5,now(),'Fixture approval')`,[facility,invoice.id,randomUUID(),staff.store.user.id,staff.admin.user.id]);
  const financial=expectStatus(await run("finance","admin"),200);
  assert.deepEqual(financial.rows,[
    {metric:"approved_credit",currency:"KES",amount:"7.25",entries:1},
    {metric:"collected_cash",currency:"KES",amount:"40.25",entries:1},
    {metric:"invoiced",currency:"KES",amount:"125.50",entries:1},
  ]);
  assert.deepEqual(expectStatus(await run("finance","foreign"),200).rows,[]);
  assert.equal(expectStatus(await run("stock","foreign"),200).rows[0].heldLots,0);
});

test("finance reports separate currencies and respect Nairobi midnight boundaries", async () => {
  const facility = staff.admin.user.facility.id;
  const { rowCount } = await db.query(`
    WITH entries (invoice_no, currency, amount, recorded_at) AS (
      VALUES
        ('INV-REPORT-BEFORE', 'KES', 90.00, '2025-06-09 20:59:59+00'::timestamptz),
        ('INV-REPORT-START',  'KES', 12.50, '2025-06-09 21:00:00+00'::timestamptz),
        ('INV-REPORT-LATE',   'USD',  3.25, '2025-06-10 20:59:59+00'::timestamptz),
        ('INV-REPORT-END',    'USD', 80.00, '2025-06-10 21:00:00+00'::timestamptz)
    ), fixture_visit AS (
      INSERT INTO visit (facility_id, patient_id, visit_no, type, status)
      SELECT facility_id, patient_id, 'VIS-REPORT-BOUNDARY', 'opd', 'open'
      FROM patient WHERE facility_id=$1 AND mrn='DEMO-0001'
      RETURNING facility_id, visit_id
    ), invoices AS (
      INSERT INTO invoice (facility_id, invoice_no, visit_id, currency, total, amount_patient, status, issued_at)
      SELECT v.facility_id, e.invoice_no, v.visit_id, e.currency, e.amount, e.amount, 'paid', e.recorded_at
      FROM fixture_visit v CROSS JOIN entries e
      RETURNING facility_id, invoice_id, currency, amount_patient, issued_at
    )
    INSERT INTO payment (facility_id, invoice_id, method, currency, amount, status, paid_at, command_id)
    SELECT facility_id, invoice_id, 'cash', currency, amount_patient, 'settled', issued_at, gen_random_uuid()
    FROM invoices
  `, [facility]);
  assert.equal(rowCount, 4);

  const report = expectStatus(await http(
    "GET", "reports/summary?scope=finance&from=2025-06-10&to=2025-06-10", "admin",
  ), 200);
  assert.equal(report.timezone, "Africa/Nairobi");
  assert.deepEqual(report.rows, [
    { metric: "collected_cash", currency: "KES", amount: "12.50", entries: 1 },
    { metric: "invoiced", currency: "KES", amount: "12.50", entries: 1 },
    { metric: "collected_cash", currency: "USD", amount: "3.25", entries: 1 },
    { metric: "invoiced", currency: "USD", amount: "3.25", entries: 1 },
  ]);
});

test("dashboard shows live facility counts and restricts collection totals to authorized staff", async () => {
  await db.query(await readFile(new URL("../seeds/workflows.sql", import.meta.url), "utf8"));
  const dashboard = async (actor) => expectStatus(await http("GET", "dashboard/summary", actor), 200);
  expectStatus(await http("GET", "dashboard/summary"), 401);

  const doctor = await dashboard("doctor");
  assert.equal(doctor.collections, null);
  assert.equal(doctor.operations.flow.length, 7);
  assert.ok(doctor.operations.arrivals >= 5);
  const outpatient = doctor.operations.queues.find(({ name }) => name === "Outpatient");
  assert.ok(outpatient?.count >= 1);
  const { rows: [queue] } = await db.query(`
    SELECT d.department_id AS id, min(q.created_at) AS oldest
    FROM queue_ticket q JOIN department d USING (facility_id, department_id)
    JOIN visit v USING (facility_id, visit_id)
    JOIN facility f USING (facility_id)
    WHERE f.code='DEMO' AND d.name='Outpatient' AND q.status='waiting' AND v.status='open'
      AND q.service_day=(now() AT TIME ZONE 'Africa/Nairobi')::date
    GROUP BY d.department_id
  `);
  assert.equal(outpatient.departmentId, queue.id);
  assert.equal(Date.parse(outpatient.oldestTicketAt), queue.oldest.getTime());

  const manager = await dashboard("manager");
  assert.deepEqual(manager.operations, doctor.operations);
  assert.ok(Number(manager.collections.find(({ currency }) => currency === "KES").amount) >= 100);
  assert.deepEqual(await dashboard("store"), { operations: null, beds: null, collections: null });

  const foreign = await dashboard("foreign");
  assert.equal(foreign.operations.arrivals, 0);
  assert.deepEqual(foreign.operations.queues, []);
  assert.deepEqual(foreign.beds, { total: 0, occupied: 0 });
  assert.deepEqual(foreign.collections, []);
});
