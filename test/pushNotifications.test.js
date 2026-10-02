const test = require('node:test');
const assert = require('node:assert/strict');

const { isExpoPushToken } = require('../utils/firebase');

test('recognizes current and legacy Expo push token formats', () => {
    assert.equal(isExpoPushToken('ExponentPushToken[abcdefghijklmnopqrstuv]'), true);
    assert.equal(isExpoPushToken('ExpoPushToken[abcdefghijklmnopqrstuv]'), true);
});

test('rejects native and malformed tokens as Expo tokens', () => {
    assert.equal(isExpoPushToken('native-fcm-token-value'), false);
    assert.equal(isExpoPushToken('ExponentPushToken[]'), false);
    assert.equal(isExpoPushToken(''), false);
});
