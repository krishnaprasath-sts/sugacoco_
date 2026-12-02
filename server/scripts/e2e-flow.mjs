/**
 * End-to-end API check of the whole order lifecycle, using the dev seed users.
 *   1. npm run seed:dev   (once)
 *   2. npm run dev        (API on :5050)
 *   3. node scripts/e2e-flow.mjs [http://localhost:5050]
 * Creates its own customer and orders (names start with "E2E"). Exits 1 on the first failure.
 */
const BASE = (process.argv[2] ?? 'http://localhost:5050') + '/api';
const PASSWORD = 'Sugacoco@123';
let passed = 0;

function check(cond, label, extra) {
  if (!cond) {
    console.error(`✗ ${label}`, extra ?? '');
    process.exit(1);
  }
  passed++;
  console.log(`✓ ${label}`);
}

async function login(email) {
  const res = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  check(res.ok, `login ${email}`);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const call = async (method, path, body) => {
    const r = await fetch(`${BASE}${path}`, {
      method,
      headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: r.status, data };
  };
  /** Attach a small PDF to an order (PI, QUOTATION, ADVANCE_VOUCHER, …). */
  call.upload = async (orderId, category, paymentId) => {
    const form = new FormData();
    form.set('category', category);
    if (paymentId) form.set('paymentId', String(paymentId));
    form.append('files', new Blob(['%PDF-1.4\n% e2e test file\n'], { type: 'application/pdf' }), `e2e-${category.toLowerCase()}.pdf`);
    const r = await fetch(`${BASE}/orders/${orderId}/documents`, { method: 'POST', headers: { Cookie: cookie }, body: form });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  return call;
}

const sales = await login('sales@sugacoco.test');
const accounts = await login('accounts@sugacoco.test');
const qc = await login('qc@sugacoco.test');
const packaging = await login('packaging@sugacoco.test');
const docs = await login('docs@sugacoco.test');
const admin = await login('admin@sugacoco.test');

const stamp = Date.now().toString().slice(-6);
const status = async (id) => (await admin('GET', `/orders/${id}`)).data.order.status;

// ── Sales: customer + order
let r = await sales('POST', '/customers', { companyName: `E2E Coco Traders ${stamp}`, country: 'Singapore' });
check(r.status === 201, 'sales creates customer');
const customerId = r.data.customer.id;

const orderBody = (pi) => ({
  customerId,
  piNumber: pi,
  piDate: new Date().toISOString().slice(0, 10),
  currency: 'INR',
  advanceAmount: 6000,
  incoterm: 'FOB',
  manufacturingUnit: 'India',
  destinationCountry: 'Singapore',
  destinationPort: 'Singapore',
  preProductionRemarks: 'Pack in 25 kg bags, E2E instruction',
  packagingTypes: ['Bags'],
  items: [{ productName: 'Desiccated Coconut', hsnCode: '08011100', quantity: 10, unit: 'MT', unitPrice: 2000 }],
});
r = await sales('POST', '/orders', { ...orderBody(`E2E-PI-${stamp}`), advancePayment: { amount: 6000, bankReference: 'E2E-UTR' } });
check(r.status === 201, 'sales creates order with advance payment');
const orderId = r.data.id;
check((await status(orderId)) === 'AWAITING_ADVANCE_VERIFICATION', 'order waits for advance verification');
r = await sales('POST', '/orders', { ...orderBody(`E2E-BAD-${stamp}`), piDate: '2026-02-31' });
check(r.status === 400 && r.data.details.fields.piDate, 'impossible date rejected');
r = await sales('POST', '/orders', { ...orderBody(`E2E-BIG-${stamp}`), items: [{ productName: 'X', quantity: 1, unit: 'MT', unitPrice: 1e14 }] });
check(r.status === 400, 'absurd amount rejected');

// ── New order fields (change request S1–S9)
r = await sales('GET', `/orders/${orderId}`);
check(
  r.data.order.incoterm === 'FOB' && r.data.order.manufacturingUnit === 'India' && r.data.order.destinationPort === 'Singapore' &&
    r.data.items[0].hsnCode === '08011100' && r.data.order.packagingTypes.join() === 'Bags' &&
    r.data.order.advanceAmount === '6000.00' && r.data.order.balanceAmount === '14000.00',
  'order keeps HSN, incoterm, unit, destination, packaging type; balance = total − advance',
);
check(r.data.documentChecklist.length === 8 && r.data.documentChecklist.every((d) => !d.isDone), 'order starts with the 8-document pre-shipment checklist');
r = await sales('POST', '/orders', { ...orderBody(`E2E-INC-${stamp}`), incoterm: 'XYZ' });
check(r.status === 400 && r.data.details.fields.incoterm, 'incoterm must come from the list');
r = await sales('POST', '/orders', { ...orderBody(`E2E-CIF-${stamp}`), incoterm: 'CIF' });
check(r.status === 400 && r.data.details.fields.shippingCharge, 'CIF order needs the shipping charge (sea freight included)');
for (const term of ['DAP', 'DDP']) {
  r = await sales('POST', '/orders', { ...orderBody(`E2E-${term}-${stamp}`), incoterm: term, shippingCharge: 0 });
  check(r.status === 400 && r.data.details.fields.shippingCharge, `${term} order needs the shipping charge`);
}
r = await sales('POST', '/orders', { ...orderBody(`E2E-CIF-${stamp}`), incoterm: 'CIF', shippingCharge: 900 });
check(r.status === 201, 'CIF order with shipping charge is accepted');
const cifOrder = r.data.id;
r = await accounts('PATCH', `/orders/${cifOrder}/amounts`, { advanceAmount: 6000, balanceAmount: 14000, shippingCharge: 0 });
check(r.status === 400 && r.data.details.fields.shippingCharge, 'shipping charge cannot be removed from a CIF order');
r = await sales('GET', '/options');
check(r.data.shippingIncoterms.slice().sort().join() === 'CIF,DAP,DDP', 'CIF, DAP and DDP are the incoterms with sea freight included; FOB is not');
r = await sales('POST', '/orders', { ...orderBody(`E2E-SHIP-${stamp}`), advanceAmount: 1000, balanceAmount: 5000, shippingCharge: 750 });
const shipOrder = (await sales('GET', `/orders/${r.data.id}`)).data.order;
check(shipOrder.totalValue === '20750.00' && shipOrder.advanceAmount === '1000.00' && shipOrder.balanceAmount === '5000.00', 'shipping charge is in the total; advance and balance are free amounts');

// ── QC cannot see prices, but sees the production instructions
r = await qc('GET', `/orders/${orderId}`);
check(r.data.order.totalValue === undefined && r.data.order.shippingCharge === undefined && r.data.items[0].unitPrice === undefined, 'QC sees no pricing');
check(r.data.order.preProductionRemarks.includes('E2E instruction'), 'QC sees the pre-production remarks');

// ── Accounts approves advance (needs PI, Quotation and SWIFT copy on the order)
r = await accounts('GET', `/orders/${orderId}`);
const advId = r.data.permissions.verifyPaymentId;
check(r.data.missingAtAdvance.join() === 'PI,Quotation,SWIFT copy', 'order lists the missing PI, Quotation and SWIFT copy');
r = await accounts('POST', `/payments/${advId}/verify`, { decision: 'APPROVED' });
check(r.status === 400 && r.data.details.fields.amountReceived, 'approval needs the bank amount');
r = await accounts('POST', `/payments/${advId}/verify`, { decision: 'APPROVED', amountReceived: 6000 });
check(r.status === 409 && String(r.data.message).includes('SWIFT copy'), 'advance cannot be approved without PI, Quotation and SWIFT copy');
check((await sales.upload(orderId, 'PI')).status === 201 && (await sales.upload(orderId, 'QUOTATION')).status === 201, 'sales attaches PI and Quotation');
check((await sales.upload(orderId, 'ADVANCE_VOUCHER', advId)).status === 201, 'sales attaches the SWIFT copy');
r = await accounts('POST', `/payments/${advId}/verify`, { decision: 'APPROVED', amountReceived: 5950 });
check(r.status === 200 && (await status(orderId)) === 'AWAITING_QC', 'accounts approves advance with the amount actually received → QC');
const piFile = (await sales('GET', `/orders/${orderId}`)).data.documents.find((d) => d.category === 'PI');
r = await sales('DELETE', `/documents/${piFile.id}`);
check(r.status === 409, 'the only PI cannot be removed once the order is in production');
r = await sales('PATCH', `/orders/${orderId}/amounts`, { advanceAmount: 1, balanceAmount: 1, shippingCharge: 0 });
check(r.status === 403, 'after the advance is approved only Accounts changes the amounts payable');

// ── Containers can be booked while production is going on, but gate-in waits for packaging
r = await docs('POST', `/documentation/orders/${orderId}/containers`, { bookingNo: 'BK-1', gateInDate: '2030-01-20', loadingDate: '2030-01-19' });
check(r.status === 400 && r.data.details.fields.gateInDate, 'gate-in blocked before packaging is completed');
r = await docs('POST', `/documentation/orders/${orderId}/containers`, { bookingNo: 'BK-1', shippingLine: 'Maersk' });
check(r.status === 201 && (await status(orderId)) === 'AWAITING_QC', 'container booked during production; order stays with QC');

// ── QC
r = await qc('POST', `/qc/orders/${orderId}/updates`, { qcStatus: 'READY', sourcingStatus: 'IN_PROGRESS' });
check(r.status === 400, 'QC cannot mark ready before sourcing + quality');
r = await qc('POST', `/qc/orders/${orderId}/updates`, {
  qcStatus: 'READY', sourcingStatus: 'SOURCED', qualityCheckStatus: 'PASSED', expectedReadyDate: '2030-01-15',
});
check(r.status === 201 && (await status(orderId)) === 'AWAITING_PACKAGING', 'QC marks ready → Packaging');

// ── Packaging
r = await packaging('POST', `/packaging/orders/${orderId}/updates`, { packagingStatus: 'COMPLETED', startDate: '2030-01-16', completionDate: '2030-01-17', quantityPacked: 10 });
check(r.status === 400, 'packaging cannot complete before In progress');
r = await packaging('POST', `/packaging/orders/${orderId}/updates`, { packagingStatus: 'ISSUE', issueType: 'DAMAGE' });
check(r.status === 400, 'packaging issue needs a reason');
r = await packaging('POST', `/packaging/orders/${orderId}/updates`, { packagingStatus: 'IN_PROGRESS', startDate: '2030-01-16' });
check(r.status === 201 && (await status(orderId)) === 'PACKAGING_IN_PROGRESS', 'packaging in progress');
r = await packaging('POST', `/packaging/orders/${orderId}/updates`, {
  packagingStatus: 'COMPLETED', startDate: '2030-01-16', completionDate: '2030-01-17', quantityPacked: 10, quantityUnit: 'MT',
  packagingTypes: ['Bags', 'Pallets'],
});
check(r.status === 201 && (await status(orderId)) === 'READY_FOR_DOCUMENTATION', 'packaging completed → Documentation');
check((await sales('GET', `/orders/${orderId}`)).data.order.packagingTypes.join() === 'Bags,Pallets', 'packaging team updates the type of packaging');

// ── Documentation: loading → gate-in FIRST → balance → BL release
const containerId = (await docs('GET', `/orders/${orderId}`)).data.containers[0].id;
r = await docs('PATCH', `/documentation/containers/${containerId}`, { containerNo: 'MSKU1234567', loadingDate: '2030-01-19' });
check(r.status === 200 && (await status(orderId)) === 'DOCUMENTATION_IN_PROGRESS', 'loading recorded → documentation in progress');
r = await sales('POST', `/orders/${orderId}/payments`, { paymentType: 'BALANCE', amount: 14000 });
check(r.status === 409, 'balance cannot be recorded before gate-in');
r = await docs('POST', `/documentation/orders/${orderId}/bill-releases`, { documentType: 'Bill of Lading', releaseStatus: 'RELEASED', releaseDate: '2030-01-22' });
check(r.status === 409, 'BL cannot be released before the balance is approved');
r = await docs('PATCH', `/documentation/containers/${containerId}`, { gateInDate: '2030-01-20' });
check(r.status === 200 && (await status(orderId)) === 'DOCUMENTATION_IN_PROGRESS', 'gate-in recorded before the balance payment');
check((await sales('GET', `/orders/${orderId}`)).data.permissions.canRecordBalance, 'after gate-in Sales can record the balance');

// ── Checklist + loading photos (Documentation)
let detail = (await docs('GET', `/orders/${orderId}`)).data;
r = await docs('PATCH', `/documentation/checklist/${detail.documentChecklist[0].id}`, { isDone: true });
check(r.status === 200, 'documentation ticks a checklist document');
r = await docs('POST', `/documentation/orders/${orderId}/checklist`, { label: 'Health Certificate' });
check(r.status === 201, 'documentation adds a document to this order\'s checklist');
r = await docs('DELETE', `/documentation/checklist/${detail.documentChecklist[7].id}`);
detail = (await docs('GET', `/orders/${orderId}`)).data;
check(r.status === 200 && detail.documentChecklist.length === 8 && detail.documentChecklist.some((d) => d.label === 'Health Certificate'), 'checklist is changed for this order only');
r = await sales('PATCH', `/documentation/checklist/${detail.documentChecklist[0].id}`, { isDone: false });
check(r.status === 403, 'sales cannot change the checklist');
r = await docs('POST', `/orders/${orderId}/checks/LOADING_PHOTOS`, { done: true });
check(r.status === 200 && r.data.checks.find((c) => c.key === 'LOADING_PHOTOS').done, 'documentation marks loading photos done');
r = await docs('POST', `/orders/${orderId}/checks/DOCS_COURIERED`, { done: true });
check(r.status === 409, 'courier step is closed until the BL is released');

// ── Sales balance → Accounts reject → re-submit → approve
r = await sales('POST', `/orders/${orderId}/payments`, { paymentType: 'BALANCE', amount: 14000, bankReference: 'E2E-BAL' });
check(r.status === 201 && (await status(orderId)) === 'AWAITING_BALANCE_VERIFICATION', 'sales records balance');
let pid = (await accounts('GET', `/orders/${orderId}`)).data.permissions.verifyPaymentId;
r = await accounts('POST', `/payments/${pid}/verify`, { decision: 'REJECTED', remarks: 'Not in bank yet' });
check(r.status === 200 && (await status(orderId)) === 'BALANCE_REJECTED', 'balance rejected → held');
r = await qc('GET', `/orders/${orderId}`);
check(r.data.history.every((h) => !h.remarks || !h.remarks.includes('Not in bank')), 'QC cannot read Accounts remarks');
r = await docs('POST', `/documentation/orders/${orderId}/containers`, { containerNo: 'LATE1234567', loadingDate: '2030-01-19' });
check(r.status === 409, 'no new containers after balance is recorded');
r = await docs('PATCH', `/documentation/containers/${containerId}`, { gateInDate: null });
check(r.status === 400, 'gate-in cannot be removed after the balance is recorded');
r = await docs('PATCH', `/documentation/containers/${containerId}`, { vesselName: 'MV Test', sealNo: 'SL-9' });
check(r.status === 200, 'container details stay editable after the balance is recorded');

// ── Amounts payable stay editable (no price lock)
r = await accounts('PATCH', `/orders/${orderId}/amounts`, { advanceAmount: 6000, balanceAmount: 13800, shippingCharge: 0, remarks: 'Short shipment' });
check(r.status === 200 && r.data.order.balanceAmount === '13800.00' && r.data.order.totalValue === '20000.00', 'accounts changes the balance payable on a running order');
r = await qc('PATCH', `/orders/${orderId}/amounts`, { advanceAmount: 1, balanceAmount: 1, shippingCharge: 0 });
check(r.status === 403, 'QC cannot change amounts');

r = await sales('POST', `/orders/${orderId}/payments`, { paymentType: 'BALANCE', amount: 13800, bankReference: 'E2E-BAL-2' });
check(r.status === 201 && (await status(orderId)) === 'AWAITING_BALANCE_VERIFICATION', 'sales re-submits balance');
pid = (await accounts('GET', `/orders/${orderId}`)).data.permissions.verifyPaymentId;
r = await accounts('POST', `/payments/${pid}/verify`, { decision: 'APPROVED', amountReceived: 13790 });
check(r.status === 200 && (await status(orderId)) === 'AWAITING_DOCUMENT_RELEASE', 'balance approved with the amount received → BL release');

// ── BL release: the order stays open
r = await docs('POST', `/documentation/orders/${orderId}/complete`, {});
check(r.status === 409, 'cannot move on before the BL is released');
r = await docs('POST', `/documentation/orders/${orderId}/bill-releases`, { documentType: 'Bill of Lading', documentReference: 'BL-1', releaseStatus: 'RELEASED' });
check(r.status === 400, 'release needs a date');
r = await docs('POST', `/documentation/orders/${orderId}/bill-releases`, { documentType: 'Bill of Lading', blType: 'No such type', releaseStatus: 'RELEASED', releaseDate: '2030-01-22' });
check(r.status === 400 && r.data.details.fields.blType, 'BL type must come from the list');
r = await docs('POST', `/documentation/orders/${orderId}/bill-releases`, { documentType: 'Bill of Lading', blType: 'Original BL', documentReference: 'BL-1', releaseStatus: 'RELEASED', releaseDate: '2030-01-22' });
check(r.status === 201, 'BL release recorded with BL type');
r = await docs('POST', `/documentation/orders/${orderId}/complete`, {});
check(r.status === 200 && (await status(orderId)) === 'AWAITING_DELIVERY', 'BL released → order stays open for courier and delivery');
r = await accounts('POST', `/accounts/orders/${orderId}/close`, { remarks: 'Too early' });
check(r.status === 409, 'order cannot be completed right after the BL release');

// ── Courier, email, confirmations, delivery
r = await accounts('POST', `/orders/${orderId}/checks/COURIER_CONFIRMED`, { done: true });
check(r.status === 409, 'accounts cannot confirm the courier before documents are couriered');
r = await sales('POST', `/orders/${orderId}/checks/DOCS_COURIERED`, { done: true });
check(r.status === 403, 'only documentation marks documents couriered');
r = await docs('POST', `/orders/${orderId}/checks/DOCS_COURIERED`, { done: true, doneOn: '2030-01-23', note: 'DHL 123456' });
check(r.status === 200 && r.data.checks.find((c) => c.key === 'DOCS_COURIERED').note === 'DHL 123456', 'documentation marks documents couriered');
r = await accounts('GET', '/accounts/final-queue');
check(r.data.courier.some((o) => o.id === orderId), 'couriered order shows in the Accounts courier list');
r = await accounts('POST', `/orders/${orderId}/checks/COURIER_CONFIRMED`, { done: true });
check(r.status === 200, 'accounts confirms the courier');
r = await docs('POST', `/orders/${orderId}/checks/DOCS_COURIERED`, { done: false });
check(r.status === 409, 'courier cannot be un-ticked once it is confirmed');
r = await docs('POST', `/orders/${orderId}/checks/DOCS_EMAILED`, { done: true });
check(r.status === 200, 'documentation confirms documents emailed to the consignee');
r = await sales('POST', `/orders/${orderId}/checks/DOCS_RECEIVED`, { done: true });
check(r.status === 200, 'sales confirms the customer received the documents');
r = await sales('POST', `/orders/${orderId}/review`, { rating: 5, text: 'Too early' });
check(r.status === 409, 'review waits until the customer has collected the shipment');
r = await sales('POST', `/orders/${orderId}/checks/DELIVERED`, { done: true });
check(r.status === 400 && r.data.details.fields.doneOn, 'delivery needs the collection date');
check((await status(orderId)) === 'AWAITING_DELIVERY', 'order still open while delivery is pending');
r = await sales('POST', `/orders/${orderId}/checks/DELIVERED`, { done: true, doneOn: '2030-02-20' });
check(r.status === 200 && (await status(orderId)) === 'AWAITING_FINAL_VERIFICATION', 'last step ticked → delivered, awaiting completion');
r = await sales('POST', `/orders/${orderId}/checks/DELIVERED`, { done: false });
check(r.status === 200 && (await status(orderId)) === 'AWAITING_DELIVERY', 'un-ticking delivery re-opens the order');
r = await sales('POST', `/orders/${orderId}/checks/DELIVERED`, { done: true, doneOn: '2030-02-21' });
check((await status(orderId)) === 'AWAITING_FINAL_VERIFICATION', 'delivery ticked again');
r = await qc('POST', `/orders/${orderId}/checks/LAB_REPORTS`, { done: true, note: 'Moisture and fat reports' });
check(r.status === 200, 'lab reports can be marked at any time');

// ── Tracking link (public)
r = await sales('POST', `/orders/${orderId}/tracking-link`);
check(r.status === 201 && r.data.link.url.includes('/track/'), 'sales creates tracking link');
const token = r.data.link.url.split('/track/')[1];
let pub = await fetch(`${BASE}/public/track/${token}`);
let pubData = await pub.json();
check(pub.ok && pubData.order.orderNo && JSON.stringify(pubData).indexOf('totalValue') < 0 && JSON.stringify(pubData).indexOf('2000') < 0, 'public page shows order without prices');
pub = await fetch(`${BASE}/public/track/${token.slice(0, -2)}xx`);
check(pub.status === 404, 'tampered token → not found');
r = await sales('POST', `/orders/${orderId}/tracking-link/regenerate`);
const token2 = r.data.link.url.split('/track/')[1];
check((await fetch(`${BASE}/public/track/${token}`)).status === 404 && (await fetch(`${BASE}/public/track/${token2}`)).ok, 'regenerate revokes the old link');

// ── Raising an amount after its payment is settled shows as outstanding; it must not block completion
r = await accounts('PATCH', `/orders/${orderId}/amounts`, { advanceAmount: 6000, balanceAmount: 14000, shippingCharge: 0, remarks: 'Extra charge' });
check(r.status === 200 && r.data.closureChecklist.every((c) => c.ok), 'raising the balance after it was approved does not re-open the completion list');

// ── Completion, then the review
r = await accounts('POST', `/accounts/orders/${orderId}/close`, { remarks: 'All good' });
check(r.status === 200 && (await status(orderId)) === 'CLOSED', 'accounts completes the order');
r = await sales('POST', `/orders/${orderId}/checks/DELIVERED`, { done: false });
check(r.status === 409, 'steps are locked on a completed order');
r = await qc('POST', `/orders/${orderId}/review`, { rating: 5, text: 'Not allowed' });
check(r.status === 403, 'only sales enters the review');
r = await sales('POST', `/orders/${orderId}/review`, { rating: 4, text: 'Customer happy, one bag damaged' });
check(r.status === 200 && r.data.order.reviewRating === 4 && r.data.order.reviewText.includes('happy'), 'sales enters the review after completion');
r = await sales('POST', `/orders/${orderId}/tracking-link/regenerate`);
check(r.status === 409, 'no new tracking link on a closed order');
r = await sales('POST', `/orders/${orderId}/payments`, { paymentType: 'BALANCE', amount: 1 });
check(r.status === 409, 'closed order is read-only');
pubData = await (await fetch(`${BASE}/public/track/${token2}`)).json();
check(pubData.order.closed && pubData.order.milestones.every((m) => m.state === 'done'), 'public page shows completed');

// ── Credit: withheld, then used on a new order, verified by Accounts
r = await accounts('POST', '/accounts/credits', { customerId, entryType: 'WITHHELD', amount: 500, currency: 'INR', sourceOrderId: orderId, remarks: 'Short shipment adjustment' });
check(r.status === 201, 'accounts records withheld amount');
r = await sales('POST', '/orders', orderBody(`E2E-PI2-${stamp}`));
const order2 = r.data.id;
r = await sales('POST', `/orders/${order2}/credit-applications`, { amount: 900 });
check(r.status === 400, 'cannot use more credit than available');
r = await sales('POST', `/orders/${order2}/credit-applications`, { amount: 500 });
check(r.status === 201, 'sales requests credit use');
const creditId = (await accounts('GET', `/accounts/credits?customerId=${customerId}&status=PENDING`)).data.entries[0].id;
r = await accounts('POST', `/accounts/credits/${creditId}/verify`, { decision: 'VERIFIED' });
const o2 = (await accounts('GET', `/orders/${order2}`)).data.order;
check(r.status === 200 && o2.creditAppliedAmount === '500.00' && o2.balanceAmount === '13500.00', 'credit verified → balance reduced');
r = await accounts('POST', '/accounts/credits', { customerId, entryType: 'REFUND', amount: 1, currency: 'INR', remarks: 'Refund test' });
check(r.status === 400, 'refund cannot exceed available credit');
r = await accounts('POST', '/accounts/credits', { customerId, entryType: 'WITHHELD', amount: 300, currency: 'INR', remarks: 'Second withheld' });
r = await accounts('POST', '/accounts/credits', { customerId, entryType: 'REFUND', amount: 300, currency: 'INR', remarks: 'Paid back' });
check(r.status === 201, 'refund within available credit');
r = await sales('GET', `/customers/${customerId}`);
check(r.data.credit.length === 0, 'refund reduces available credit to zero');
r = await sales('POST', '/orders', { ...orderBody(`E2E-ZERO-${stamp}`), advanceAmount: null });
const order3 = r.data.id;
r = await accounts('GET', `/orders/${order3}`);
check(r.data.order.advanceAmount === '0.00' && r.data.order.balanceAmount === '20000.00' && r.data.permissions.confirmNoPaymentType === 'ADVANCE', 'advance is not mandatory: none entered offers "no payment" confirmation');
r = await accounts('POST', `/accounts/orders/${order3}/confirm-no-payment`, { type: 'ADVANCE' });
check(r.status === 409, 'order without PI and Quotation cannot go to production');
await sales.upload(order3, 'PI');
await sales.upload(order3, 'QUOTATION');
r = await accounts('POST', `/accounts/orders/${order3}/confirm-no-payment`, { type: 'ADVANCE' });
check(r.status === 200 && (await status(order3)) === 'AWAITING_QC', 'zero-advance order moves to QC');

// ── A recorded advance must be approved or rejected, never skipped as "no advance due"
r = await sales('POST', '/orders', { ...orderBody(`E2E-ADVPAY-${stamp}`), advanceAmount: null, advancePayment: { amount: 500, bankReference: 'E2E-EARLY' } });
const order4 = r.data.id;
const pay4 = r.data.advancePaymentId;
await sales.upload(order4, 'PI');
await sales.upload(order4, 'QUOTATION');
r = await accounts('GET', `/orders/${order4}`);
check(r.data.permissions.verifyPaymentId === pay4 && r.data.permissions.confirmNoPaymentType === null, 'recorded advance on a zero-advance order: Accounts gets "verify", not "no advance due"');
r = await accounts('POST', `/accounts/orders/${order4}/confirm-no-payment`, { type: 'ADVANCE' });
check(r.status === 409 && (await status(order4)) === 'AWAITING_ADVANCE_VERIFICATION', 'a waiting advance payment cannot be skipped');

// ── Rejected advance: the proof of the rejected payment does not count for the next one
await sales.upload(order4, 'ADVANCE_VOUCHER', pay4);
r = await accounts('POST', `/payments/${pay4}/verify`, { decision: 'REJECTED', remarks: 'Wrong account' });
check(r.status === 200 && (await status(order4)) === 'ADVANCE_REJECTED', 'advance rejected');
r = await sales('POST', `/orders/${order4}/payments`, { paymentType: 'ADVANCE', amount: 500, bankReference: 'E2E-RETRY' });
const pay4b = r.data.paymentId;
check(r.status === 201 && (await accounts('GET', `/orders/${order4}`)).data.missingAtAdvance.join() === 'SWIFT copy', 're-submitted advance needs its own SWIFT copy');
r = await accounts('POST', `/payments/${pay4b}/verify`, { decision: 'APPROVED', amountReceived: 500 });
check(r.status === 409, 'the rejected payment\'s SWIFT copy does not let the new payment through');
await sales.upload(order4, 'ADVANCE_VOUCHER', pay4b);
r = await accounts('POST', `/payments/${pay4b}/verify`, { decision: 'APPROVED', amountReceived: 500 });
check(r.status === 200 && (await status(order4)) === 'AWAITING_QC', 'new SWIFT copy attached → advance approved');

// ── Rejected advance, then the advance is dropped: Accounts confirms, no dummy payment needed
r = await sales('POST', '/orders', { ...orderBody(`E2E-DROP-${stamp}`), advanceAmount: 1000, advancePayment: { amount: 1000 } });
const order5 = r.data.id;
await sales.upload(order5, 'PI');
await sales.upload(order5, 'QUOTATION');
await accounts('POST', `/payments/${r.data.advancePaymentId}/verify`, { decision: 'REJECTED', remarks: 'Customer cancelled the transfer' });
r = await accounts('PATCH', `/orders/${order5}/amounts`, { advanceAmount: 0, balanceAmount: 20000, shippingCharge: 0, remarks: 'No advance after all' });
check(r.status === 200 && r.data.permissions.confirmNoPaymentType === 'ADVANCE' && r.data.nextTeam === 'ACCOUNTS', 'advance set to 0 after a rejection: order waits on Accounts to confirm');
r = await accounts('POST', `/accounts/orders/${order5}/confirm-no-payment`, { type: 'ADVANCE' });
check(r.status === 200 && (await status(order5)) === 'AWAITING_QC', 'rejected order with no advance left moves to QC');

// ── Dropdown lists (MD/Admin)
r = await sales('GET', '/options');
check(r.status === 200 && r.data.lists.INCOTERM.join() === 'FOB,CIF,DDP,DAP' && r.data.lists.MANUFACTURING_UNIT.length === 4, 'everyone reads the dropdown lists');
r = await sales('POST', '/options', { listKey: 'INCOTERM', label: 'EXW' });
check(r.status === 403, 'sales cannot change dropdown lists');
r = await admin('POST', '/options', { listKey: 'INCOTERM', label: `E2E${stamp}` });
check(r.status === 201, 'admin adds an incoterm');
const optionId = r.data.id;
r = await sales('POST', '/orders', { ...orderBody(`E2E-NEWTERM-${stamp}`), incoterm: `E2E${stamp}` });
check(r.status === 201, 'new incoterm needs no shipping charge until admin says so');
r = await admin('PATCH', `/options/${optionId}`, { needsShipping: true });
r = await sales('POST', '/orders', { ...orderBody(`E2E-NEWTERM2-${stamp}`), incoterm: `E2E${stamp}` });
check(r.status === 400 && r.data.details.fields.shippingCharge, 'admin marks an incoterm as freight included → shipping charge required');
r = await sales('POST', '/orders', { ...orderBody(`E2E-NEWTERM3-${stamp}`), incoterm: `E2E${stamp}`, shippingCharge: 300 });
const freightOrder = r.data.id;
r = await admin('POST', '/options', { listKey: 'INCOTERM', label: `e2e${stamp}` });
check(r.status === 409, 'duplicate option refused');
r = await admin('PATCH', `/options/${optionId}`, { isActive: false });
check(r.status === 200 && !(await sales('GET', '/options')).data.lists.INCOTERM.includes(`E2E${stamp}`), 'hidden option leaves the forms');
r = await admin('DELETE', `/options/${optionId}`);
check(r.status === 200, 'admin deletes an option');
r = await accounts('PATCH', `/orders/${freightOrder}/amounts`, { advanceAmount: 6000, balanceAmount: 14300, shippingCharge: 0 });
check(r.status === 400 && r.data.details.fields.shippingCharge, 'deleting the incoterm from the list does not switch the shipping rule off for its orders');
r = await sales('PATCH', `/orders/${freightOrder}`, { ...orderBody(`E2E-NEWTERM3-${stamp}`), incoterm: `E2E${stamp}`, shippingCharge: null });
check(r.status === 400 && r.data.details.fields.shippingCharge, 'editing that order still needs the shipping charge');

// ── Price-free order sheet for QC; PI stays with people who see prices
r = await qc('GET', `/orders/${orderId}/pdf/order-sheet`);
check(r.status === 200 && String(r.data).startsWith('%PDF'), 'QC downloads the order sheet (PI without prices)');
r = await qc('GET', `/orders/${orderId}/pdf/pi`);
check(r.status === 403, 'QC cannot download the priced PI');
r = await accounts('GET', `/orders/${orderId}/pdf/pi`);
check(r.status === 200 && String(r.data).startsWith('%PDF'), 'accounts downloads the PI');

// ── Admin cancel
r = await sales('POST', `/orders/${order2}/cancel`, { reason: 'test' });
check(r.status === 403, 'sales cannot cancel');
r = await admin('POST', `/orders/${order2}/cancel`, { reason: 'Customer withdrew the PI' });
check(r.status === 200 && (await status(order2)) === 'CANCELLED', 'MD/Admin cancels order');
r = await qc('POST', `/qc/orders/${order2}/updates`, { qcStatus: 'ONGOING' });
check(r.status === 409, 'cancelled order is read-only');

// ── Admin + reports
r = await admin('GET', '/admin/summary');
check(r.status === 200 && r.data.counts.CLOSED >= 1, 'admin summary');
r = await admin('GET', '/admin/cancellations');
check(r.data.cancellations.some((c) => c.orderId === order2), 'cancellation listed');
r = await accounts('GET', '/reports/orders?format=csv');
check(r.status === 200 && String(r.data).includes('Order no'), 'orders report CSV');
r = await admin('GET', `/reports/audit?orderNo=SC-`);
check(r.status === 200 && r.data.total > 0, 'audit log');
r = await sales('GET', '/reports/orders');
check(r.status === 403, 'sales cannot open reports');
r = await admin('GET', '/reports/sales');
check(r.status === 200 && r.data.rows.some((x) => x.salesName === 'Sales User' && x.orders > 0), 'sales-wise report');
r = await admin('GET', '/reports/sales?scope=closed&format=csv');
check(r.status === 200 && String(r.data).includes('Sales person'), 'sales-wise report CSV');
r = await accounts('GET', '/reports/products');
check(r.status === 200 && r.data.rows.length > 0 && r.data.rows.every((x) => Number(x.quantity) > 0), 'product-wise report');
r = await admin('GET', '/reports/products?from=2000-01-01&format=xlsx');
check(r.status === 200, 'product-wise report Excel');
r = await qc('GET', '/reports/products');
check(r.status === 403, 'QC cannot open product-wise report');

// ── Roles & permissions
r = await sales('GET', '/roles');
check(r.status === 403, 'sales cannot open roles');
r = await admin('GET', '/roles');
const adminRole = r.data.roles?.find((x) => x.code === 'ADMIN');
check(r.status === 200 && r.data.roles.filter((x) => x.isSystem).length === 6, 'admin lists the six built-in roles');
r = await admin('PATCH', `/roles/${adminRole.id}`, { permissions: adminRole.permissions.filter((p) => p !== 'users.manage' && p !== 'roles.manage') });
check(r.status === 200 && r.data.role.permissions.includes('users.manage') && r.data.role.permissions.includes('roles.manage'), 'MD/Admin role keeps users and roles access');
r = await admin('DELETE', `/roles/${adminRole.id}`);
check(r.status === 400, 'built-in role cannot be deleted');

r = await admin('POST', '/roles', { name: `E2E Verifier ${stamp}`, permissions: ['payments.verify'] });
const customRole = r.data.role;
check(r.status === 201 && customRole.permissions.includes('pricing.view'), 'custom role created; needed permission added');
r = await admin('POST', '/roles', { name: `E2E Verifier ${stamp}`, permissions: [] });
check(r.status === 409, 'duplicate role name refused');
r = await admin('POST', '/users', { name: 'E2E Verifier', email: `e2e.verifier.${stamp}@sugacoco.test`, role: customRole.code, password: PASSWORD });
check(r.status === 201 && r.data.user.roleName === customRole.name, 'user added with custom role');
const verifierUserId = r.data.user.id;
const verifier = await login(`e2e.verifier.${stamp}@sugacoco.test`);
r = await verifier('GET', '/auth/me');
check(r.data.user.permissions.includes('payments.verify') && r.data.user.canViewPricing, 'custom role permissions on /me');
r = await verifier('GET', '/payments/queue');
check(r.status === 200, 'custom role opens verification queue');
r = await verifier('POST', '/customers', { companyName: `E2E Not Allowed ${stamp}` });
check(r.status === 403, 'custom role cannot do what it was not given');
r = await admin('PATCH', `/roles/${customRole.id}`, { permissions: ['qc.work'] });
check(r.status === 200, 'admin changes custom role');
r = await verifier('GET', '/payments/queue');
check(r.status === 403, 'removed permission stops working at once');
r = await verifier("GET", `/orders/${orderId}`);
check(r.status === 200 && r.data.order.totalValue === undefined, 'pricing hidden once role loses it');
r = await admin('DELETE', `/roles/${customRole.id}`);
check(r.status === 409, 'role with users cannot be deleted');
await admin('PATCH', `/users/${verifierUserId}`, { role: 'QC', isActive: false });
r = await admin('DELETE', `/roles/${customRole.id}`);
check(r.status === 200, 'empty custom role deleted');

// ── Deleting users
const me = (await admin('GET', '/auth/me')).data.user;
r = await admin('DELETE', `/users/${me.id}`);
check(r.status === 400, 'admin cannot delete own account');
const salesUser = (await admin('GET', '/users')).data.users.find((u) => u.email === 'sales@sugacoco.test');
r = await admin('DELETE', `/users/${salesUser.id}`);
check(r.status === 409, 'user with recorded work cannot be deleted');
r = await sales('DELETE', `/users/${verifierUserId}`);
check(r.status === 403, 'sales cannot delete users');
r = await admin('DELETE', `/users/${verifierUserId}`);
check(r.status === 200, 'user with no history deleted');
r = await admin('GET', '/users');
check(!r.data.users.some((u) => u.id === verifierUserId), 'deleted user gone from list');

console.log(`\nAll ${passed} checks passed.`);
