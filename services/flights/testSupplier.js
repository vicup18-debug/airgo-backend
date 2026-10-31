const crypto = require('crypto');
const catalog = require('./catalog');

// Airgo's built-in TEST supplier. It invents a realistic, repeatable timetable and fares (same search,
// same answer) so the whole flight section can be built and tried before a real airline-content supplier
// is connected. Nothing booked here is a real ticket. The real supplier plugs in behind the same functions
// (see services/flights/index.js).

const NAME = 'test';
const HOLD_MINUTES = 30;

// Standard (winter) UTC offsets, in minutes, by country. Good enough for a test timetable.
const UTC_OFFSET = {
    NG: 60, GH: 0, SN: 0, CI: 0, KE: 180, ET: 180, ZA: 120, EG: 120, MA: 60, RW: 120, CM: 60, AE: 240, QA: 180,
    SA: 180, TR: 180, GB: 0, FR: 60, NL: 60, DE: 60, US: -300, CA: -300, BR: -180, IN: 330, CN: 480
};
const AIRPORT_OFFSET = { IAH: -360, ATL: -300 };

const DOMESTIC_FACTOR = { P4: 1.05, QI: 1.12, VK: 0.95, UN: 1.0, OF: 0.97, NCA: 0.98 };
const CABINS = {
    economy: { label: 'Economy', domestic: 1, intl: 1 },
    premium_economy: { label: 'Premium economy', domestic: 1.35, intl: 1.6 },
    business: { label: 'Business', domestic: 1.8, intl: 3.2 },
    first: { label: 'First', domestic: 2.4, intl: 5 }
};

function hash(...parts) {
    return parseInt(crypto.createHash('md5').update(parts.join('|')).digest('hex').slice(0, 8), 16);
}
const roundTo = (value, step) => Math.round(value / step) * step;
const pad = (n) => String(n).padStart(2, '0');

function offsetFor(code) {
    if (AIRPORT_OFFSET[code] !== undefined) return AIRPORT_OFFSET[code];
    return UTC_OFFSET[catalog.airport(code)?.country] ?? 0;
}

