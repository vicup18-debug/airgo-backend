const test = require('node:test');
const assert = require('node:assert/strict');
const FlightSettings = require('../models/flightSettings');
const catalog = require('../services/flights/catalog');
const supplier = require('../services/flights/testSupplier');
const flights = require('../services/flights');

const TODAY = '2026-10-30';
const settingsQuery = (doc) => ({ lean: async () => doc });
function useSettings(t, overrides = {}) {
    flights.forgetSettings();
    t.mock.method(FlightSettings, 'findOne', () => settingsQuery({ key: 'flights', ...flights.SETTING_DEFAULTS, ...overrides }));
}
const oneAdult = { adults: 1, children: 0, infants: 0 };

test('airport search finds codes, cities and Nigerian airports first', () => {
    assert.equal(catalog.searchAirports('ABV')[0].code, 'ABV');
    assert.equal(catalog.searchAirports('port')[0].code, 'PHC');
    assert.ok(catalog.searchAirports('london').every(a => a.city === 'London'));
    assert.ok(catalog.isDomesticTrip(['LOS', 'ABV']));
    assert.ok(!catalog.isDomesticTrip(['LOS', 'LHR']));
});

test('the test supplier gives the same flights and prices for the same search', async () => {
    const search = { slices: [{ from: 'LOS', to: 'ABV', date: '2026-11-13' }], passengers: oneAdult, cabin: 'economy' };
    const a = await supplier.search(search, { today: TODAY });
    const b = await supplier.search(search, { today: TODAY });
    assert.ok(a.length > 5);
    assert.deepEqual(a.map(o => [o.id, o.fares[1].total]), b.map(o => [o.id, o.fares[1].total]));
    const again = await supplier.getOffer(a[0].id, { today: TODAY });
    assert.equal(again.fares[1].total, a[0].fares[1].total);
    for (const offer of a) {
        assert.ok(offer.fares[0].total < offer.fares[1].total && offer.fares[1].total < offer.fares[2].total, 'Lite < Standard < Flex');
        assert.ok(new Date(offer.slices[0].arriveAt) > new Date(offer.slices[0].departAt));
    }
});

test('round trips keep one airline and return after the outbound lands', async () => {
    const offers = await supplier.search({
        slices: [{ from: 'LOS', to: 'ABV', date: '2026-11-13' }, { from: 'ABV', to: 'LOS', date: '2026-11-13' }], passengers: oneAdult, cabin: 'economy'
    }, { today: TODAY });
    assert.ok(offers.length);
    for (const offer of offers) {
        assert.equal(offer.slices[0].segments[0].airline.code, offer.slices[1].segments[0].airline.code);
        assert.ok(new Date(offer.slices[1].segments[0].departUtc) > new Date(offer.slices[0].segments.at(-1).arriveUtc));
    }
});

test('routes nobody flies return nothing, international routes need a gateway', async () => {
    assert.equal((await supplier.search({ slices: [{ from: 'KAD', to: 'ENU', date: '2026-11-13' }], passengers: oneAdult, cabin: 'economy' }, { today: TODAY })).length, 0);
    const london = await supplier.search({ slices: [{ from: 'LOS', to: 'LHR', date: '2026-11-13' }], passengers: oneAdult, cabin: 'economy' }, { today: TODAY });
    assert.ok(london.some(o => o.slices[0].stops === 0));
    assert.ok(london.every(o => !o.domestic));
    const abuja = await supplier.search({ slices: [{ from: 'LOS', to: 'ABV', date: '2026-11-13' }], passengers: oneAdult, cabin: 'economy' }, { today: TODAY });
    const domesticAirlines = new Set(catalog.AIRLINES.filter(a => a.domestic).map(a => a.iata || a.code));
    assert.ok(abuja.every(o => domesticAirlines.has(o.airline.code)), 'only Nigerian airlines fly domestic routes');
});

