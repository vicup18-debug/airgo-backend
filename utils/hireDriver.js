const Car = require('../models/cars');
const User = require('../models/user');
const AppMembership = require('../models/appMembership');

/**
 * Car hire works like stays, not like rides: the customer pays the car owner through escrow, and
 * the owner's driver simply drives the booked car. Those drivers have no wallet, no Airgo
 * commission and no ride requests; they see the hires booked on the car they drive.
 *
 * A driver is a car-hire driver when the car assigned to them belongs to a car-hire partner.
 */
const HIRE_SCHEDULE_STATUSES = [
    'Accepted', 'Paid - Escrow Secured', 'Paid', 'Confirmed', 'Approved for Disbursement',
    'Trip Start Pending', 'Trip Started', 'Trip End Pending'
];
const HIRE_DONE_STATUSES = ['Completed', 'Trip Ended', 'Completed & Awaiting Disbursement', 'Completed & Disbursed', 'Paid Out', 'Cancelled'];

async function isCarHireOwner(ownerId) {
    if (!/^[a-f\d]{24}$/i.test(String(ownerId || ''))) return null;
    const owner = await User.findById(ownerId).select('name phoneNumber email businessName role partnerType').lean();
    if (!owner) return null;
    if (owner.role === 'partner' && owner.partnerType === 'car') return owner;
    const membership = await AppMembership.exists({ userId: owner._id, app: 'vehicle', role: 'car-hire-partner' });
    return membership ? owner : null;
}

/** The hire car this driver drives and its owner, or null for ride drivers. */
async function hireAssignment(driverId) {
    const car = await Car.findOne({ driverId: String(driverId) }).lean();
    if (!car) return null;
    const owner = await isCarHireOwner(car.partnerId);
    if (!owner) return null;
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
