const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PrismaClient } = require('@artisan/database');
const { OrdersService } = require('../apps/backend/dist/orders/orders.service');
const { PricingService } = require('../apps/backend/dist/pricing/pricing.service');
const { CatalogService } = require('../apps/backend/dist/catalog/catalog.service');
const { CreateOrderDto } = require('../apps/backend/dist/orders/dto/create-order.dto');
const { plainToInstance } = require('class-transformer');
const { validateSync } = require('class-validator');

test('unit prices and ascending ranges use paise and reject ambiguous inputs', () => {
  const price = s => new PricingService().calculateFromAiRange(s).aiRecommendedPrice;
  assert.equal(price('₹1,200.25'), 1200.25);
  assert.equal(price('INR 1,20,000 to ₹1,30,000'), 125000);
  assert.equal(price('₹450 – ₹650.01'), 550.01);
  for (const bad of ['', undefined, '0', '1.005', '-40', '800 - 500', '₹1,200 for 2 pieces', '1,2', '100000000']) {
    assert.throws(() => price(bad));
  }
});

test('order validation rejects incomplete contact information and fractional quantities', () => {
  const check = data => validateSync(plainToInstance(CreateOrderDto, data), { whitelist: true, forbidNonWhitelisted: true });
  const dto = { shippingAddress: 'home', buyerPhone: '9876543210', items: [{ productId: randomUUID(), quantity: 2, expectedPrice: 14.45 }] };
  assert.equal(check(dto).length, 0);
  assert.ok(check({ ...dto, shippingAddress: ' ' }).length);
  assert.ok(check({ ...dto, buyerPhone: undefined }).length);
  dto.items[0].quantity = 1.5;
  assert.ok(check(dto).length);
});

