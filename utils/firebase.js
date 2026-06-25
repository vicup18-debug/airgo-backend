const admin = require('firebase-admin');
let messaging = null;

try {
    const serviceAccountBase64 = process.env.FIREBASE_SERVICE_ACCOUNT_B64;
    let serviceAccount = null;

    if (serviceAccountBase64) {
        try {
            const decoded = Buffer.from(serviceAccountBase64, 'base64').toString('utf8');
            serviceAccount = JSON.parse(decoded);
        } catch (decErr) {
            console.error("❌ Failed to decode base64 FIREBASE_SERVICE_ACCOUNT_B64:", decErr);
        }
    } else if (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
        serviceAccount = {
            projectId: process.env.FIREBASE_PROJECT_ID,
            clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
            privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
        };
    }

    if (serviceAccount) {
        admin.initializeApp({
            credential: admin.credential.cert(serviceAccount)
        });
        messaging = admin.messaging();
        console.log("🔥 Firebase Admin SDK Initialized Successfully.");
    } else {
        console.warn("⚠️ Firebase Admin credentials missing. Push notifications are disabled.");
    }
} catch (error) {
    console.error("❌ Failed to initialize Firebase Admin SDK:", error);
}

module.exports = { messaging };
