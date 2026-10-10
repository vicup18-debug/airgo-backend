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

// --- Withdrawing an agreed price, and refunding payments that should not have happened ---

test('customer can withdraw an accepted price before paying', () => {
  const b = booking({ offerStatus: 'Accepted', status: 'Accepted' });
  assert.equal(applyOfferChange(b, 'client', { offerStatus: 'Rejected' }), null);
  assert.equal(b.status, 'Cancelled');
});

test('an accepted price cannot be withdrawn once a payment has started', () => {
  const b = booking({ offerStatus: 'Accepted', status: 'Accepted', paymentReference: 'AGO-1' });
  assert.match(applyOfferChange(b, 'client', { offerStatus: 'Rejected' }), /no open offer/);
  assert.equal(b.status, 'Accepted');
});

const Booking = require('../models/booking');
const axios = require('axios');
const { confirmBookingPayment } = require('../modules/client/routes/booking');

function stubPayments(stored, { alreadyRefunded = false } = {}) {
  const calls = { updates: [], refunds: [] };
  const original = { findById: Booking.findById, updateOne: Booking.updateOne, post: axios.post };
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_stub';
  Booking.findById = async () => stored;
  Booking.updateOne = async (filter, update) => {
    calls.updates.push({ filter, update });
    return { modifiedCount: alreadyRefunded && update.$push ? 0 : 1 };
  };
  axios.post = async (url, body) => {
    calls.refunds.push({ url, body });
    return { data: { status: true, data: { id: 99, status: 'pending' } } };
  };
  const restore = () => {
    Booking.findById = original.findById;
    Booking.updateOne = original.updateOne;
    axios.post = original.post;
  };
  return { calls, restore };
}

test('the same payment reported twice is not processed or refunded again', async () => {
  const stored = { _id: 'b1', status: 'Paid - Escrow Secured', paidReference: 'AGO-A', paymentReference: 'AGO-A' };
  const { calls, restore } = stubPayments(stored);
  try {
    assert.equal(await confirmBookingPayment('b1', 'AGO-A'), stored);
    assert.equal(calls.updates.length, 0);
    assert.equal(calls.refunds.length, 0);
  } finally { restore(); }
});

test('a second successful payment on a paid booking is refunded in full', async () => {
  const stored = { _id: 'b1', status: 'Paid - Escrow Secured', paidReference: 'AGO-A', paymentReference: 'AGO-B' };
  const { calls, restore } = stubPayments(stored);
  try {
    assert.equal(await confirmBookingPayment('b1', 'AGO-B'), stored);
    assert.equal(stored.status, 'Paid - Escrow Secured');
    assert.equal(stored.paidReference, 'AGO-A');
    assert.equal(calls.refunds.length, 1);
    assert.equal(calls.refunds[0].body.transaction, 'AGO-B');
    assert.equal(calls.refunds[0].body.amount, undefined); // full refund
    assert.equal(calls.updates[1].update.$set['duplicatePayments.$.refundId'], '99');
  } finally { restore(); }
});

test('older paid bookings without a recorded paid reference are also protected', async () => {
  const stored = { _id: 'b1', status: 'Completed & Awaiting Disbursement', paymentReference: 'AGO-A' };
  const { calls, restore } = stubPayments(stored);
  try {
    await confirmBookingPayment('b1', 'AGO-OLD');
    assert.equal(calls.refunds[0].body.transaction, 'AGO-OLD');
  } finally { restore(); }
});

test('a duplicate payment is only refunded once when Paystack repeats the webhook', async () => {
  const stored = { _id: 'b1', status: 'Paid - Escrow Secured', paidReference: 'AGO-A' };
  const { calls, restore } = stubPayments(stored, { alreadyRefunded: true });
  try {
    await confirmBookingPayment('b1', 'AGO-B');
    assert.equal(calls.refunds.length, 0);
  } finally { restore(); }
});

test('a payment that lands after the booking was cancelled is refunded and not confirmed', async () => {
  const stored = { _id: 'b1', status: 'Cancelled', paymentReference: 'AGO-A' };
  const { calls, restore } = stubPayments(stored);
  try {
    assert.equal(await confirmBookingPayment('b1', 'AGO-A'), null);
    assert.equal(stored.status, 'Cancelled');
    assert.equal(calls.refunds[0].body.transaction, 'AGO-A');
  } finally { restore(); }
});

test('riders bidding on a delivery do not see the recipient contact details', () => {
    const { requestForDrivers } = require('../services/socketAccess');
    const shown = requestForDrivers({
        clientName: 'Ada Obi', clientPhone: '08011111111', userId: 'u1',
        deliveryDetails: { packageSize: 'Small', fragile: true, recipientName: 'Chidi', recipientPhone: '08022222222', payer: 'dropoff' }
    });
    assert.equal(shown.deliveryDetails.packageSize, 'Small');
    assert.equal(shown.deliveryDetails.payer, 'dropoff');
    assert.equal(shown.deliveryDetails.recipientName, undefined);
    assert.equal(shown.deliveryDetails.recipientPhone, undefined);
    assert.equal(shown.clientPhone, undefined);
});
