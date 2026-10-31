const crypto = require('crypto');
const catalog = require('./catalog');
const paystack = require('./paystack');
const FlightOrder = require('../../models/flightOrder');
const FlightSettings = require('../../models/flightSettings');
const { generateBookingRef } = require('../../utils/bookingRef');

// Flight bookings: search, prices, booking, payment, tickets, cancellation and check-in. The airline
// content comes from a supplier (FLIGHT_SUPPLIER); only the built-in test supplier exists today.

class FlightError extends Error {
    constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

// ---------- Supplier ----------
const SUPPLIERS = { test: () => require('./testSupplier') };
function supplierName() { return (process.env.FLIGHT_SUPPLIER || 'test').trim().toLowerCase(); }
function supplier() {
    const load = SUPPLIERS[supplierName()];
    if (!load) throw new FlightError(503, 'SUPPLIER_UNAVAILABLE', 'Flight booking is not available right now.');
    return load();
}
const isTestSupplier = () => supplierName() === 'test';
/**
 * The test supplier never issues real tickets, so it must never take real money: with a live Paystack key
 * customers can search and compare, but booking waits until a real supplier is connected.
 */
function bookingOpen() {
    if (!isTestSupplier()) return true;
    const key = (process.env.PAYSTACK_SECRET_KEY || '').trim();
    return !key || key.startsWith('sk_test_');
}

// ---------- Settings ----------
const SETTING_DEFAULTS = {
    enabled: true, serviceFeeDomestic: 2500, serviceFeeInternational: 10000, protectionEnabled: false,
    protectionDomestic: 4500, protectionInternational: 42000, protectionTermsUrl: '', holdMinutes: 20, maxPassengers: 9
};
let cachedSettings = null;
async function getSettings({ fresh = false } = {}) {
    if (!fresh && cachedSettings && Date.now() - cachedSettings.at < 60000) return cachedSettings.value;
    let doc = await FlightSettings.findOne({ key: 'flights' }).lean();
    if (!doc) {
        try { doc = (await FlightSettings.create({ key: 'flights' })).toObject(); } catch (error) {
            if (error?.code !== 11000) throw error;
            doc = await FlightSettings.findOne({ key: 'flights' }).lean();
        }
    }
    const value = { ...SETTING_DEFAULTS, ...doc };
    cachedSettings = { value, at: Date.now() };
    return value;
}
function forgetSettings() { cachedSettings = null; }

/** What the apps need to know before a search. */
async function publicConfig() {
    const settings = await getSettings();
    return {
        enabled: settings.enabled,
        bookable: settings.enabled && bookingOpen(),
        testMode: isTestSupplier(),
        serviceFee: { domestic: settings.serviceFeeDomestic, international: settings.serviceFeeInternational },
        protection: settings.protectionEnabled
            ? { domestic: settings.protectionDomestic, international: settings.protectionInternational, termsUrl: settings.protectionTermsUrl }
            : null,
        maxPassengers: settings.maxPassengers,
        holdMinutes: settings.holdMinutes
    };
}

// ---------- Dates ----------
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function todayLagos(now = new Date()) { return new Date(now.getTime() + 3600000).toISOString().slice(0, 10); }
function addDays(date, days) {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}
function validDate(value) {
    if (!DATE_RE.test(String(value || ''))) return false;
    const d = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function ageOn(dateOfBirth, onDate) {
    const [by, bm, bd] = dateOfBirth.split('-').map(Number);
    const [y, m, d] = onDate.split('-').map(Number);
    return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

// ---------- Search ----------
const CABINS = ['economy', 'premium_economy', 'business', 'first'];
const int = (value, fallback = 0) => {
    const n = Number(value);
    return Number.isInteger(n) ? n : (value === undefined || value === null || value === '' ? fallback : NaN);
};

/** Checks a search from the app/website and returns it cleaned up. */
async function validateSearch(body = {}, { today = todayLagos() } = {}) {
    const settings = await getSettings();
    const slices = Array.isArray(body.slices) ? body.slices : [];
    if (slices.length < 1 || slices.length > 4) throw new FlightError(400, 'BAD_SEARCH', 'Add between 1 and 4 flights to your search.');
    const clean = slices.map((slice, index) => {
        const from = String(slice?.from || '').toUpperCase();
        const to = String(slice?.to || '').toUpperCase();
        if (!catalog.airport(from)) throw new FlightError(400, 'BAD_AIRPORT', `Choose where flight ${index + 1} leaves from.`);
        if (!catalog.airport(to)) throw new FlightError(400, 'BAD_AIRPORT', `Choose where flight ${index + 1} goes to.`);
        if (from === to) throw new FlightError(400, 'SAME_AIRPORT', 'Leaving from and going to must be different.');
        if (!validDate(slice.date)) throw new FlightError(400, 'BAD_DATE', `Choose a date for flight ${index + 1}.`);
        if (slice.date < today) throw new FlightError(400, 'PAST_DATE', 'That date has already passed.');
        if (slice.date > addDays(today, 330)) throw new FlightError(400, 'FAR_DATE', 'Airlines sell flights up to about 11 months ahead.');
        return { from, to, date: slice.date };
    });
    for (let i = 1; i < clean.length; i++) {
        if (clean[i].date < clean[i - 1].date) throw new FlightError(400, 'DATE_ORDER', 'Each flight must be on or after the one before it.');
    }
    const p = body.passengers || {};
    const passengers = { adults: int(p.adults, 1), children: int(p.children, 0), infants: int(p.infants, 0) };
    if (![passengers.adults, passengers.children, passengers.infants].every(n => Number.isInteger(n) && n >= 0)) {
        throw new FlightError(400, 'BAD_PASSENGERS', 'Check the number of travellers.');
    }
    if (passengers.adults < 1) throw new FlightError(400, 'NO_ADULT', 'At least one adult must travel.');
    if (passengers.infants > passengers.adults) throw new FlightError(400, 'INFANTS', 'Each infant must sit on an adult’s lap.');
    if (passengers.adults + passengers.children + passengers.infants > settings.maxPassengers) {
        throw new FlightError(400, 'TOO_MANY', `Book up to ${settings.maxPassengers} travellers at a time.`);
    }
    const cabin = CABINS.includes(body.cabin) ? body.cabin : 'economy';
    return { slices: clean, passengers, cabin };
}

const ticketed = (passengers) => passengers.adults + passengers.children;

/** Adds Airgo's fee to every fare so the price shown is the price paid. */
function withFees(offer, settings) {
    const feeEach = offer.domestic ? settings.serviceFeeDomestic : settings.serviceFeeInternational;
    const fee = feeEach * ticketed(offer.passengers);
    const travellers = offer.passengers.adults + offer.passengers.children + offer.passengers.infants;
    return {
        ...offer,
        serviceFee: { each: feeEach, total: fee },
        fares: offer.fares.map(fare => ({ ...fare, fareTotal: fare.total, total: fare.total + fee, perTraveller: Math.round((fare.total + fee) / travellers) })),
        includesCheckedBag: offer.fares[0].conditions.checkedBags > 0
    };
}

function tagOffers(offers) {
    if (!offers.length) return offers;
    const price = (o) => o.fares[0].total;
    const minutes = (o) => o.slices.reduce((sum, s) => sum + s.durationMinutes, 0);
    const minPrice = Math.min(...offers.map(price));
    const minMinutes = Math.min(...offers.map(minutes));
    const score = (o) => price(o) / minPrice + 0.6 * minutes(o) / minMinutes + 0.25 * o.slices.reduce((n, s) => n + s.stops, 0);
    const best = offers.reduce((a, b) => score(b) < score(a) ? b : a);
    const cheapest = offers.reduce((a, b) => price(b) < price(a) ? b : a);
    const fastest = offers.reduce((a, b) => minutes(b) < minutes(a) || (minutes(b) === minutes(a) && price(b) < price(a)) ? b : a);
    return offers.map(o => ({
        ...o,
        totalMinutes: minutes(o),
        score: Math.round(score(o) * 1000) / 1000,
        tags: [o === best ? 'best' : null, o === cheapest ? 'cheapest' : null, o === fastest ? 'fastest' : null].filter(Boolean)
    })).sort((a, b) => a.score - b.score);
}

/** Search with prices including fees, tags, a ±2 day price strip and a price insight. */
async function searchFlights(search, { today = todayLagos(), strip = true } = {}) {
    const settings = await getSettings();
    if (!settings.enabled) throw new FlightError(503, 'FLIGHTS_OFF', 'Flight booking is paused right now. Please try again later.');
    const sup = supplier();
    const raw = await sup.search(search, { today });
    const offers = tagOffers(raw.map(offer => withFees(offer, settings)));
    const lowest = offers.length ? Math.min(...offers.map(o => o.fares[0].total)) : null;

    // Prices for the same trip a couple of days either side (cheap for the test supplier only).
    let dates = [];
    if (strip && isTestSupplier()) {
        for (let shift = -2; shift <= 2; shift++) {
            const date = addDays(search.slices[0].date, shift);
            if (date < today) continue;
            if (search.slices[1] && date > search.slices[1].date) continue;
            if (shift === 0) { dates.push({ date, lowest }); continue; }
            const shifted = { ...search, slices: search.slices.map((s, i) => i === 0 ? { ...s, date } : s) };
            const other = (await sup.search(shifted, { today })).map(o => withFees(o, settings));
            dates.push({ date, lowest: other.length ? Math.min(...other.map(o => o.fares[0].total)) : null });
        }
    }
    const priced = dates.filter(d => d.lowest);
    let insight = null;
    if (lowest && priced.length >= 3) {
        const avg = priced.reduce((sum, d) => sum + d.lowest, 0) / priced.length;
        const level = lowest <= Math.min(...priced.map(d => d.lowest)) * 1.02 ? 'low' : lowest >= avg * 1.08 ? 'high' : 'typical';
        insight = { level, lowest, average: Math.round(avg), difference: Math.round(Math.abs(avg - lowest)) };
    }
    const nearby = offers.length ? [] : await suggestAlternatives(search, { today });
    return { search, offers, lowest, dates, insight, nearby, testMode: isTestSupplier(), count: offers.length };
}

/** When nothing flies: nearby airports and other dates that do. */
async function suggestAlternatives(search, { today }) {
    const sup = supplier();
    const suggestions = [];
    const first = search.slices[0];
    const oneWay = (from, to, date) => ({ ...search, slices: [{ from, to, date }] });
    for (const shift of [1, 2, 3, -1, 4, 5, 7]) {
        const date = addDays(first.date, shift);
        if (date < today) continue;
        const found = await sup.search(oneWay(first.from, first.to, date), { today });
        if (found.length) suggestions.push({ kind: 'date', from: first.from, to: first.to, date, stops: Math.min(...found.map(o => o.slices[0].stops)), lowest: Math.min(...found.map(o => o.fares[0].total)) });
        if (suggestions.filter(s => s.kind === 'date').length >= 2) break;
    }
    const swaps = [
        ...catalog.nearbyAirports(first.from, 260).map(a => ({ from: a.code, to: first.to })),
        ...catalog.nearbyAirports(first.to, 260).map(a => ({ from: first.from, to: a.code }))
    ];
    for (const swap of swaps.slice(0, 6)) {
        if (swap.from === swap.to) continue;
        const found = await sup.search(oneWay(swap.from, swap.to, first.date), { today });
        if (found.length) {
            suggestions.push({ kind: 'airport', ...swap, date: first.date, stops: Math.min(...found.map(o => o.slices[0].stops)), lowest: Math.min(...found.map(o => o.fares[0].total)) });
        }
        if (suggestions.filter(s => s.kind === 'airport').length >= 2) break;
    }
    const settings = await getSettings();
    const domestic = catalog.isDomesticTrip([first.from, first.to]);
    const fee = (domestic ? settings.serviceFeeDomestic : settings.serviceFeeInternational) * ticketed(search.passengers);
    return suggestions.map(s => ({ ...s, lowest: s.lowest + fee }));
}

async function fareCalendar({ from, to, month }, { today = todayLagos() } = {}) {
    from = String(from || '').toUpperCase(); to = String(to || '').toUpperCase();
    if (!catalog.airport(from) || !catalog.airport(to) || from === to) throw new FlightError(400, 'BAD_AIRPORT', 'Choose two different airports.');
    if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw new FlightError(400, 'BAD_MONTH', 'Choose a month.');
    const sup = supplier();
    if (!sup.lowestFares) return { from, to, month, days: {}, available: false };
    const settings = await getSettings();
    const fee = catalog.isDomesticTrip([from, to]) ? settings.serviceFeeDomestic : settings.serviceFeeInternational;
    const days = await sup.lowestFares(from, to, month, { today });
    const withFee = Object.fromEntries(Object.entries(days).map(([date, price]) => [date, price === null ? null : price + fee]));
    const prices = Object.values(withFee).filter(Boolean).sort((a, b) => a - b);
    const low = prices[Math.floor(prices.length * 0.3)] || 0;
    const high = prices[Math.floor(prices.length * 0.75)] || 0;
    return {
        from, to, month, available: true,
        days: Object.fromEntries(Object.entries(withFee).map(([date, price]) => [date, price === null ? null : { price, level: price <= low ? 'low' : price >= high ? 'high' : 'typical' }]))
    };
}

async function loadOffer(offerId, { today = todayLagos() } = {}) {
    const settings = await getSettings();
    const offer = await supplier().getOffer(String(offerId || ''), { today });
    if (!offer) throw new FlightError(410, 'OFFER_GONE', 'This fare is no longer available. Please search again.');
    if (offer.slices[0].segments[0].departUtc && new Date(offer.slices[0].segments[0].departUtc) < new Date(Date.now() + 2 * 3600000)) {
        throw new FlightError(410, 'TOO_LATE', 'This flight leaves too soon to book online.');
    }
    return withFees(offer, settings);
}

async function offerExtras(offer, fareKey) {
    const settings = await getSettings();
    const sup = supplier();
    const fare = offer.fares.find(f => f.key === fareKey) || offer.fares[0];
    const [seatMaps, bags] = await Promise.all([sup.seatMaps(offer, fare.key), sup.bagOptions(offer)]);
    return {
        fareKey: fare.key,
        seatMaps,
        bags,
        protection: settings.protectionEnabled ? {
            perTraveller: offer.domestic ? settings.protectionDomestic : settings.protectionInternational,
            termsUrl: settings.protectionTermsUrl
        } : null
    };
}

// ---------- Prices ----------
/** Works out what everything costs (and checks the seats and bags chosen). */
async function priceSelection({ offer, fareKey, seats = [], bags = [], protection = false }) {
    const settings = await getSettings();
    const fare = offer.fares.find(f => f.key === fareKey);
    if (!fare) throw new FlightError(400, 'BAD_FARE', 'Choose a fare.');
    const seatable = ticketed(offer.passengers);
    const sup = supplier();

    let seatLines = [];
    if (Array.isArray(seats) && seats.length) {
        const maps = await sup.seatMaps(offer, fare.key);
        const used = new Set();
        seatLines = seats.map(choice => {
            const sliceIndex = int(choice?.sliceIndex); const segmentIndex = int(choice?.segmentIndex); const passengerIndex = int(choice?.passengerIndex);
            const map = maps.find(m => m.sliceIndex === sliceIndex && m.segmentIndex === segmentIndex);
            if (!map || !(passengerIndex >= 0 && passengerIndex < seatable)) throw new FlightError(400, 'BAD_SEAT', 'Choose seats again.');
            const seat = map.rows.flatMap(r => r.seats).find(s => s && s.id === String(choice.seatId || '').toUpperCase());
            if (!seat || seat.taken) throw new FlightError(409, 'SEAT_TAKEN', `Seat ${choice.seatId} on ${map.flightNumber} is no longer free. Choose another.`);
            const key = `${sliceIndex}:${segmentIndex}:${seat.id}`;
            const who = `${sliceIndex}:${segmentIndex}:p${passengerIndex}`;
            if (used.has(key) || used.has(who)) throw new FlightError(400, 'BAD_SEAT', 'Each traveller needs their own seat.');
            used.add(key); used.add(who);
            return { sliceIndex, segmentIndex, passengerIndex, seatId: seat.id, price: seat.price };
        });
    }
    let bagLines = [];
    if (Array.isArray(bags) && bags.length) {
        const options = await sup.bagOptions(offer);
        const used = new Set();
        bagLines = bags.map(choice => {
            const sliceIndex = int(choice?.sliceIndex); const passengerIndex = int(choice?.passengerIndex);
            const slice = options.find(o => o.sliceIndex === sliceIndex);
            const option = slice?.options.find(o => o.id === choice?.optionId);
            if (!option || !(passengerIndex >= 0 && passengerIndex < seatable)) throw new FlightError(400, 'BAD_BAG', 'Choose bags again.');
            const who = `${sliceIndex}:p${passengerIndex}`;
            if (used.has(who)) throw new FlightError(400, 'BAD_BAG', 'One extra bag per traveller per flight.');
            used.add(who);
            return { sliceIndex, passengerIndex, optionId: option.id, kg: option.kg, price: option.price };
        });
    }
    const protectionOn = Boolean(protection) && settings.protectionEnabled;
    const protectionPrice = protectionOn ? (offer.domestic ? settings.protectionDomestic : settings.protectionInternational) * seatable : 0;
    const price = {
        fare: fare.fareTotal,
        seats: seatLines.reduce((sum, s) => sum + s.price, 0),
        bags: bagLines.reduce((sum, b) => sum + b.price, 0),
        protection: protectionPrice,
        serviceFee: offer.serviceFee.total,
        currency: 'NGN'
    };
    price.total = price.fare + price.seats + price.bags + price.protection + price.serviceFee;
    return { fare, seats: seatLines, bags: bagLines, protection: protectionOn, price };
}

// ---------- Travellers ----------
const NAME_RE = /^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ' -]{0,39}$/;
const TITLES = ['Mr', 'Mrs', 'Ms', 'Miss', 'Dr', 'Master'];
const ID_TYPES = ['nin', 'passport', 'drivers_licence', 'voters_card'];

function validatePassengers(list, offer) {
    if (!Array.isArray(list)) throw new FlightError(400, 'BAD_TRAVELLERS', 'Add the travellers’ details.');
    const expected = [
        ...Array(offer.passengers.adults).fill('adult'),
        ...Array(offer.passengers.children).fill('child'),
        ...Array(offer.passengers.infants).fill('infant')
    ];
    if (list.length !== expected.length) throw new FlightError(400, 'BAD_TRAVELLERS', `Add details for all ${expected.length} travellers.`);
    const firstDate = offer.slices[0].departAt.slice(0, 10);
    const lastDate = offer.slices[offer.slices.length - 1].departAt.slice(0, 10);
    return list.map((p, index) => {
        const label = `Traveller ${index + 1}`;
        const type = expected[index];
        if (p?.type && p.type !== type) throw new FlightError(400, 'BAD_TRAVELLERS', `${label} should be an ${type}.`);
        const givenName = String(p?.givenName || '').trim().replace(/\s+/g, ' ');
        const familyName = String(p?.familyName || '').trim().replace(/\s+/g, ' ');
        if (!NAME_RE.test(givenName)) throw new FlightError(400, 'BAD_NAME', `${label}: enter the first name as on the ID.`);
        if (!NAME_RE.test(familyName)) throw new FlightError(400, 'BAD_NAME', `${label}: enter the surname as on the ID.`);
        const dateOfBirth = String(p?.dateOfBirth || '');
        if (!validDate(dateOfBirth) || dateOfBirth > firstDate) throw new FlightError(400, 'BAD_DOB', `${label}: enter a valid date of birth.`);
        const age = ageOn(dateOfBirth, lastDate);
        if (type === 'adult' && ageOn(dateOfBirth, firstDate) < 12) throw new FlightError(400, 'BAD_AGE', `${label} must be 12 or older to travel as an adult.`);
        if (type === 'child' && (age < 2 || ageOn(dateOfBirth, firstDate) > 11)) throw new FlightError(400, 'BAD_AGE', `${label} must be 2–11 years old to travel as a child.`);
        if (type === 'infant' && age >= 2) throw new FlightError(400, 'BAD_AGE', `${label} must be under 2 for the whole trip to travel as an infant.`);
        const gender = p?.gender === 'm' || p?.gender === 'f' ? p.gender : null;
        if (!gender) throw new FlightError(400, 'BAD_GENDER', `${label}: choose a gender as on the ID.`);
        const title = TITLES.includes(p?.title) ? p.title : '';
        const clean = { type, title, givenName, familyName, dateOfBirth, gender, idType: '', idNumber: '', nationality: '', passportNumber: '', passportCountry: '', passportExpiry: '' };
        if (offer.domestic) {
            if (type === 'adult') {
                clean.idType = ID_TYPES.includes(p?.idType) ? p.idType : '';
                if (!clean.idType) throw new FlightError(400, 'BAD_ID', `${label}: choose the ID you'll show at the airport.`);
                clean.idNumber = String(p?.idNumber || '').trim().toUpperCase().replace(/\s+/g, '').slice(0, 30);
                if (clean.idNumber && !/^[A-Z0-9-]{4,30}$/.test(clean.idNumber)) throw new FlightError(400, 'BAD_ID', `${label}: check the ID number.`);
            }
        } else {
            clean.nationality = String(p?.nationality || '').toUpperCase();
            clean.passportNumber = String(p?.passportNumber || '').trim().toUpperCase().replace(/\s+/g, '');
            clean.passportCountry = String(p?.passportCountry || clean.nationality).toUpperCase();
            clean.passportExpiry = String(p?.passportExpiry || '');
            if (!/^[A-Z]{2}$/.test(clean.nationality)) throw new FlightError(400, 'BAD_PASSPORT', `${label}: choose a nationality.`);
            if (!/^[A-Z0-9]{6,12}$/.test(clean.passportNumber)) throw new FlightError(400, 'BAD_PASSPORT', `${label}: enter the passport number.`);
            if (!/^[A-Z]{2}$/.test(clean.passportCountry)) throw new FlightError(400, 'BAD_PASSPORT', `${label}: choose the country that issued the passport.`);
            if (!validDate(clean.passportExpiry) || clean.passportExpiry <= lastDate) {
                throw new FlightError(400, 'PASSPORT_EXPIRY', `${label}: the passport must still be valid after the last flight.`);
            }
            clean.idType = 'passport';
        }
        return clean;
    });
}

function validateContact(contact = {}) {
    const email = String(contact.email || '').trim().toLowerCase();
    const digits = String(contact.phone || '').replace(/[^\d+]/g, '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new FlightError(400, 'BAD_EMAIL', 'Enter the email for the e-ticket.');
    if (!/^\+?\d{10,15}$/.test(digits)) throw new FlightError(400, 'BAD_PHONE', 'Enter a phone number for flight updates.');
    return { email, phone: digits };
}

// ---------- Orders ----------
async function uniqueRef() {
    for (let i = 0; i < 5; i++) {
        const ref = generateBookingRef();
        if (!await FlightOrder.exists({ ref })) return ref;
    }
    return `${generateBookingRef()}${crypto.randomBytes(1).toString('hex').toUpperCase()}`;
}

/** Creates the booking and holds the seats; the customer pays next. */
async function createOrder(user, body = {}) {
    const settings = await getSettings();
    if (!settings.enabled) throw new FlightError(503, 'FLIGHTS_OFF', 'Flight booking is paused right now. Please try again later.');
    if (!bookingOpen()) throw new FlightError(503, 'BOOKING_SOON', 'Flight booking opens soon. You can compare fares now.');
    const offer = await loadOffer(body.offerId);
    const passengers = validatePassengers(body.passengers, offer);
    const contact = validateContact(body.contact);
    const priced = await priceSelection({ offer, fareKey: body.fareKey, seats: body.seats, bags: body.bags, protection: body.protection });
    const held = await supplier().createOrder({ offer, fare: priced.fare, passengers, seats: priced.seats, bags: priced.bags });
    const ourHold = new Date(Date.now() + settings.holdMinutes * 60000);
    const holdExpiresAt = held.holdExpiresAt && new Date(held.holdExpiresAt) < ourHold ? new Date(held.holdExpiresAt) : ourHold;
    const { fares: _fares, serviceFee: _fee, tags: _tags, score: _score, ...offerSnapshot } = offer;
    const order = await FlightOrder.create({
        ref: await uniqueRef(),
        userId: String(user._id),
        supplier: { name: supplierName(), orderId: held.supplierOrderId, pnr: held.pnr || '' },
        offerId: offer.id,
        offer: offerSnapshot,
        fare: { key: priced.fare.key, name: priced.fare.name, conditions: priced.fare.conditions, lines: priced.fare.lines },
        passengers, contact,
        seats: priced.seats, bags: priced.bags, protection: priced.protection,
        rideReminder: Boolean(body.rideReminder),
        price: priced.price,
        holdExpiresAt,
        firstDepartureAt: new Date(offer.slices[0].segments[0].departUtc)
    });
    return order;
}

const PAID_STATES = ['ticketing', 'ticketed', 'ticket_failed', 'cancelled'];

/** Opens Paystack for an unpaid booking. */
async function startPayment(order, { method = 'Bank transfer', callbackUrl } = {}) {
    if (!bookingOpen()) throw new FlightError(503, 'BOOKING_SOON', 'Flight booking opens soon. You can compare fares now.');
    if (PAID_STATES.includes(order.status)) throw new FlightError(409, 'ALREADY_PAID', 'This booking has already been paid.');
    if (order.status === 'expired' || (order.holdExpiresAt && order.holdExpiresAt < new Date())) {
        await expireOrder(order);
        throw new FlightError(410, 'HOLD_EXPIRED', 'The time to pay ran out and the seats were released. Please search again.');
    }
    if (method && !(method in paystack.CHANNELS)) throw new FlightError(400, 'BAD_METHOD', 'Choose a payment method.');
    if (method === 'Airgo wallet') throw new FlightError(400, 'BAD_METHOD', 'Paying from your Airgo wallet is not available for flights yet.');
    const previous = order.payment?.reference || '';
    if (previous) {
        const check = await paystack.verify(previous);
        if (check.status === 'success') {
            await fulfilPayment(previous, check.amountKobo, check.paidAt);
            throw new FlightError(409, 'ALREADY_PAID', 'This booking has already been paid.');
        }
        if (!['failed', 'abandoned', 'reversed', 'not_found'].includes(check.status)) {
            throw new FlightError(409, 'PAYMENT_PENDING', 'Your last payment is still being processed. Please wait a few minutes and try again.');
        }
    }
    const reference = `AGF-${order._id}-${crypto.randomBytes(4).toString('hex')}`;
    const claimed = await FlightOrder.findOneAndUpdate(
        { _id: order._id, status: 'awaiting_payment', 'payment.reference': previous },
        previous
            ? { $set: { 'payment.reference': reference, 'payment.method': method }, $push: { 'payment.previousReferences': previous } }
            : { $set: { 'payment.reference': reference, 'payment.method': method } },
        { returnDocument: 'after' });
    if (!claimed) throw new FlightError(409, 'PAYMENT_BUSY', 'Payment is already being opened. Please try again.');
    const checkout = await paystack.initialize({
        email: order.contact.email, amountKobo: order.price.total * 100, reference, method, callbackUrl,
        metadata: { purpose: 'flight-order', flightOrderId: String(order._id), ref: order.ref }
    });
    return { orderId: String(order._id), reference, amount: order.price.total, ...checkout };
}

/**
 * Payment confirmed (webhook or the app asking): issue the tickets. Safe to call more than once.
 * Returns the order, or null when the reference isn't a flight payment.
 */
async function fulfilPayment(reference, amountKobo, paidAt = new Date()) {
    const order = await FlightOrder.findOne({ $or: [{ 'payment.reference': reference }, { 'payment.previousReferences': reference }] });
    if (!order) return null;
    if (PAID_STATES.includes(order.status)) return order;
    if (Number(amountKobo) !== order.price.total * 100) {
        console.error(`Flight ${order.ref}: paid ${amountKobo} kobo, expected ${order.price.total * 100}.`);
        await FlightOrder.updateOne({ _id: order._id }, { $set: { 'supplier.error': `Payment amount ${amountKobo / 100} did not match the booking total.` } });
        return order;
    }
    const claimed = await FlightOrder.findOneAndUpdate(
        { _id: order._id, status: { $in: ['awaiting_payment', 'expired'] } },
        { $set: { status: 'ticketing', 'payment.paidAt': paidAt || new Date(), 'payment.amount': order.price.total, 'payment.reference': reference } },
        { returnDocument: 'after' });
    if (!claimed) return FlightOrder.findById(order._id);
    return issueTickets(claimed);
}

async function issueTickets(order) {
    try {
        const tickets = await supplier().issueTickets({ order });
        const set = { status: 'ticketed', ticketedAt: new Date(), 'supplier.error': '' };
        for (const t of tickets) set[`passengers.${t.passengerIndex}.ticketNumber`] = t.ticketNumber;
        const done = await FlightOrder.findOneAndUpdate({ _id: order._id, status: 'ticketing' }, { $set: set }, { returnDocument: 'after' });
        if (done) await notifyTicketed(done);
        return done || FlightOrder.findById(order._id);
    } catch (error) {
        console.error(`Flight ${order.ref}: ticketing failed:`, error.message);
        const failed = await FlightOrder.findOneAndUpdate({ _id: order._id, status: 'ticketing' },
            { $set: { status: 'ticket_failed', 'supplier.error': String(error.message || 'Ticketing failed').slice(0, 300) } }, { returnDocument: 'after' });
        if (failed) {
            await refundOrder(failed, failed.price.total, 'The airline could not issue the ticket.');
            await notify(failed, 'We couldn’t confirm your flight', `The airline didn't issue your ${routeText(failed)} ticket. Your full payment of ${money(failed.price.total)} is being refunded.`);
        }
        return FlightOrder.findById(order._id);
    }
}

/** Sends money back through Paystack. Failures are kept for the admin to retry. */
async function refundOrder(order, amount, reason) {
    amount = Math.max(0, Math.round(amount));
    if (!amount || !order.payment?.reference) {
        await FlightOrder.updateOne({ _id: order._id }, { $set: { refund: { amount: 0, status: 'none', reason, requestedAt: new Date(), updatedAt: new Date() } } });
        return FlightOrder.findById(order._id);
    }
    await FlightOrder.updateOne({ _id: order._id }, { $set: { refund: { amount, status: 'pending', reason, requestedAt: new Date(), updatedAt: new Date() } } });
    try {
        const result = await paystack.refund(order.payment.reference, amount * 100);
        await FlightOrder.updateOne({ _id: order._id }, { $set: { 'refund.paystackId': result.id, 'refund.updatedAt': new Date(), ...(result.status === 'processed' ? { 'refund.status': 'processed' } : {}) } });
    } catch (error) {
        const message = error.response?.data?.message || error.message;
        console.error(`Flight ${order.ref}: refund failed:`, message);
        await FlightOrder.updateOne({ _id: order._id }, { $set: { 'refund.status': 'failed', 'refund.error': String(message).slice(0, 300), 'refund.updatedAt': new Date() } });
    }
    return FlightOrder.findById(order._id);
}

/** Unpaid and out of time: release the hold. A late payment still gets ticketed (or refunded). */
async function expireOrder(order) {
    if (order.status !== 'awaiting_payment') return order;
    if (order.payment?.reference) {
        try {
            const check = await paystack.verify(order.payment.reference);
            if (check.status === 'success') return fulfilPayment(order.payment.reference, check.amountKobo, check.paidAt);
        } catch { /* Paystack unreachable: expire anyway; the webhook still finds it later */ }
    }
    try { await supplier().cancelOrder({ order }); } catch { /* the hold lapses on its own */ }
    return FlightOrder.findOneAndUpdate({ _id: order._id, status: 'awaiting_payment' }, { $set: { status: 'expired' } }, { returnDocument: 'after' }) || order;
}

// ---------- After booking ----------
const HOURS = 3600000;
function sliceDeparture(order, sliceIndex) { return new Date(order.offer.slices[sliceIndex].segments[0].departUtc); }

function cancelQuote(order, now = new Date()) {
    if (order.status !== 'ticketed') return { cancellable: false, reason: 'Only confirmed bookings can be cancelled.' };
    if (sliceDeparture(order, 0) - now < 2 * HOURS) return { cancellable: false, reason: 'Online cancellation closes 2 hours before the first flight. Contact Airgo support.' };
    const c = order.fare.conditions || {};
    const travellers = order.passengers.filter(p => p.type !== 'infant').length;
    const fareRefund = c.refundable ? Math.max(0, order.price.fare - (c.refundFee || 0) * travellers) : 0;
    return {
        cancellable: true,
        refund: fareRefund,
        keeps: {
            fare: order.price.fare - fareRefund, seats: order.price.seats, bags: order.price.bags,
            protection: order.price.protection, serviceFee: order.price.serviceFee
        },
        note: c.refundable
            ? (c.refundFee ? `The airline keeps ${money(c.refundFee)} per traveller. Seats, bags and Airgo's service fee are not refunded.` : 'Your fare is refunded in full. Seats, bags and Airgo’s service fee are not refunded.')
            : 'This fare is non-refundable, so cancelling only releases your seat.'
    };
}

async function cancelOrder(order, { by, reason = '' } = {}) {
    const quote = cancelQuote(order);
    if (!quote.cancellable) throw new FlightError(409, 'NOT_CANCELLABLE', quote.reason);
    await supplier().cancelOrder({ order });
    const cancelled = await FlightOrder.findOneAndUpdate({ _id: order._id, status: 'ticketed' },
        { $set: { status: 'cancelled', cancellation: { at: new Date(), by: by || '', reason: String(reason).slice(0, 300) } } }, { returnDocument: 'after' });
    if (!cancelled) throw new FlightError(409, 'NOT_CANCELLABLE', 'This booking has already changed. Refresh and try again.');
    const done = await refundOrder(cancelled, quote.refund, 'Cancelled by the customer.');
    await notify(done, 'Flight cancelled', quote.refund ? `Your ${routeText(done)} booking is cancelled. ${money(quote.refund)} is on its way back to you.` : `Your ${routeText(done)} booking is cancelled.`);
    return done;
}

function checkInWindow(order, sliceIndex, now = new Date()) {
    const depart = sliceDeparture(order, sliceIndex);
    const opens = new Date(depart.getTime() - 24 * HOURS);
    const closes = new Date(depart.getTime() - (order.offer.domestic ? 1 : 3) * HOURS);
    return { opens, closes, open: now >= opens && now < closes, passed: now >= closes };
}

async function checkIn(order, sliceIndex) {
    sliceIndex = int(sliceIndex);
    if (order.status !== 'ticketed') throw new FlightError(409, 'NOT_TICKETED', 'Check-in opens once your tickets are issued.');
    if (!(sliceIndex >= 0 && sliceIndex < order.offer.slices.length)) throw new FlightError(400, 'BAD_FLIGHT', 'Choose a flight to check in for.');
    const existing = (order.checkIns || []).find(c => c.sliceIndex === sliceIndex);
    if (existing) return existing.passes;
    const window = checkInWindow(order, sliceIndex);
    if (!window.open) {
        throw new FlightError(409, window.passed ? 'CHECKIN_CLOSED' : 'CHECKIN_NOT_OPEN', window.passed
            ? 'Online check-in has closed for this flight. Check in at the airline counter.'
            : `Online check-in opens ${window.opens.toISOString()}.`);
    }
    const passes = (await supplier().checkIn({ order, sliceIndex })).map(pass => ({ ...pass, qr: qrFor(pass.barcode) }));
    await FlightOrder.updateOne({ _id: order._id, 'checkIns.sliceIndex': { $ne: sliceIndex } }, { $push: { checkIns: { sliceIndex, at: new Date(), passes } } });
    return passes;
}

/** The boarding-pass barcode as a QR grid the apps draw: size × size cells, '1' = dark. */
function qrFor(text) {
    const code = require('../../vendor/qrcode/qrcode').create(String(text || ''), { errorCorrectionLevel: 'M' });
    return { size: code.modules.size, bits: Array.from(code.modules.data, cell => (cell ? '1' : '0')).join('') };
}

const REQUEST_TYPES = ['change_dates', 'add_bags', 'change_seat', 'help', 'name_correction'];
async function addRequest(order, { type, note }) {
    if (!REQUEST_TYPES.includes(type)) throw new FlightError(400, 'BAD_REQUEST', 'Choose what you need help with.');
    if (!['ticketed', 'ticket_failed', 'cancelled'].includes(order.status)) throw new FlightError(409, 'NOT_TICKETED', 'You can ask for changes once your booking is confirmed.');
    if ((order.requests || []).filter(r => r.status === 'open').length >= 5) throw new FlightError(429, 'TOO_MANY', 'You already have open requests. Airgo support will reply soon.');
    const text = String(note || '').trim().slice(0, 600);
    return FlightOrder.findByIdAndUpdate(order._id, { $push: { requests: { type, note: text } } }, { returnDocument: 'after' });
}

// ---------- What the apps see ----------
function money(n) { return `₦${Math.round(n).toLocaleString('en-NG')}`; }
function routeText(order) {
    const s = order.offer.slices;
    const from = catalog.airport(s[0].from)?.city || s[0].from;
    const to = catalog.airport(s[0].to)?.city || s[0].to;
    if (s.length === 2 && s[1].to === s[0].from) return `${from} ⇄ ${to}`;
    return `${from} → ${to}`;
}
const mask = (value) => value ? `${'•'.repeat(Math.max(0, value.length - 3))}${value.slice(-3)}` : '';

function orderJson(order, { now = new Date(), admin = false } = {}) {
    const o = typeof order.toObject === 'function' ? order.toObject() : order;
    const slices = o.offer.slices.map((slice, sliceIndex) => {
        const window = checkInWindow(o, sliceIndex, now);
        const done = (o.checkIns || []).find(c => c.sliceIndex === sliceIndex);
        return {
            ...slice,
            fromAirport: catalog.airportJson(catalog.airport(slice.from)),
            toAirport: catalog.airportJson(catalog.airport(slice.to)),
            checkIn: { opensAt: window.opens, closesAt: window.closes, open: o.status === 'ticketed' && window.open && !done, done: Boolean(done), passed: window.passed }
        };
    });
    return {
        id: String(o._id), ref: o.ref, status: o.status, route: routeText(o),
        airline: o.offer.airline, domestic: o.offer.domestic, cabin: o.offer.cabin, slices,
        fare: o.fare,
        passengers: o.passengers.map((p, index) => ({
            index, type: p.type, title: p.title, givenName: p.givenName, familyName: p.familyName, dateOfBirth: admin ? p.dateOfBirth : undefined,
            gender: p.gender, idType: p.idType, nationality: p.nationality, passportCountry: p.passportCountry, passportExpiry: p.passportExpiry,
            passportNumber: admin ? mask(p.passportNumber) : undefined, ticketNumber: p.ticketNumber
        })),
        contact: o.contact, seats: o.seats, bags: o.bags, protection: o.protection, rideReminder: o.rideReminder,
        price: o.price, holdExpiresAt: o.holdExpiresAt,
        pnr: ['ticketed', 'cancelled'].includes(o.status) || admin ? o.supplier?.pnr : '',
        supplier: admin ? o.supplier : { name: o.supplier?.name },
        testBooking: o.supplier?.name === 'test',
        payment: { reference: o.payment?.reference, method: o.payment?.method, paidAt: o.payment?.paidAt, amount: o.payment?.amount },
        ticketedAt: o.ticketedAt,
        checkIns: (o.checkIns || []).map(c => ({ sliceIndex: c.sliceIndex, at: c.at, passes: c.passes })),
        requests: (o.requests || []).map(r => ({ id: String(r._id), type: r.type, note: r.note, status: r.status, reply: r.reply, createdAt: r.createdAt, resolvedAt: r.resolvedAt })),
        cancellation: o.cancellation?.at ? o.cancellation : null,
        refund: o.refund?.status && o.refund.status !== 'none' ? { amount: o.refund.amount, status: o.refund.status, reason: o.refund.reason, error: admin ? o.refund.error : undefined } : null,
        cancelQuote: o.status === 'ticketed' ? cancelQuote(o, now) : null,
        userId: admin ? o.userId : undefined,
        createdAt: o.createdAt, updatedAt: o.updatedAt
    };
}

// ---------- Messages ----------
async function notify(order, title, body) {
    try {
        const { sendPushNotification } = require('../../utils/firebase');
        await sendPushNotification(String(order.userId), title, body, { type: 'flight', flightOrderId: String(order._id), targetApp: 'client', click_action: '/flight-trip' });
    } catch (error) {
        console.error(`Flight ${order.ref}: push failed:`, error.message);
    }
}

async function notifyTicketed(order) {
    const { sendMail, escapeHtml } = require('../../utils/mailer');
    await notify(order, 'Your flight is booked', `${routeText(order)} is confirmed. Booking ${order.ref}, airline code ${order.supplier.pnr}.`);
    const rows = order.offer.slices.map(slice => {
        const a = catalog.airport(slice.from); const b = catalog.airport(slice.to);
        const seg = slice.segments[0];
        return `<tr><td style="padding:8px 0"><b>${escapeHtml(a?.city || slice.from)} (${slice.from}) → ${escapeHtml(b?.city || slice.to)} (${slice.to})</b><br>
${escapeHtml(slice.departAt.slice(0, 10))} · ${escapeHtml(slice.departAt.slice(11, 16))} – ${escapeHtml(slice.arriveAt.slice(11, 16))} · ${escapeHtml(seg.flightNumber)}${slice.stops ? ` · ${slice.stops} stop` : ' · Direct'}</td></tr>`;
    }).join('');
    const people = order.passengers.map(p => `<li>${escapeHtml(`${p.title ? `${p.title} ` : ''}${p.givenName} ${p.familyName}`)} — ticket ${escapeHtml(p.ticketNumber || 'pending')}</li>`).join('');
    const test = order.supplier.name === 'test' ? '<p style="background:#FFF6E3;color:#7A5203;padding:10px;border-radius:8px"><b>Test booking.</b> This was made with Airgo’s test flight supplier and is not a real ticket.</p>' : '';
    await sendMail({
        to: order.contact.email,
        subject: `Your Airgo flight: ${routeText(order)} · ${order.ref}`,
        html: `<div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:auto;color:#1A1A18">
<h2 style="color:#020181;margin:0 0 4px">You're booked!</h2>
<p style="margin:0 0 16px;color:#6E6E68">${escapeHtml(order.offer.airline.name)} · ${escapeHtml(order.fare.name)}</p>
${test}
<p><b>Airgo booking ref:</b> ${escapeHtml(order.ref)}<br><b>Airline code (PNR):</b> ${escapeHtml(order.supplier.pnr)}</p>
<table style="width:100%;border-collapse:collapse">${rows}</table>
<p><b>Travellers</b></p><ul>${people}</ul>
<p><b>Total paid:</b> ${money(order.price.total)}</p>
<p style="color:#6E6E68;font-size:13px">Online check-in opens 24 hours before departure in the Airgo app (Activity → your flight). Bring the ID you booked with. Names must match your booking.</p>
</div>`
    });
}

module.exports = {
    FlightError, supplier, supplierName, isTestSupplier, bookingOpen, getSettings, forgetSettings, publicConfig, SETTING_DEFAULTS,
    validateSearch, searchFlights, fareCalendar, loadOffer, offerExtras, priceSelection, validatePassengers, validateContact,
    createOrder, startPayment, fulfilPayment, issueTickets, refundOrder, expireOrder, cancelQuote, cancelOrder, checkIn, checkInWindow,
    addRequest, orderJson, routeText, notify, todayLagos, addDays, REQUEST_TYPES
};
