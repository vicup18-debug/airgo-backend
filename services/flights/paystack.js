const axios = require('axios');

// The Paystack calls flight bookings need. Amounts here are kobo (naira × 100).
const BASE = 'https://api.paystack.co';

function secret() {
    const key = (process.env.PAYSTACK_SECRET_KEY || '').trim();
    if (!key) {
        const error = new Error('Paystack is not configured.');
        error.status = 503;
        throw error;
    }
    return key;
}

const CHANNELS = {
    'Bank transfer': ['bank_transfer'], 'Debit or credit card': ['card'], Card: ['card'],
    USSD: ['ussd'], OPay: null, 'Airgo wallet': null
};

async function initialize({ email, amountKobo, reference, metadata, method, callbackUrl }) {
    const payload = { email, amount: String(amountKobo), currency: 'NGN', reference, metadata: JSON.stringify(metadata) };
    if (CHANNELS[method]) payload.channels = CHANNELS[method];
    if (typeof callbackUrl === 'string' && /^(https?:\/\/|airgo:\/\/)/i.test(callbackUrl)) {
        payload.callback_url = callbackUrl;
        if (/^https?:\/\//i.test(callbackUrl)) payload.metadata = JSON.stringify({ ...metadata, cancel_action: callbackUrl });
    }
    const response = await axios.post(`${BASE}/transaction/initialize`, payload, { headers: { Authorization: `Bearer ${secret()}` }, timeout: 10000 });
    const data = response.data?.data;
    if (!response.data?.status || !data?.authorization_url) throw new Error(response.data?.message || 'Payment initialization failed.');
    if (data.reference !== reference) throw new Error('Payment reference mismatch.');
    return { authorizationUrl: data.authorization_url, accessCode: data.access_code, reference: data.reference };
}

/** { status: 'success'|'failed'|'abandoned'|'ongoing'|'pending'|'not_found'|..., amountKobo, metadata, paidAt } */
async function verify(reference) {
    try {
        const response = await axios.get(`${BASE}/transaction/verify/${encodeURIComponent(reference)}`,
            { headers: { Authorization: `Bearer ${secret()}` }, timeout: 10000 });
        const data = response.data?.data || {};
        const metadata = typeof data.metadata === 'string' ? safeJson(data.metadata) : data.metadata;
        return { status: data.status || 'unknown', amountKobo: data.amount, metadata: metadata || {}, paidAt: data.paid_at ? new Date(data.paid_at) : null };
    } catch (error) {
        if (error.response?.status === 400 || error.response?.status === 404) return { status: 'not_found' };
        throw error;
    }
}

async function refund(reference, amountKobo) {
    const response = await axios.post(`${BASE}/refund`, { transaction: reference, amount: amountKobo },
        { headers: { Authorization: `Bearer ${secret()}` }, timeout: 15000 });
    if (!response.data?.status) throw new Error(response.data?.message || 'Refund was not accepted.');
    return { id: String(response.data?.data?.id || ''), status: response.data?.data?.status || 'pending' };
}

function safeJson(text) { try { return JSON.parse(text); } catch { return {}; } }

module.exports = { initialize, verify, refund, CHANNELS };