/** "2026-11-13" + minutes after local midnight at `code` → a UTC Date. */
function localToUtc(date, minutes, code) {
    const [y, m, d] = date.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d, 0, minutes) - offsetFor(code) * 60000);
}
/** A UTC Date shown as local ISO time with the airport's offset: 2026-11-13T07:15:00+01:00. */
function localIso(utc, code) {
    const offset = offsetFor(code);
    const local = new Date(utc.getTime() + offset * 60000);
    const sign = offset < 0 ? '-' : '+';
    const abs = Math.abs(offset);
    return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}T${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function flightMinutes(from, to) {
    const km = catalog.distanceKm(from, to);
    return roundTo(km / 800 * 60 + 30, 5);
}

const isNg = (code) => catalog.airport(code)?.country === 'NG';
const HUB_NG = ['LOS', 'ABV', 'PHC'];
const INTL_GATEWAYS = ['LOS', 'ABV', 'PHC', 'KAN'];

/** Does `airline` fly this single non-stop leg? Returns how many times a day (0 = no). */
function directFrequency(airline, from, to) {
    const a = catalog.airline(airline);
    if (!a) return 0;
    const ng = [isNg(from), isNg(to)];
    if (ng[0] && ng[1]) {
        if (!a.domestic) return 0;
        const hubs = [HUB_NG.includes(from), HUB_NG.includes(to)].filter(Boolean).length;
        const roll = hash('dom', airline, [from, to].sort().join('')) % 10;
        if (hubs === 2) return roll < 8 ? 2 + (roll % 3) : 0;          // e.g. Lagos–Abuja: most airlines, 2–4 a day
        if (hubs === 1) return roll < 5 ? 1 + (roll % 2) : 0;          // e.g. Lagos–Enugu: some airlines, 1–2 a day
        return 0;                                                       // smaller cities connect through a hub
    }
    const away = ng[0] ? to : from;
    const home = ng[0] ? from : to;
    if (!ng[0] && !ng[1]) {
        // Only the legs to and from a foreign carrier's own hub.
        if (a.hub && (from === a.hub || to === a.hub)) return 1;
        return 0;
    }
    if (!INTL_GATEWAYS.includes(home)) return 0;
    if (a.intl?.includes(away) && (home === 'LOS' || (home === 'ABV' && hash('abv', airline, away) % 3 === 0))) return 1;
    if (a.regional && ['GH', 'SN', 'CI', 'CM'].includes(catalog.airport(away)?.country) && home !== 'KAN') {
        return hash('reg', airline, home, away) % 3 === 0 ? 0 : 1;
    }
    if (a.hub === away && (home === 'LOS' || hash('hub', airline, home) % 2 === 0)) return 1;
    return 0;
}

function aircraftFor(airline, from, to) {
    const a = catalog.airline(airline);
    const km = catalog.distanceKm(from, to);
    const list = a?.aircraft || ['Boeing 737-800'];
    if (km > 3500) return list[list.length - 1];
    return list[hash('ac', airline, from, to) % Math.max(1, list.length - (list.length > 2 ? 1 : 0))];
}

/** Departure times (minutes after local midnight) for a leg on a day. */
function departureSlots(airline, from, to, date, count) {
    const longHaul = catalog.distanceKm(from, to) > 3000;
    const seed = hash('slot', airline, from, to);
    if (longHaul) {
        const fromNg = isNg(from);
        if (fromNg) return [21 * 60 + (seed % 7) * 25];
        // Away from Nigeria, long-haul flights leave in three daily banks so connections line up.
        return [2 * 60 + (seed % 5) * 20, 9 * 60 + (seed % 6) * 20, 15 * 60 + 30 + (seed % 4) * 20];
    }
    const first = 6 * 60 + (seed % 12) * 10;       // 06:00–07:50
    const spread = count > 1 ? Math.floor((12 * 60) / (count - 1)) : 0;
    return Array.from({ length: count }, (_, i) => roundTo(first + i * spread + ((hash('jit', airline, from, to, i) % 5) * 10), 5))
        .filter(minutes => minutes < 22 * 60);
}

function flightNumber(airline, from, to, index) {
    const a = catalog.airline(airline);
    const number = 100 + (hash('fn', airline, from, to) % 800) + index * 2;
    return `${a.iata || a.code} ${number}`;
}

function segment(airline, from, to, departUtc, index) {
    const minutes = flightMinutes(from, to);
    const arriveUtc = new Date(departUtc.getTime() + minutes * 60000);
    return {
        airline, flightNumber: flightNumber(airline, from, to, index), aircraft: aircraftFor(airline, from, to),
        from, to, departAt: localIso(departUtc, from), arriveAt: localIso(arriveUtc, to),
        departUtc: departUtc.toISOString(), arriveUtc: arriveUtc.toISOString(), durationMinutes: minutes
    };
}

/** All ways to fly one slice (from → to on date), direct or with one connection on the same airline. */
function sliceOptions(from, to, date) {
    const options = [];
    const domesticTrip = isNg(from) && isNg(to);
    for (const { code, domestic } of catalog.AIRLINES) {
        if (domesticTrip && !domestic) continue;   // foreign airlines don't fly inside Nigeria
        const direct = directFrequency(code, from, to);
        if (direct) {
            departureSlots(code, from, to, date, direct).forEach((minutes, index) => {
                options.push([segment(code, from, to, localToUtc(date, minutes, from), index)]);
            });
            continue;
        }
        // One connection through a hub the airline serves on both legs.
        const a = catalog.airline(code);
        const hubs = new Set([...(a.hub ? [a.hub] : []), ...(a.domestic ? HUB_NG : [])]);
        for (const hub of hubs) {
            if (hub === from || hub === to) continue;
            const first = directFrequency(code, from, hub);
            const second = directFrequency(code, hub, to);
            if (!first || !second) continue;
            const firstSlots = departureSlots(code, from, hub, date, first);
            for (const [index, minutes] of firstSlots.entries()) {
                const leg1 = segment(code, from, hub, localToUtc(date, minutes, from), index);
                const minLayover = catalog.isDomesticTrip([from, hub, to]) ? 60 : 90;
                const arrive = new Date(leg1.arriveUtc).getTime();
                // The next departure of the second leg that leaves at least minLayover later (same or next day).
                const hubDate = leg1.arriveAt.slice(0, 10);
                const candidates = [];
                for (const day of [hubDate, nextDay(hubDate)]) {
                    departureSlots(code, hub, to, day, second).forEach((m, i) => candidates.push({ utc: localToUtc(day, m, hub), i }));
                }
                const maxLayover = catalog.isDomesticTrip([from, hub, to]) ? 4 : 9;
                const next = candidates.filter(c => c.utc.getTime() - arrive >= minLayover * 60000 && c.utc.getTime() - arrive <= maxLayover * 3600000)
                    .sort((x, y) => x.utc - y.utc)[0];
                if (next) options.push([leg1, segment(code, hub, to, next.utc, next.i)]);
                if (options.length > 60) break;
            }
        }
    }
    return options.map(segments => ({
        airline: segments[0].airline,
        segments,
        stops: segments.length - 1,
        durationMinutes: Math.round((new Date(segments[segments.length - 1].arriveUtc) - new Date(segments[0].departUtc)) / 60000)
    }));
}

function nextDay(date) {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
}

/** Economy adult fare for one slice option, before fare family and cabin. Naira. */
function baseSliceFare(option, date, today) {
    const first = option.segments[0];
    const last = option.segments[option.segments.length - 1];
    const domestic = catalog.isDomesticTrip([first.from, last.to]);
    const km = catalog.distanceKm(first.from, last.to);
    let fare = domestic ? 58000 + km * 48 : 210000 + km * 235;
    if (!domestic && option.stops) fare *= 0.82;                         // connecting is cheaper
    if (domestic) fare *= DOMESTIC_FACTOR[option.airline] || 1;
    const day = new Date(`${date}T12:00:00Z`);
    const dow = day.getUTCDay();
    if (dow === 5 || dow === 0) fare *= 1.12;                            // Fridays and Sundays
    const daysOut = Math.round((day - new Date(`${today}T12:00:00Z`)) / 86400000);
    if (daysOut < 3) fare *= 1.35; else if (daysOut < 7) fare *= 1.18; else if (daysOut > 45) fare *= 0.92;
    const md = date.slice(5);
    if (md >= '12-15' || md <= '01-05') fare *= 1.25;                     // Christmas and New Year
    fare *= 0.94 + (hash('var', first.flightNumber, date) % 13) / 100;   // ±6% by flight
    return fare;
}

const FAMILIES = ['lite', 'standard', 'flex'];
const FAMILY_FACTOR = { lite: 0.94, standard: 1, flex: 1.23 };
const FAMILY_LABEL = { lite: 'Lite', standard: 'Standard', flex: 'Flex' };

function familyConditions(family, domestic) {
    if (domestic) {
        return {
            lite: { cabinBag: '7kg cabin bag', checkedBags: 0, checkedBagKg: 0, changeFee: 15000, changeable: true, refundable: false, refundFee: 0, freeSeat: false },
            standard: { cabinBag: '7kg cabin bag', checkedBags: 1, checkedBagKg: 23, changeFee: 10000, changeable: true, refundable: true, refundFee: 20000, freeSeat: true },
            flex: { cabinBag: '7kg cabin bag', checkedBags: 2, checkedBagKg: 23, changeFee: 0, changeable: true, refundable: true, refundFee: 0, freeSeat: true }
        }[family];
    }
    return {
        lite: { cabinBag: '10kg cabin bag', checkedBags: 0, checkedBagKg: 0, changeFee: 0, changeable: false, refundable: false, refundFee: 0, freeSeat: false },
        standard: { cabinBag: '10kg cabin bag', checkedBags: 1, checkedBagKg: 23, changeFee: 85000, changeable: true, refundable: true, refundFee: 150000, freeSeat: false },
        flex: { cabinBag: '10kg cabin bag', checkedBags: 2, checkedBagKg: 23, changeFee: 0, changeable: true, refundable: true, refundFee: 0, freeSeat: true }
    }[family];
}

function conditionLines(c) {
    const lines = [{ ok: true, text: c.cabinBag }];
    lines.push(c.checkedBags ? { ok: true, text: `${c.checkedBags === 1 ? '' : `${c.checkedBags} × `}${c.checkedBagKg}kg checked bag${c.checkedBags > 1 ? 's' : ''}` } : { ok: false, text: 'No checked bag' });
    if (!c.changeable) lines.push({ ok: false, text: 'No changes' });
    else lines.push(c.changeFee ? { ok: true, text: `Changes from ₦${c.changeFee.toLocaleString('en-NG')}` } : { ok: true, text: 'Free date changes' });
    if (!c.refundable) lines.push({ ok: false, text: 'Non-refundable' });
    else lines.push(c.refundFee ? { ok: true, text: `Refund minus ₦${c.refundFee.toLocaleString('en-NG')} fee` } : { ok: true, text: 'Full refund before departure' });
    if (c.freeSeat) lines.push({ ok: true, text: 'Free seat choice' });
    return lines;
}

// ---------- Offer tokens: a search result is encoded in its id, so nothing has to be stored. ----------
function encodeOffer(data) { return 'T1.' + Buffer.from(JSON.stringify(data)).toString('base64url'); }
function decodeOffer(id) {
    if (typeof id !== 'string' || !id.startsWith('T1.') || id.length > 2000) return null;
    try { return JSON.parse(Buffer.from(id.slice(3), 'base64url').toString('utf8')); } catch { return null; }
}

function paxCount(p) { return { adults: p.adults, children: p.children, infants: p.infants }; }

/** Price of one fare family for everyone travelling, all slices. */
function priceFamily(sliceFares, family, cabin, domestic, pax) {
    const cabinFactor = CABINS[cabin]?.[domestic ? 'domestic' : 'intl'] || 1;
    const adult = roundTo(sliceFares.reduce((sum, fare) => sum + fare, 0) * FAMILY_FACTOR[family] * cabinFactor, 500);
    const child = roundTo(adult * 0.75, 500);
    const infant = roundTo(adult * 0.1, 500);
    return { perAdult: adult, perChild: child, perInfant: infant, total: adult * pax.adults + child * pax.children + infant * pax.infants };
}

function buildOffer(search, combo, today) {
    const codes = [search.slices[0].from, ...search.slices.map(s => s.to)];
    const domestic = catalog.isDomesticTrip(codes);
    const sliceFares = combo.map((option, i) => baseSliceFare(option, search.slices[i].date, today));
    const families = (search.cabin === 'economy' ? FAMILIES : ['standard', 'flex']).map(key => {
        const conditions = familyConditions(key, domestic);
        const price = priceFamily(sliceFares, key, search.cabin, domestic, search.passengers);
        return { key, name: `${CABINS[search.cabin].label} ${FAMILY_LABEL[key]}`, conditions, lines: conditionLines(conditions), ...price };
    });
    const id = encodeOffer({
        s: search.slices.map((slice, i) => ({ f: slice.from, t: slice.to, d: slice.date, n: combo[i].segments.map(seg => seg.flightNumber) })),
        p: paxCount(search.passengers), c: search.cabin
    });
    const airline = catalog.airline(combo[0].airline);
    return {
        id, supplier: NAME, domestic, cabin: search.cabin,
        airline: { code: airline.iata || airline.code, name: airline.name, color: airline.color },
        slices: combo.map(option => ({
            from: option.segments[0].from, to: option.segments[option.segments.length - 1].to,
            departAt: option.segments[0].departAt, arriveAt: option.segments[option.segments.length - 1].arriveAt,
            durationMinutes: option.durationMinutes, stops: option.stops,
            stopAirports: option.segments.slice(1).map(seg => seg.from),
            segments: option.segments.map(seg => {
                const a = catalog.airline(seg.airline);
                return { ...seg, airline: { code: a.iata || a.code, name: a.name } };
            })
        })),
        fares: families,
        passengers: paxCount(search.passengers)
    };
}

/** Search: one offer per way to fly, with the same airline on every slice. */
async function search(search, { today = new Date().toISOString().slice(0, 10) } = {}) {
    const perSlice = search.slices.map(slice => sliceOptions(slice.from, slice.to, slice.date));
    if (perSlice.some(list => !list.length)) return [];
    const offers = [];
    for (const first of perSlice[0]) {
        const combo = [first];
        let ok = true;
        for (let i = 1; i < perSlice.length; i++) {
            const prevArrive = new Date(combo[i - 1].segments[combo[i - 1].segments.length - 1].arriveUtc).getTime();
            const same = perSlice[i].filter(o => o.airline === first.airline && new Date(o.segments[0].departUtc).getTime() - prevArrive > 2 * 3600000);
            if (!same.length) { ok = false; break; }
            // Pair with a later departure by default (the day's afternoon/evening return), varied by the outbound time.
            same.sort((x, y) => x.segments[0].departUtc.localeCompare(y.segments[0].departUtc));
            combo.push(same[(hash('pair', first.segments[0].flightNumber, first.segments[0].departUtc) % same.length + same.length - 1) % same.length]);
        }
        if (ok) offers.push(buildOffer(search, combo, today));
    }
    return offers;
}

async function getOffer(id, { today } = {}) {
    const data = decodeOffer(id);
    if (!data?.s?.length || !data.p || !data.c) return null;
    const req = {
        slices: data.s.map(s => ({ from: s.f, to: s.t, date: s.d })),
        passengers: { adults: data.p.adults, children: data.p.children, infants: data.p.infants }, cabin: data.c
    };
    const combo = [];
    for (const [i, slice] of data.s.entries()) {
        const match = sliceOptions(slice.f, slice.t, slice.d).find(o => o.segments.map(seg => seg.flightNumber).join() === slice.n.join()
           );
        if (!match) return null;
        combo.push(match);
    }
    return buildOffer(req, combo, today || new Date().toISOString().slice(0, 10));
}

/** Cheapest economy one-way fare per day of a month (for the fare calendar). */
async function lowestFares(from, to, month, { today = new Date().toISOString().slice(0, 10) } = {}) {
    const [y, m] = month.split('-').map(Number);
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const result = {};
    for (let d = 1; d <= days; d++) {
        const date = `${month}-${pad(d)}`;
        if (date < today) continue;
        const options = sliceOptions(from, to, date);
        if (!options.length) { result[date] = null; continue; }
        result[date] = Math.min(...options.map(o => roundTo(baseSliceFare(o, date, today) * FAMILY_FACTOR.lite, 500)));
    }
    return result;
}

// ---------- Seats ----------
function seatLayout(aircraft) {
    if (/777|787|A330|A350/.test(aircraft)) return { columns: ['A', 'B', 'C', null, 'D', 'E', 'F', null, 'G', 'H', 'K'], rows: [20, 44], extra: [20, 21, 33] };
    if (/CRJ|ATR|145|175|A220/.test(aircraft)) return { columns: ['A', 'C', null, 'D', 'F'], rows: [1, 20], extra: [1, 2, 10] };
    return { columns: ['A', 'B', 'C', null, 'D', 'E', 'F'], rows: [1, 28], extra: [1, 2, 12, 13] };
}

function seatPrices(domestic, family) {
    const conditions = familyConditions(family, domestic);
    return {
        standard: conditions.freeSeat ? 0 : (domestic ? 3500 : 25000),
        extra: domestic ? 8000 : 45000
    };
}

/** Seat map for every flight in the offer. `family` decides which seats are free. */
async function seatMaps(offer, family = 'standard') {
    const prices = seatPrices(offer.domestic, family);
    return offer.slices.flatMap((slice, sliceIndex) => slice.segments.map((seg, segmentIndex) => {
        const layout = seatLayout(seg.aircraft);
        const rows = [];
        for (let row = layout.rows[0]; row <= layout.rows[1]; row++) {
            const extra = layout.extra.includes(row);
            rows.push({
                row, exit: extra && row !== layout.rows[0] && row !== layout.rows[0] + 1,
                seats: layout.columns.map(col => col === null ? null : {
                    id: `${row}${col}`,
                    taken: hash('seat', seg.flightNumber, seg.departUtc, row, col) % 100 < 42,
                    extraLegroom: extra,
                    position: col === layout.columns[0] || col === layout.columns[layout.columns.length - 1] ? 'window'
                        : layout.columns[layout.columns.indexOf(col) - 1] === null || layout.columns[layout.columns.indexOf(col) + 1] === null ? 'aisle' : 'middle',
                    price: extra ? prices.extra : prices.standard
                })
            });
        }
        return { sliceIndex, segmentIndex, flightNumber: seg.flightNumber, aircraft: seg.aircraft, from: seg.from, to: seg.to, columns: layout.columns, rows };
    }));
}

/** Extra bag options per slice (per passenger). */
function bagOptions(offer) {
    const prices = offer.domestic ? [[15, 9000], [23, 14000]] : [[23, 95000], [32, 140000]];
    return offer.slices.map((slice, sliceIndex) => ({
        sliceIndex, from: slice.from, to: slice.to,
        options: prices.map(([kg, price]) => ({ id: `bag${kg}`, kg, label: `+1 bag up to ${kg}kg`, price }))
    }));
}

// ---------- Orders ----------
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function pnr() {
    let code = '';
    for (const byte of crypto.randomBytes(6)) code += ALPHA[byte % ALPHA.length];
    return code;
}

/** Holds the seats and price while the customer pays. */
async function createOrder({ offer }) {
    return { supplierOrderId: `TEST-${crypto.randomBytes(6).toString('hex')}`, pnr: pnr(), holdExpiresAt: new Date(Date.now() + HOLD_MINUTES * 60000) };
}

/** Issues the tickets. A surname of FAILTICKET simulates the airline refusing, to try the refund path. */
async function issueTickets({ order }) {
    if (order.passengers.some(p => String(p.familyName).toUpperCase() === 'FAILTICKET')) {
        const error = new Error('The airline did not issue the ticket (test failure).');
        error.code = 'TICKETING_FAILED';
        throw error;
    }
    const prefix = { P4: '781', QI: '420', VK: '555', UN: '313', OF: '617', W3: '725', BA: '125', VS: '932', EK: '176', QR: '157', ET: '071', KQ: '706', AT: '147', TK: '235', KL: '074', AF: '057', LH: '220', DL: '006', UA: '016', KP: '398' }[order.offer.airline.code] || '999';
    return order.passengers.map((p, i) => ({ passengerIndex: i, ticketNumber: `${prefix}-${String(hash('tkt', order.supplier.pnr, i) % 1e10).padStart(10, '0')}` }));
}

async function cancelOrder() { return { cancelled: true }; }

/** Boarding passes for one slice. */
async function checkIn({ order, sliceIndex }) {
    const slice = order.offer.slices[sliceIndex];
    return slice.segments.map((seg, segmentIndex) => order.passengers.map((p, passengerIndex) => {
        const chosen = (order.seats || []).find(s => s.sliceIndex === sliceIndex && s.segmentIndex === segmentIndex && s.passengerIndex === passengerIndex);
        const seat = chosen?.seatId || `${8 + (hash('auto', order.supplier.pnr, seg.flightNumber, passengerIndex) % 15)}${'ACDF'[hash('col', order.supplier.pnr, passengerIndex) % 4]}`;
        const depart = new Date(seg.departUtc);
        const boarding = new Date(depart.getTime() - (order.offer.domestic ? 35 : 50) * 60000);
        const closes = new Date(depart.getTime() - (order.offer.domestic ? 15 : 20) * 60000);
        const sequence = String(10 + (hash('seq', order.supplier.pnr, passengerIndex, segmentIndex) % 180)).padStart(3, '0');
        const name = `${String(p.familyName).toUpperCase()}/${String(p.givenName).toUpperCase().replace(/\s+/g, '')}`.slice(0, 20).padEnd(20, ' ');
        const julian = Math.floor((depart - new Date(Date.UTC(depart.getUTCFullYear(), 0, 0))) / 86400000);
        const flight = seg.flightNumber.replace(/\s+/, ' ').split(' ');
        return {
            sliceIndex, segmentIndex, passengerIndex, flightNumber: seg.flightNumber, from: seg.from, to: seg.to,
            departAt: seg.departAt, boardingAt: localIso(boarding, seg.from), gateClosesAt: localIso(closes, seg.from),
            seat, gate: hash('gate', seg.flightNumber, seg.departUtc) % 3 === 0 ? 'TBA' : `${'ABCD'[hash('g', seg.flightNumber) % 4]}${1 + (hash('gn', seg.flightNumber) % 18)}`,
            group: 'ABCD'[hash('grp', seat) % 4], sequence,
            barcode: `M1${name}E${order.supplier.pnr} ${seg.from}${seg.to}${flight[0].padEnd(3, ' ')}${flight[1].padStart(4, '0')} ${String(julian).padStart(3, '0')}Y${seat.padStart(4, '0')}${sequence.padStart(5, '0')}100`
        };
    })).flat();
}

module.exports = {
    NAME, HOLD_MINUTES, search, getOffer, lowestFares, seatMaps, bagOptions, createOrder, issueTickets, cancelOrder, checkIn,
    familyConditions, // for tests
    _internal: { sliceOptions, directFrequency, decodeOffer, localIso, localToUtc }
};