test('cart retains quantities, exact totals, buyer isolation and unpurchased items', async () => {
  const ts = require('typescript');
  const source = require('fs').readFileSync('apps/mobile/src/store/useCartStore.ts', 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const saved = new Map();
  const storage = { setItem: async (k, v) => saved.set(k, v), getItem: async k => saved.get(k) };
  const api = {};
  new Function('require', 'exports', outputText)(name => name.includes('async-storage') ? { default: storage } : require(name), api);
  const cart = api.useCartStore.getState;
  await api.loadCart('a');
  cart().addToCart({ id: 'x', price: 0.1 }, 2, 3);
  cart().addToCart({ id: 'x', price: 0.1 }, 2, 3);
  cart().addToCart({ id: 'y', price: 1.25 }, 2, 2);
  cart().addToCart({ id: 'z', price: 5 }, 1, 0);
  cart().updateQuantity('x', 1.5);
  assert.equal(cart().getTotalCount(), 5);
  assert.equal(cart().getTotalAmount(), 2.8);
  assert.deepEqual(api.checkoutLines(cart().items, [
    { id: 'y', pricing: { recommendedPrice: 1.35 } }, { id: 'x', pricing: { recommendedPrice: 0.1 } },
  ]), [
    { productId: 'x', quantity: 3, expectedPrice: 0.1 },
    { productId: 'y', quantity: 2, expectedPrice: 1.35 },
  ]);
  await api.loadCart('b');
  assert.equal(cart().items.length, 0);
  await api.loadCart('a');
  assert.equal(cart().getTotalCount(), 5);
  cart().purchased([{ id: 'x', quantity: 3 }]);
  assert.deepEqual(cart().items.map(i => i.id), ['y']);
});

test('PostgreSQL order lifecycle', { skip: !process.env.PHASE1_TEST_URL }, async t => {
  const url = new URL(process.env.PHASE1_TEST_URL);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname) && url.searchParams.get('schema') === 'kv_phase1');
  const db = new PrismaClient({ datasourceUrl: url.href });
  const buyer = randomUUID(), a = randomUUID(), b = randomUUID();
  const users = [buyer, a, b];
  t.after(async () => {
    await db.order.deleteMany({ where: { buyerId: buyer } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  });
  await db.user.createMany({ data: users.map(id => ({ id })) });
  const product = async (artisanId, availableStock, price, status = 'PUBLISHED') =>
    (await db.product.create({ data: { artisanId, category: 'pottery', availableStock, baseStock: 3, status,
      pricing: price ? { create: { aiRecommendedPrice: price } } : undefined } })).id;
  const stock = async id => (await db.product.findUniqueOrThrow({ where: { id } })).availableStock;
  let gatewayId, charged, releasable = true;
  const service = new OrdersService(db, {
    payments: async id => [{ id: 'paid', order_id: id, amount: Math.round(charged * 100), currency: 'INR', status: 'captured' }],
    isConfigured: () => true, verifySignature: () => true, canRelease: async () => releasable,
    createOrder: async amount => { charged = amount; gatewayId = randomUUID(); return { id: gatewayId }; },
  });
  const catalog = new CatalogService(null, null, null, null, null, db);
  const create = (items, paymentMethod = 'COD', inquiryId) => service.createOrder(buyer,
    { items, paymentMethod, inquiryId, shippingAddress: 'home', buyerPhone: '9876543210' });
  const line = (productId, quantity = 1) => ({ productId, quantity });
  const x = await product(a, 20, 10.25), y = await product(b, 20, 7.1);
  const cart = [line(x, 2), line(y, 3)];
  await t.test('unavailable, duplicate, stale and invalid lines fail without stock loss', async () => {
    for (const bad of [line(x, 4), line(x, 0), line(x, 1.5), line(await product(a, 1, null)),
      line(await product(a, 1, 1, 'ARCHIVED')), line(await product(a, 1, 1, 'IN_REVIEW')),
      { ...line(x), expectedPrice: 100 }]) await assert.rejects(create([line(y), bad]));
    await assert.rejects(create([line(x), line(x)]));
    assert.equal(await stock(y), 20);
    await assert.rejects(catalog.setStock(x, b, 20, 99));
    await assert.rejects(catalog.setStock(x, a, 19, 99));
    await catalog.setStock(x, a, 20, 21);
    assert.equal(await stock(x), 21);
  });
  await t.test('one order per seller, cancellation restores once and sales exclude undelivered COD', async () => {
    const order = await create(cart);
    assert.equal(order.totalAmount, 41.8);
    const orders = await db.order.findMany({ where: { id: { in: order.orderIds } } });
    assert.equal(orders.length, 2);
    assert.equal(Number(orders.find(o => o.artisanId === b).totalAmount), 21.3);
    const id = orders.find(o => o.artisanId === a).id;
    assert.equal(await stock(x), 19);
    assert.equal((await service.getArtisanAnalytics(a)).totalRevenue, 0);
    const cancel = () => service.updateOrderStatus(id, a, 'CANCELLED', []);
    await cancel();
    await assert.rejects(cancel());
    assert.equal(await stock(x), 21);
    assert.equal(await stock(y), 17);
    for (const status of ['CONFIRMED','SHIPPED','DELIVERED']) {
      await service.updateOrderStatus(orders.find(o => o.artisanId === b).id, b, status, []);
    }
    assert.equal((await service.getArtisanAnalytics(b)).totalRevenue, 21.3);
  });
  await t.test('concurrent last-unit checkout has one winner and rolls back other lines', async () => {
    const ids = [await product(a, 5, 10), await product(b, 5, 10)].sort();
    await catalog.setStock(ids[1], b, 5, 1).catch(() => catalog.setStock(ids[1], a, 5, 1));
    const buy = () => create(ids.map(id => line(id)));
    const results = await Promise.allSettled([buy(), buy()]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(await stock(ids[0]), 4);
    assert.equal(await stock(ids[1]), 0);
  });
  await t.test('one payment covers every seller, verification is repeatable', async () => {
    const order = await create(cart, 'ONLINE');
    assert.equal(charged, 41.8);
    assert.equal(order.payment.amount, 4180);
    await assert.rejects(service.updateOrderStatus(order.id, a, 'CONFIRMED', []));
    const verify = () => service.verifyPayment(order.id, buyer, { razorpayOrderId: gatewayId, razorpayPaymentId: 'paid', razorpaySignature: 'test' });
    await verify();
    assert.equal((await verify()).totalAmount, 41.8);
    assert.equal(await db.order.count({ where: { razorpayOrderId: gatewayId, razorpayPaymentId: 'paid' } }), 2);
    await assert.rejects(service.switchToCashOnDelivery(order.id, buyer));
  });
  await t.test('switching to COD updates the whole checkout', async () => {
    const order = await create(cart, 'ONLINE');
    await service.switchToCashOnDelivery(order.id, buyer);
    assert.equal(await db.order.count({ where: { id: { in: order.orderIds }, razorpayOrderId: null, reservedUntil: null } }), 2);
  });
  await t.test('expired online reservations release once only after gateway check', async () => {
    const before = await stock(x);
    const order = await create(cart, 'ONLINE');
    await db.order.updateMany({ where: { id: { in: order.orderIds } }, data: { reservedUntil: new Date(0) } });
    releasable = false;
    await service.expireReservations();
    assert.equal(await stock(x), before - 2);
    releasable = true;
    await service.expireReservations();
    await service.expireReservations();
    assert.equal(await stock(x), before);
    await assert.rejects(service.switchToCashOnDelivery(order.id, buyer));
  });
  await t.test('replayed request after a lost response cannot debit twice', async () => {
    const before = await stock(x);
    const dto = { requestId: randomUUID(), items: cart, shippingAddress: 'home', buyerPhone: '9876543210' };
    const order = await service.createOrder(buyer, dto);
    const retry = await service.createOrder(buyer, dto);
    assert.deepEqual(retry.orderIds.sort(), order.orderIds.sort());
    assert.equal(await stock(x), before - 2);
  });
  await t.test('accepted made-to-order quote locks quantity and price without retail stock', async () => {
    const before = await stock(x);
    const quote = await db.b2BInquiry.create({ data: { b2bBuyerId: buyer, artisanId: a, productId: x,
      requestedQuantity: 50, agreedPrice: 6.50, status: 'ACCEPTED' } });
    const order = await create([], 'COD', quote.id);
    assert.equal(order.totalAmount, 325);
    await assert.rejects(create([], 'COD', quote.id));
    assert.equal(await stock(x), before);
  });
});