test('searches are checked before they reach the supplier', async (t) => {
    useSettings(t);
    const ok = await flights.validateSearch({ slices: [{ from: 'los', to: 'abv', date: '2026-11-13' }], passengers: { adults: 2, infants: 1 } }, { today: TODAY });
    assert.deepEqual(ok.slices[0], { from: 'LOS', to: 'ABV', date: '2026-11-13' });
    assert.equal(ok.cabin, 'economy');
    const bad = async (body, code) => assert.rejects(flights.validateSearch(body, { today: TODAY }), (e) => e.code === code);
    await bad({ slices: [{ from: 'LOS', to: 'LOS', date: '2026-11-13' }] }, 'SAME_AIRPORT');
    await bad({ slices: [{ from: 'LOS', to: 'ABV', date: '2026-10-01' }] }, 'PAST_DATE');
    await bad({ slices: [{ from: 'LOS', to: 'ABV', date: '2026-11-13' }, { from: 'ABV', to: 'LOS', date: '2026-11-10' }] }, 'DATE_ORDER');
    await bad({ slices: [{ from: 'LOS', to: 'ABV', date: '2026-11-13' }], passengers: { adults: 1, infants: 2 } }, 'INFANTS');
    await bad({ slices: [{ from: 'LOS', to: 'ABV', date: '2026-11-13' }], passengers: { adults: 6, children: 4 } }, 'TOO_MANY');
    await bad({ slices: [{ from: 'XXX', to: 'ABV', date: '2026-11-13' }] }, 'BAD_AIRPORT');
});

async function sampleOffer(t, slices, passengers = oneAdult, overrides) {
    useSettings(t, overrides);
    const [raw] = await supplier.search({ slices, passengers, cabin: 'economy' }, { today: TODAY });
    const settings = await flights.getSettings();
    const fee = (raw.domestic ? settings.serviceFeeDomestic : settings.serviceFeeInternational) * (passengers.adults + passengers.children);
    return { ...raw, serviceFee: { total: fee }, fares: raw.fares.map(f => ({ ...f, fareTotal: f.total, total: f.total + fee })) };
}

test('the price adds seats, bags, protection and Airgo’s fee per ticketed traveller', async (t) => {
    const offer = await sampleOffer(t, [{ from: 'LOS', to: 'ABV', date: '2026-11-13' }], { adults: 2, children: 0, infants: 1 }, { protectionEnabled: true });
    const maps = await supplier.seatMaps(offer, 'lite');
    const free = maps[0].rows.flatMap(r => r.seats).filter(s => s && !s.taken && !s.extraLegroom);
    const priced = await flights.priceSelection({
        offer, fareKey: 'lite',
        seats: [{ sliceIndex: 0, segmentIndex: 0, passengerIndex: 0, seatId: free[0].id }],
        bags: [{ sliceIndex: 0, passengerIndex: 1, optionId: 'bag23' }], protection: true
    });
    assert.equal(priced.price.serviceFee, 2 * 2500);                 // infant on a lap pays no fee
    assert.equal(priced.price.seats, 3500);                          // Lite pays for a standard seat
    assert.equal(priced.price.bags, 14000);
    assert.equal(priced.price.protection, 2 * 4500);
    assert.equal(priced.price.total, priced.price.fare + 3500 + 14000 + 9000 + 5000);
    const taken = maps[0].rows.flatMap(r => r.seats).find(s => s && s.taken);
    await assert.rejects(flights.priceSelection({ offer, fareKey: 'lite', seats: [{ sliceIndex: 0, segmentIndex: 0, passengerIndex: 0, seatId: taken.id }] }), (e) => e.code === 'SEAT_TAKEN');
    await assert.rejects(flights.priceSelection({ offer, fareKey: 'lite', seats: [{ sliceIndex: 0, segmentIndex: 0, passengerIndex: 2, seatId: free[1].id }] }), (e) => e.code === 'BAD_SEAT');
});

test('protection is never charged while it is switched off', async (t) => {
    const offer = await sampleOffer(t, [{ from: 'LOS', to: 'ABV', date: '2026-11-13' }]);
    const priced = await flights.priceSelection({ offer, fareKey: 'standard', protection: true });
    assert.equal(priced.price.protection, 0);
    assert.equal(priced.protection, false);
});

