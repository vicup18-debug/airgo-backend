const { initializeApp, cert } = require('firebase-admin/app');
const { getMessaging } = require('firebase-admin/messaging');
const axios = require('axios');
let messaging = null;

try {
    const serviceAccountBase64 = process.env.FIREBASE_SERVICE_ACCOUNT_B64;
    let serviceAccount = null;

    // FIREBASE_SERVICE_ACCOUNT_JSON: the downloaded service-account file pasted as-is.
    if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
        try {
            serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
        } catch (jsonErr) {
            console.error("❌ FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON:", jsonErr.message);
        }
    }

    if (!serviceAccount && serviceAccountBase64) {
        try {
            const decoded = Buffer.from(serviceAccountBase64, 'base64').toString('utf8');
            serviceAccount = JSON.parse(decoded);
        } catch (decErr) {
            console.error("❌ Failed to decode base64 FIREBASE_SERVICE_ACCOUNT_B64:", decErr);
        }
    } else if (!serviceAccount && process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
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
const isExpoPushToken = token => /^(ExponentPushToken|ExpoPushToken)\[[^\]]+\]$/.test(String(token || ''));

const sendExpoPush = async (token, title, body, data, channelId) => {
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
    if (process.env.EXPO_ACCESS_TOKEN) headers.Authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;
    const response = await axios.post('https://exp.host/--/api/v2/push/send', {
        to: token,
        title: String(title),
        body: String(body),
        sound: 'default',
        priority: 'high',
        channelId,
        data
    }, { headers, timeout: 10000 });
    return response.data?.data;
};

const sendPushNotification = async (userId, title, body, data = {}) => {
    // What happened to each device, so callers (and /api/user/push-test) can see why a push did not arrive.
    const results = [];
    if (!userId) return results;
    try {
        const User = require('../models/user');
        const user = await User.findById(userId).select('fcmToken pushTokens notificationPreferences').lean();
        if (!user) return results;

        const notificationType = String(data.type || '');
        let preference = 'tripUpdates';
        if (notificationType === 'ride_request') preference = 'rideRequests';
        else if (notificationType === 'chat_message' || notificationType === 'incoming_call') preference = 'chatMessages';
        else if (notificationType.includes('payout') || notificationType.includes('transfer')) preference = 'payouts';
        else if (notificationType === 'promotion') preference = 'promotions';
        else if (notificationType === 'app_update') preference = ''; // update notices always go out
        if (preference && user.notificationPreferences?.[preference] === false) {
            results.push({ ok: false, error: `turned off in notification settings (${preference})` });
            return results;
        }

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

        // Which of the user's apps should get it:
        //   /driver      → Airgo Drive (vehicle app) — ride drivers
        //   /car-hire    → Airgo Drive (vehicle app) — car-hire owners / dispatchers
        //   /partner     → Airgo Drive + Airgo Stay  — legacy partner catch-all
        //   hotel itemType → Airgo Stay (property app) only, via targetApp
        //   everything else → client app
        const targetApps = stringData.targetApp ? [stringData.targetApp]
            : (stringData.click_action === '/driver' || stringData.click_action === '/car-hire')
                ? ['vehicle']
                : stringData.click_action === '/partner'
                    ? ['vehicle', 'property']
                    : ['client'];
        const androidChannelId = stringData.channelId || 'airgo-urgent-alerts';
        const customSound = stringData.sound || 'default';
        
        delete stringData.channelId;
        delete stringData.sound;
        delete stringData.targetApp;

        const expoData = { ...stringData };
        // Only send to tokens that belong to the targeted app(s).
        // The legacy `fcmToken` field is not app-tagged so we intentionally skip it —
        // every active device should already have a properly tagged entry in pushTokens.
        const destinations = (user.pushTokens || [])
            .filter(item => targetApps.includes(item.app))
            .map(item => ({ token: item.token, provider: item.provider, app: item.app, platform: item.platform }))
            .filter((item, index, all) =>
                item.token && all.findIndex(candidate => candidate.token === item.token) === index
            );

        for (const destination of destinations) {
            if (destination.provider === 'expo' || isExpoPushToken(destination.token)) {
                try {
                    const ticket = await sendExpoPush(destination.token, title, body, expoData, androidChannelId);
                    if (ticket?.status === 'error' && ticket?.details?.error === 'DeviceNotRegistered') {
                        await User.updateOne({ _id: userId }, { $pull: { pushTokens: { token: destination.token } } });
                    }
                    results.push({ app: destination.app, provider: 'expo', ok: ticket?.status !== 'error', error: ticket?.status === 'error' ? (ticket?.details?.error || ticket?.message || 'error') : undefined });
                } catch (error) {
                    results.push({ app: destination.app, provider: 'expo', ok: false, error: error.message });
                    console.error(`❌ Expo Push failed for user ${userId}:`, error.response?.data || error.message);
                }
                continue;
            }
            if (!messaging) {
                results.push({ app: destination.app, provider: 'fcm', ok: false, error: 'Firebase is not set up on the server (FIREBASE_SERVICE_ACCOUNT_JSON / _B64 missing or invalid)' });
                continue;
            }
            const payload = {
                notification: {
                    title: String(title),
                    body: String(body)
                },
                data: stringData,
                token: destination.token,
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

        // 🟢 FOR RIDE REQUESTS: We previously deleted the FCM "notification" block.
        // However, this caused Android to drop the notification entirely if the app was in deep sleep.
        // We now leave the notification block intact so Google Play Services guarantees delivery,
        // and we rely on Notifee in the background task to add the full-screen wake overlay if possible.
        
            // One bad token (app uninstalled, old install) must not stop delivery to the user's other devices.
            try {
                await messaging.send(payload);
                results.push({ app: destination.app, provider: 'fcm', ok: true });
            } catch (error) {
                const code = error?.errorInfo?.code || error?.code || '';
                if (['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/invalid-argument'].includes(code)) {
                    await User.updateOne({ _id: userId }, { $pull: { pushTokens: { token: destination.token } } }).catch(() => undefined);
                }
                results.push({ app: destination.app, provider: 'fcm', ok: false, error: `${code || 'unknown'}: ${error.message}` });
                console.error(`❌ FCM Push failed for user ${userId} (${code || 'unknown'}):`, error.message);
            }
        }
        if (destinations.length) console.log(`📡 Push: Sent "${title}" to user ${userId}`);
        else console.log(`📭 Push: "${title}" not sent to user ${userId} — no ${targetApps.join('/')} device registered`);
    } catch (err) {
        // Never let FCM failures surface to callers — log and continue
        results.push({ ok: false, error: err.message });
        console.error(`❌ FCM Push failed for user ${userId}:`, err.message);
    }
    return results;
};

const isPushReady = () => Boolean(messaging);

module.exports = { isExpoPushToken, isPushReady, messaging, sendPushNotification };
