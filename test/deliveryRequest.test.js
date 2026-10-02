const test = require('node:test');
const assert = require('node:assert/strict');
const RideRequest = require('../models/rideRequest');

test('delivery requests retain valid package metadata', () => {
    const request = new RideRequest({
        userId: '507f191e810c19729de860ea', clientName: 'Sender',
        clientEmail: 'sender@example.com', clientPhone: '08030000000',
        fromAddress: 'Wuse 2, Abuja', toAddress: 'Jabi, Abuja',
        checkIn: '2026-09-28T12:00:00.000Z', checkOut: '2026-09-28T12:00:00.000Z',
        requestType: 'delivery',
        deliveryDetails: {
            packageSize: 'Small', fragile: true, description: 'Documents',
            recipientName: 'Recipient', recipientPhone: '08031111111', payer: 'pickup'
        }
    });

    assert.equal(request.validateSync(), undefined);
    assert.equal(request.requestType, 'delivery');
    assert.equal(request.deliveryDetails.packageSize, 'Small');
});

test('delivery requests reject unsupported package sizes', () => {
    const request = new RideRequest({
        userId: '507f191e810c19729de860ea', clientName: 'Sender',
        clientEmail: 'sender@example.com', clientPhone: '08030000000',
        fromAddress: 'Wuse 2, Abuja', toAddress: 'Jabi, Abuja',
        checkIn: '2026-09-28T12:00:00.000Z', checkOut: '2026-09-28T12:00:00.000Z',
        requestType: 'delivery', deliveryDetails: { packageSize: 'Truckload', payer: 'pickup' }
    });

    assert.ok(request.validateSync()?.errors['deliveryDetails.packageSize']);
});
