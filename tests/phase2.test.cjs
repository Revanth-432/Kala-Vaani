const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHmac } = require('node:crypto');
const { Module, ValidationPipe } = require('@nestjs/common');
const { ConfigModule } = require('@nestjs/config');
const { NestFactory } = require('@nestjs/core');
const jwt = require('jsonwebtoken');
const { DatabaseModule } = require('../apps/backend/dist/database/database.module');
const { PrismaService } = require('../apps/backend/dist/database/prisma.service');
const { AuthModule } = require('../apps/backend/dist/auth/auth.module');
const { OrdersModule } = require('../apps/backend/dist/orders/orders.module');
const { OrdersService } = require('../apps/backend/dist/orders/orders.service');
const { CatalogAiService } = require('../apps/backend/dist/catalog/catalog-ai.service');
const { CatalogController } = require('../apps/backend/dist/catalog/catalog.controller');
const { CatalogService } = require('../apps/backend/dist/catalog/catalog.service');

test('AI validates media, rejects missing credentials and keeps provider errors private', async t => {
  const image = { mimetype: 'image/jpeg', buffer: Buffer.from('test') };
  const key = randomUUID();
  const ai = new CatalogAiService({ get: name => name === 'GEMINI_API_KEY' ? key : undefined });
  await assert.rejects(ai.analyze(), /photo/);
  await assert.rejects(new CatalogAiService({ get: () => undefined }).analyze(image), /unavailable/);
  t.mock.method(global, 'fetch', async () => { throw Error(key); });
  await assert.rejects(ai.analyze(image), error => !error.message.includes(key) && error.status === 503);
});

