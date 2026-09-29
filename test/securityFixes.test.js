process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const { applyOfferChange } = require('../modules/client/routes/booking');
const { identifySocket, canJoinPersonalRoom, canJoinBookingRoom, requestForDrivers } = require('../services/socketAccess');
const { getJwtSecret } = require('../utils/jwtSecret');

const booking = (fields) => ({ status: 'Pending Escrow', offerStatus: 'Pending Partner', totalPrice: '4000', ...fields });

test('customer accepting a driver counter pays the driver counter price, not a price they send', () => {
  const b = booking({ offerStatus: 'Pending Client', counterPrice: '4300', totalPrice: '4300' });
  assert.equal(applyOfferChange(b, 'client', { offerStatus: 'Accepted', totalPrice: '10' }), null);
  assert.equal(b.totalPrice, '4300');
  assert.equal(b.status, 'Accepted');
  assert.equal(b.commissionAmount, Math.round(4300 * 0.11));
});

test('customer cannot accept their own counter before the driver answers', () => {
  const b = booking({ offerStatus: 'Pending Partner' });
  assert.match(applyOfferChange(b, 'client', { offerStatus: 'Accepted' }), /no offer waiting/);
  assert.equal(b.status, 'Pending Escrow');
});

test('driver accepting a customer counter keeps the customer price', () => {
  const b = booking({ offerStatus: 'Pending Partner', totalPrice: '4000' });
  assert.equal(applyOfferChange(b, 'partner', { offerStatus: 'Accepted' }), null);
  assert.equal(b.totalPrice, '4000');
  assert.equal(b.offerStatus, 'Accepted');
});

test('driver counter sets the counter price and waits for the customer', () => {
  const b = booking({ offerStatus: 'Pending Partner' });
  assert.equal(applyOfferChange(b, 'partner', { offerStatus: 'Pending Client', counterPrice: '4300' }), null);
  assert.equal(b.counterPrice, '4300');
  assert.equal(b.totalPrice, '4300');
  assert.equal(b.offerStatus, 'Pending Client');
});

test('offers cannot change once a booking is paid or the trip has started', () => {
  for (const status of ['Paid - Escrow Secured', 'Trip Started', 'Completed']) {
    const b = booking({ status, offerStatus: 'Pending Client', counterPrice: '9000' });
    assert.match(applyOfferChange(b, 'partner', { offerStatus: 'Pending Client', counterPrice: '9000' }), /can no longer change/);
    assert.match(applyOfferChange(b, 'client', { offerStatus: 'Accepted' }), /can no longer change/);
  }
});

test('customer counter goes back to the owner and cannot be paid until accepted', () => {
  const b = booking({ offerStatus: 'Pending Client', counterPrice: '270000', totalPrice: '270000' });
  assert.equal(applyOfferChange(b, 'client', { offerStatus: 'Pending Partner', counterPrice: '240000' }), null);
  assert.equal(b.offerStatus, 'Pending Partner');
  assert.equal(b.totalPrice, '240000');
  assert.match(applyOfferChange(b, 'client', { offerStatus: 'Accepted' }), /no offer waiting/);
});

test('customer cannot counter when no owner price is waiting', () => {
  const b = booking({ offerStatus: 'Pending Partner' });
  assert.match(applyOfferChange(b, 'client', { offerStatus: 'Pending Partner', counterPrice: '1' }), /no owner price to counter/);
});

test('driver alerts do not include customer contact details', () => {
  const view = requestForDrivers({ clientName: 'Sarah Adebayo', clientEmail: 'sarah@x.com', clientPhone: '0803', userId: 'u1', fromAddress: 'Wuse 2' });
  assert.equal(view.clientName, 'Sarah A.');
  assert.equal(view.clientEmail, undefined);
  assert.equal(view.clientPhone, undefined);
  assert.equal(view.userId, undefined);
  assert.equal(view.fromAddress, 'Wuse 2');
});

const fakeSocket = (token) => ({ handshake: { auth: token ? { token } : {} }, data: {} });

test('sockets with a valid login token are identified; invalid tokens are rejected', () => {
  const ok = fakeSocket(jwt.sign({ userId: 'abc' }, getJwtSecret()));
  identifySocket(ok, (err) => assert.equal(err, undefined));
  assert.equal(ok.data.userId, 'abc');
  const bad = fakeSocket(jwt.sign({ userId: 'abc' }, 'wrong-secret'));
  identifySocket(bad, (err) => assert.match(String(err), /Invalid token/));
});

test('identified sockets can only join their own personal room', async () => {
  const s = fakeSocket(); s.data.userId = 'me'; s.data.user = { role: 'client' };
  assert.equal(await canJoinPersonalRoom(s, 'me'), true);
  assert.equal(await canJoinPersonalRoom(s, 'someone-else'), false);
  assert.equal(await canJoinBookingRoom(s, 'not-an-object-id'), false);
});

test('anonymous sockets keep working until SOCKET_AUTH_REQUIRED=true', async () => {
  const s = fakeSocket();
  delete process.env.SOCKET_AUTH_REQUIRED;
  assert.equal(await canJoinPersonalRoom(s, 'anyone'), true);
  process.env.SOCKET_AUTH_REQUIRED = 'true';
  assert.equal(await canJoinPersonalRoom(s, 'anyone'), false);
  identifySocket(fakeSocket(), (err) => assert.match(String(err), /Authentication required/));
  delete process.env.SOCKET_AUTH_REQUIRED;
});

test('there is no default JWT secret outside development and test', () => {
  const saved = { secret: process.env.JWT_SECRET, env: process.env.NODE_ENV };
  delete process.env.JWT_SECRET; process.env.NODE_ENV = 'production';
  assert.throws(() => getJwtSecret(), /JWT_SECRET is not set/);
  process.env.JWT_SECRET = saved.secret; process.env.NODE_ENV = saved.env;
});