test('travellers must match the booking: ages, names and passports', async (t) => {
    const offer = await sampleOffer(t, [{ from: 'LOS', to: 'ABV', date: '2026-11-13' }], { adults: 1, children: 1, infants: 0 });
    const adult = { givenName: 'Ada', familyName: 'Okafor', dateOfBirth: '1994-03-12', gender: 'f', idType: 'nin' };
    const child = { givenName: 'Obi', familyName: 'Okafor', dateOfBirth: '2018-05-01', gender: 'm' };
    assert.equal(flights.validatePassengers([adult, child], offer).length, 2);
    assert.throws(() => flights.validatePassengers([adult], offer), (e) => e.code === 'BAD_TRAVELLERS');
    assert.throws(() => flights.validatePassengers([adult, { ...child, dateOfBirth: '2010-01-01' }], offer), (e) => e.code === 'BAD_AGE');
    assert.throws(() => flights.validatePassengers([{ ...adult, givenName: 'A1!' }, child], offer), (e) => e.code === 'BAD_NAME');
    assert.throws(() => flights.validatePassengers([{ ...adult, idType: '' }, child], offer), (e) => e.code === 'BAD_ID');

    const intl = await sampleOffer(t, [{ from: 'LOS', to: 'LHR', date: '2026-11-13' }]);
    assert.throws(() => flights.validatePassengers([adult], intl), (e) => e.code === 'BAD_PASSPORT');
    const passport = { ...adult, nationality: 'NG', passportNumber: 'A12345678', passportExpiry: '2026-11-10' };
    assert.throws(() => flights.validatePassengers([passport], intl), (e) => e.code === 'PASSPORT_EXPIRY');
    assert.equal(flights.validatePassengers([{ ...passport, passportExpiry: '2030-01-01' }], intl)[0].passportCountry, 'NG');
});

test('cancelling refunds the fare minus the airline fee, never seats, bags or Airgo’s fee', () => {
    const order = {
        status: 'ticketed', passengers: [{ type: 'adult' }, { type: 'infant' }],
        fare: { conditions: { refundable: true, refundFee: 20000 } },
        price: { fare: 100000, seats: 3500, bags: 14000, protection: 0, serviceFee: 2500, total: 120000 },
        offer: { domestic: true, slices: [{ segments: [{ departUtc: new Date(Date.now() + 48 * 3600000).toISOString() }] }] }
    };
    assert.equal(flights.cancelQuote(order).refund, 80000);
    assert.equal(flights.cancelQuote({ ...order, fare: { conditions: { refundable: false } } }).refund, 0);
    const soon = { ...order, offer: { domestic: true, slices: [{ segments: [{ departUtc: new Date(Date.now() + 3600000).toISOString() }] }] } };
    assert.equal(flights.cancelQuote(soon).cancellable, false);
});

test('online check-in opens 24 hours before and closes 1 hour (domestic) or 3 hours (international) before', () => {
    const depart = new Date('2026-11-13T06:15:00Z');
    const order = { offer: { domestic: true, slices: [{ segments: [{ departUtc: depart.toISOString() }] }] } };
    assert.equal(flights.checkInWindow(order, 0, new Date('2026-11-12T06:00:00Z')).open, false);
    assert.equal(flights.checkInWindow(order, 0, new Date('2026-11-12T07:00:00Z')).open, true);
    assert.equal(flights.checkInWindow(order, 0, new Date('2026-11-13T05:30:00Z')).open, false);
    const intl = { offer: { domestic: false, slices: order.offer.slices } };
    assert.equal(flights.checkInWindow(intl, 0, new Date('2026-11-13T03:30:00Z')).open, false);
});

test('boarding passes carry the seat, boarding time and a barcode', async () => {
    const [offer] = await supplier.search({ slices: [{ from: 'LOS', to: 'ABV', date: '2026-11-13' }], passengers: oneAdult, cabin: 'economy' }, { today: TODAY });
    const order = { offer, supplier: { pnr: 'X7M4QD' }, passengers: [{ givenName: 'Ada', familyName: 'Okafor' }], seats: [{ sliceIndex: 0, segmentIndex: 0, passengerIndex: 0, seatId: '4C' }] };
    const [pass] = await supplier.checkIn({ order, sliceIndex: 0 });
    assert.equal(pass.seat, '4C');
    assert.ok(pass.boardingAt < pass.departAt);
    assert.match(pass.barcode, /^M1OKAFOR\/ADA/);
});

test('the test supplier never takes real money: booking waits while Paystack uses a live key', (t) => {
    const before = process.env.PAYSTACK_SECRET_KEY;
    t.after(() => { if (before === undefined) delete process.env.PAYSTACK_SECRET_KEY; else process.env.PAYSTACK_SECRET_KEY = before; });
    process.env.PAYSTACK_SECRET_KEY = 'sk_live_abc';
    assert.equal(flights.bookingOpen(), false);
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_abc';
    assert.equal(flights.bookingOpen(), true);
});