test('Nest payment API with local PostgreSQL and simulated providers', { skip: !process.env.PHASE1_TEST_URL }, async t => {
  const url = new URL(process.env.PHASE1_TEST_URL);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname) && url.searchParams.get('schema') === 'kv_phase1');
  const buyer = randomUUID(), a = randomUUID(), b = randomUUID(), admin = randomUUID();
  const hook = randomUUID(), secret = randomUUID(), auth = randomUUID();
  Object.assign(process.env, {
    SUPABASE_URL: 'https://mock.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'mock-service-key',
    DATABASE_URL: url.href, DIRECT_URL: url.href, SUPABASE_JWT_SECRET: auth,
    RAZORPAY_KEY_ID: 'rzp_test_mock', RAZORPAY_KEY_SECRET: secret, RAZORPAY_WEBHOOK_SECRET: hook,
    RAZORPAY_LINKED_ACCOUNTS: JSON.stringify({ [b]: 'acc_mock' }), GEMINI_API_KEY: randomUUID(),
  });
  const network = global.fetch;
  const payments = {}, movements = {};
  let refunds = 0, transfers = 0, timeout = false;
  const json = data => Response.json(data);
  t.mock.method(global, 'fetch', async (url, options) => {
    const path = String(url);
    if (path.startsWith('https://mock.supabase.co/auth/v1/user')) {
      const token = new Headers(options.headers).get('authorization').slice(7);
      const { sub } = jwt.verify(token, auth);
      return json({ id: sub, app_metadata: sub === admin ? { roles: ['ADMIN'] } : {},
        user_metadata: { role: 'ADMIN' } });
    }
    if (path.startsWith('https://generativelanguage.googleapis.com/')) {
      return json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
        title: 'Vase', materials: ['clay'], category: 'Pottery', shortDescription: 'Handmade',
        craftType: 'Pottery', suggestedPriceRange: '₹100',
      }) }] } }] });
    }
    assert.ok(path.startsWith('https://api.razorpay.com/v1/'));
    const [kind, id, step] = path.split('/v1/')[1].split('/');
    const data = options.body && JSON.parse(options.body);
    if (kind === 'orders' && !id) {
      const order = 'order_' + randomUUID();
      payments[order] = { id: 'pay_' + randomUUID(), order_id: order, amount: data.amount, currency: 'INR', status: 'authorized' };
      return json({ ...data, id: order });
    }
    if (kind === 'orders') return json({ items: [payments[id]] });
    if (step === 'refund') {
      refunds++;
      const ref = 'rfnd_' + randomUUID();
      movements[ref] = { ...data, id: ref, payment_id: id, currency: 'INR', status: 'processed' };
      if (timeout) throw new Error('network timeout');
      return json(movements[ref]);
    }
    if (step === 'transfers') {
      transfers++;
      const ref = 'trf_' + randomUUID();
      const transfer = data.transfers[0];
      movements[ref] = { ...transfer, id: ref, recipient: transfer.account, source: id, status: 'processed' };
      return json({ items: [movements[ref]] });
    }
    return json(movements[id]);
  });
  class TestModule {}
  Module({
    imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), DatabaseModule, AuthModule, OrdersModule],
    controllers: [CatalogController], providers: [CatalogAiService, { provide: CatalogService, useValue: {} }],
  })(TestModule);
  const app = await NestFactory.create(TestModule, { rawBody: true, logger: false, abortOnError: false });
  const db = app.get(PrismaService);
  t.after(async () => {
    await db.order.deleteMany({ where: { buyerId: buyer } });
    await db.user.deleteMany({ where: { id: { in: [a,b,buyer,admin] } } });
    await app.close();
  });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  const root = await app.getUrl();
  const headers = sub => ({ Authorization: 'Bearer ' + jwt.sign({ sub, app_metadata: { roles: [sub === admin ? 'ADMIN' : 'BUYER'] } }, auth) });
  const post = (path, data = {}, user = buyer) => network(root + '/orders' + path, {
    method: 'POST', headers: { ...headers(user), 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const hmac = (key, body) => createHmac('sha256', key).update(body).digest('hex');
  const send = (event, valid = true) => {
    const body = JSON.stringify(event, null, 2);
    return network(root + '/webhooks/razorpay', { method: 'POST', body,
      headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': hmac(valid ? hook : secret, body) } });
  };
  await db.user.createMany({ data: [buyer,a,b,admin].map(id => ({ id })) });
  const make = artisanId => db.product.create({ data: { artisanId, category: 'test', status: 'PUBLISHED',
    availableStock: 10, pricing: { create: { aiRecommendedPrice: artisanId === a ? 10 : 25 } } } });
  const x = await make(a), y = await make(b);
  const buy = async () => {
    const res = await post('', { requestId: randomUUID(), paymentMethod: 'ONLINE', shippingAddress: 'home',
      buyerPhone: '12345', items: [x,y].map(p => ({ productId: p.id, quantity: 1 })) });
    assert.equal(res.status, 201);
    return res.json();
  };
  const find = id => db.order.findUniqueOrThrow({ where: { id } });
  const stock = async () => (await db.product.findUniqueOrThrow({ where: { id: x.id } })).availableStock;
  await t.test('authenticated catalog generation works without a device key', async () => {
    const form = new FormData();
    form.append('image', new Blob(['test'], { type: 'image/jpeg' }), 'photo.jpg');
    const endpoint = root + '/catalog/analyze';
    assert.equal((await network(endpoint, { method: 'POST', body: form })).status, 401);
    const reply = await network(endpoint, { method: 'POST', headers: headers(a), body: form });
    assert.equal(reply.status, 200);
    assert.equal((await reply.json()).title, 'Vase');
  });
  const order = await buy();
  const [first,second] = order.orderIds;
  const gateway = order.payment.razorpayOrderId;
  const pay = payments[gateway];
  const event = { event: 'payment.captured', payload: { payment: { entity: pay } } };
  await t.test('ownership, authorization, currency and total are checked', async () => {
    assert.equal((await post('/' + first + '/reconcile', {}, a)).status, 400);
    const verify = { razorpayOrderId: gateway, razorpayPaymentId: pay.id, razorpaySignature: hmac(secret, gateway + '|' + pay.id) };
    assert.equal((await post('/' + first + '/payment/verify', verify)).status, 400);
    pay.status = 'captured';
    pay.currency = 'USD';
    assert.equal((await post('/' + first + '/reconcile')).status, 400);
    pay.currency = 'INR'; pay.amount--;
    assert.equal((await post('/' + first + '/payment/verify', verify)).status, 400);
    pay.amount++;
    assert.equal((await find(first)).razorpayPaymentId, null);
  });
  await t.test('raw signature checked, missed checkout recovered, replay safe', async () => {
    assert.equal((await send(event, false)).status, 403);
    assert.equal((await send(event)).status, 200);
    assert.equal((await send(event)).status, 200);
    for (const id of order.orderIds) assert.equal((await find(id)).razorpayPaymentId, pay.id);
  });
  await t.test('refund only one seller and restore stock exactly once', async () => {
    assert.equal((await post('/' + first + '/cancel', {}, a)).status, 404);
    const cancel = () => post('/' + first + '/cancel');
    await Promise.all([cancel(), cancel()]);
    assert.equal(refunds, 1);
    const refunded = await find(first);
    assert.equal(refunded.moneyStatus, 'REFUNDED');
    assert.equal(movements[refunded.moneyReference].amount, 1000);
    await send({ event: 'refund.processed', payload: { refund: { entity: movements[refunded.moneyReference] } } });
    assert.equal(await stock(), 10);
    assert.equal((await find(second)).status, 'PENDING');
  });
  await t.test('only admin transfers a delivered share to the mapped linked account', async () => {
    const path = '/' + second + '/settle';
    assert.equal((await post(path, {}, admin)).status, 400);
    const service = app.get(OrdersService);
    for (const status of ['CONFIRMED','SHIPPED','DELIVERED']) await service.updateOrderStatus(second, b, status, []);
    assert.equal((await post(path, {}, buyer)).status, 403);
    assert.equal((await post(path, {}, admin)).status, 201);
    await post(path, {}, admin);
    assert.equal(transfers, 1);
    const transferred = await find(second);
    assert.equal(transferred.moneyStatus, 'TRANSFERRED');
    const transfer = movements[transferred.moneyReference];
    assert.equal(transfer.amount, 2500);
    assert.equal(transfer.recipient, 'acc_mock');
    transfer.settlement_status = 'settled';
    await service.reconcileOutstanding();
    assert.equal((await find(second)).moneyStatus, 'SETTLED');
  });
  await t.test('late online capture after COD switch goes to admin review', async () => {
    const late = await buy();
    const id = late.payment.razorpayOrderId;
    payments[id].status = 'failed';
    assert.equal((await post('/' + late.id + '/payment/cod')).status, 200);
    payments[id].status = 'captured';
    assert.equal((await send({ event: 'order.paid', payload: { order: { entity: { id } } } })).status, 200);
    assert.equal((await find(late.id)).paymentIssue, 'LATE_CAPTURE');
    const queue = user => network(root + '/orders/finance', { headers: headers(user) });
    assert.equal((await queue(buyer)).status, 403);
    const review = await (await queue(admin)).json();
    assert.equal(review.filter(row => row.previousGatewayId === id).length, 2);
    await assert.rejects(app.get(OrdersService).updateOrderStatus(late.id, a, 'CONFIRMED', []));
  });
  await t.test('timeout freezes fulfillment until a verified refund callback arrives', async () => {
    const before = await stock();
    const next = await buy();
    payments[next.payment.razorpayOrderId].status = 'captured';
    const service = app.get(OrdersService);
    await service.reconcileOutstanding();
    timeout = true;
    await post('/' + next.id + '/cancel');
    await post('/' + next.id + '/cancel');
    assert.equal(refunds, 2);
    assert.equal((await find(next.id)).moneyStatus, 'REVIEW');
    await assert.rejects(service.updateOrderStatus(next.id, a, 'CONFIRMED', []));
    const entity = Object.values(movements).find(m => m.notes.kala_order === next.id);
    assert.equal((await send({ event: 'refund.processed', payload: { refund: { entity } } })).status, 200);
    assert.equal((await find(next.id)).moneyStatus, 'REFUNDED');
    assert.equal(await stock(), before);
  });
});
