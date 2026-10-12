const Car = require('../models/cars');
const User = require('../models/user');
const AppMembership = require('../models/appMembership');

/**
 * Car hire works like stays, not like rides: the customer pays the car owner through escrow, and
 * the owner's driver simply drives the booked car. Those drivers have no wallet, no Airgo
 * commission and no ride requests; they see the hires booked on the car they drive.
 *
 * Who counts as a car-hire driver is decided by hireAssignment below.
 */
const HIRE_SCHEDULE_STATUSES = [
    'Accepted', 'Paid - Escrow Secured', 'Paid', 'Confirmed', 'Approved for Disbursement',
    'Trip Start Pending', 'Trip Started', 'Trip End Pending'
];
const HIRE_DONE_STATUSES = ['Completed', 'Trip Ended', 'Completed & Awaiting Disbursement', 'Completed & Disbursed', 'Paid Out', 'Cancelled'];

/**
 * The owner only counts as a car-hire partner when they signed up for car hire in the Airgo Drive
 * app (a stored car-hire-partner membership). Older web partners with partnerType "car" also run
 * taxi and dispatch fleets, so their drivers keep the normal driver app with its wallet.
 */
async function isCarHireOwner(ownerId) {
    if (!/^[a-f\d]{24}$/i.test(String(ownerId || ''))) return null;
    const membership = await AppMembership.exists({ userId: ownerId, app: 'vehicle', role: 'car-hire-partner' });
    if (!membership) return null;
    return User.findById(ownerId).select('name phoneNumber email businessName').lean();
}

/**
 * The hire car this driver drives and its owner, or null for everyone else.
 * Only drivers whose Airgo Drive account was created by a car-hire owner adding them to a car are
 * car-hire drivers. Drivers and dispatch riders who signed up themselves always keep their wallet,
 * even if they are also put on a car.
 */
async function hireAssignment(driverId) {
    const driverMembership = await AppMembership.findOne({ userId: driverId, app: 'vehicle', role: 'driver' })
        .select('metadata').lean();
    const ownerId = driverMembership?.metadata?.assignedByPartnerId;
    if (!ownerId) return null;
    const [car, owner] = await Promise.all([
        Car.findOne({ driverId: String(driverId), partnerId: String(ownerId) }).lean(),
        isCarHireOwner(ownerId)
    ]);
    if (!car || !owner) return null;
    return {
        car,
        owner: {
            id: String(owner._id),
            name: owner.businessName || owner.name,
            phone: owner.phoneNumber || '',
            email: owner.email || ''
        }
    };
}

/** What a hire driver needs for one booking. The customer's phone shows only once the hire is paid. */
function hireJson(booking) {
    const paid = !['Pending Escrow', 'Accepted', 'Cancelled'].includes(booking.status);
    return {
        id: String(booking._id),
        status: booking.status,
        customerName: booking.clientName || 'Airgo customer',
        customerPhone: paid ? booking.clientPhone || '' : '',
        pickupAddress: booking.pickupAddress || booking.deliveryAddress || '',
        destinationAddress: booking.destinationAddress || '',
        stops: Array.isArray(booking.stops) ? booking.stops : [],
        startsAt: booking.checkIn,
        endsAt: booking.checkOut,
        durationUnit: booking.durationUnit || 'day',
        durationValue: booking.durationValue || 1,
        passengers: booking.guests || 1,
        outOfState: booking.travelScope === 'Inter-State'
    };
}

/** Hires on the driver's car, split into what's coming up and what's finished. */
async function hireSchedule(car) {
    const Booking = require('../models/booking');
    const bookings = await Booking.find({
        itemId: String(car._id),
        $or: [{ rideRequestId: { $exists: false } }, { rideRequestId: null }, { rideRequestId: '' }],
        status: { $in: [...HIRE_SCHEDULE_STATUSES, ...HIRE_DONE_STATUSES] }
    }).sort({ checkIn: 1 }).limit(200).lean();
    const upcoming = bookings.filter(booking => HIRE_SCHEDULE_STATUSES.includes(booking.status)).map(hireJson);
    const past = bookings.filter(booking => HIRE_DONE_STATUSES.includes(booking.status)).reverse().map(hireJson);
    return { upcoming, past };
}

module.exports = { HIRE_SCHEDULE_STATUSES, HIRE_DONE_STATUSES, hireAssignment, hireJson, hireSchedule, isCarHireOwner };
