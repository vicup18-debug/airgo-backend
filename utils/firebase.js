const { initializeApp, cert } = require('firebase-admin/app');
const { getMessaging } = require('firebase-admin/messaging');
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
        const app = initializeApp({
            credential: cert(serviceAccount)
        });
        messaging = getMessaging(app);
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

        // We now include the 'notification' key so mobile apps (iOS/Android) 
        // natively wake up and play sounds even when killed or sleeping.
        const stringData = {
            click_action: '/dashboard',
            ...data,
            title: String(title),
            body: String(body)
        };
        // FCM requires every data value to be a string
        Object.keys(stringData).forEach(k => {
            stringData[k] = String(stringData[k]);
        });

        const androidChannelId = stringData.channelId || 'airgo-urgent-alerts';
        const customSound = stringData.sound || 'default';
        
        delete stringData.channelId;
        delete stringData.sound;

        const payload = {
            notification: {
                title: String(title),
                body: String(body)
            },
            data: stringData,
            token: user.fcmToken,
            android: {
                priority: 'high',
                notification: {
                    sound: customSound,
                    channelId: androidChannelId
                }
            },
            apns: {
                headers: { 'apns-priority': '10' },
                payload: {
                    aps: {
                        sound: customSound,
                        contentAvailable: true
                    }
                }
            }
        };

        // 🟢 FOR RIDE REQUESTS: We delete the FCM "notification" block so it becomes a "Data-Only" message.
        // This forces the React Native background handler to wake up, allowing @notifee/react-native
        // to manually trigger a Full-Screen Intent that forcibly wakes up the sleeping Android device screen.
        if (stringData.type === 'ride_request') {
            delete payload.notification;
            if (payload.android && payload.android.notification) {
                delete payload.android.notification;
            }
        }

        await messaging.send(payload);
        console.log(`📡 FCM Push: Sent "${title}" to user ${userId}`);
    } catch (err) {
        // Never let FCM failures surface to callers — log and continue
        console.error(`❌ FCM Push failed for user ${userId}:`, err.message);
    }
};

module.exports = { messaging, sendPushNotification };
