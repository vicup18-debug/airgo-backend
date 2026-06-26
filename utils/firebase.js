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

/**
 * sendPushNotification — Fire-and-forget FCM background data push.
 *
 * Looks up `userId` in MongoDB, reads their registered `fcmToken`, and sends
 * a native device notification via Firebase Cloud Messaging. Designed to be
 * called after any status change so sleeping/background devices are woken up
 * by the native OS — independently of the WebSocket pipe.
 *
 * @param {string}  userId  — MongoDB User _id of the target recipient
 * @param {string}  title   — Notification title
 * @param {string}  body    — Notification body text
 * @param {object}  [data]  — Optional key/value string pairs attached to the data payload
 */
const sendPushNotification = async (userId, title, body, data = {}) => {
    if (!messaging || !userId) return;
    try {
        const User = require('../models/user');
        const user = await User.findById(userId).select('fcmToken').lean();
        if (!user || !user.fcmToken) return;

        // IMPORTANT: Send as data-only (no 'notification' key).
        // When a 'notification' key is present, FCM on Android delivers the
        // message directly to the system tray and NEVER wakes the service
        // worker — so onBackgroundMessage never fires and the lock-screen
        // popup never shows. A pure data message always routes through the
        // service worker, which calls showNotification() with full control
        // over sound, vibration, and requireInteraction.
        const stringData = {
            click_action: '/dashboard',
            ...data,
            // Pass display fields as data so the SW can render the notification
            title: String(title),
            body: String(body)
        };
        // FCM requires every data value to be a string
        Object.keys(stringData).forEach(k => {
            stringData[k] = String(stringData[k]);
        });

        const payload = {
            // No 'notification' key — data-only so the service worker fires
            data: stringData,
            token: user.fcmToken,
            android: {
                priority: 'HIGH'
            },
            apns: {
                headers: { 'apns-priority': '10' }
            }
        };

        await messaging.send(payload);
        console.log(`📡 FCM Push: Sent "${title}" to user ${userId}`);
    } catch (err) {
        // Never let FCM failures surface to callers — log and continue
        console.error(`❌ FCM Push failed for user ${userId}:`, err.message);
    }
};

module.exports = { messaging, sendPushNotification };
