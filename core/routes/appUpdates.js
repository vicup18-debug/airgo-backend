const express = require('express');
const AppRelease = require('../../models/appRelease');
const User = require('../../models/user');
const { authMiddleware, superadminMiddleware } = require('../../middleware/auth');
const { sendPushNotification } = require('../../utils/firebase');

// Play Store update prompts for the three mobile apps.
//   GET /api/app-updates/check?app=client&platform=android&build=160   (public, called by the apps)
//   GET /api/app-updates                                               (admin: builds seen + settings)
//   PUT /api/app-updates/:app {promptBuild, required, message, notify} (admin)
const router = express.Router();

const APPS = {
    client: { name: 'Airgo', packageName: 'ng.airgo.app' },
    vehicle: { name: 'Airgo Drive', packageName: 'ng.airgo.drive' },
    property: { name: 'Airgo Stay', packageName: 'ng.airgo.stay' }
};
const MAX_BUILD = 10000000;
const KEEP_BUILDS = 6;
const CACHE_MS = 60 * 1000;
const RENOTIFY_MS = 60 * 60 * 1000;

const storeUrl = app => `https://play.google.com/store/apps/details?id=${APPS[app].packageName}`;
const marketUrl = app => `market://details?id=${APPS[app].packageName}`;
const parseBuild = value => {
    const build = Number(value);
    return Number.isInteger(build) && build > 0 && build <= MAX_BUILD ? build : 0;
};

// Settings are read on every app launch, so keep them in memory for a minute instead of reading Mongo each time.
const cache = new Map();
async function releaseFor(app) {
    const cached = cache.get(app);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.release;
    const release = await AppRelease.findOne({ app }).select('promptBuild required message').lean();
    cache.set(app, { release, at: Date.now() });
    return release;
}

// Launch counts are added up in memory and written once a minute (one write per build, not per launch).
const pendingLaunches = new Map();
async function flushLaunches() {
    if (!pendingLaunches.size) return;
    const entries = [...pendingLaunches.entries()];
    pendingLaunches.clear();
    const now = new Date();
    for (const [key, { count, firstAt }] of entries) {
        const [app, buildText] = key.split(':');
        const build = Number(buildText);
        try {
            const updated = await AppRelease.updateOne(
                { app, 'builds.build': build },
                { $inc: { 'builds.$.launches': count }, $set: { 'builds.$.lastSeenAt': now } }
            );
            if (updated.matchedCount) continue;
            await AppRelease.updateOne(
                { app },
                { $push: { builds: { $each: [{ build, launches: count, firstSeenAt: firstAt, lastSeenAt: now }], $sort: { build: -1 }, $slice: KEEP_BUILDS } } },
                { upsert: true }
            );
        } catch (error) {
            console.error('App update launch count error:', error.message);
        }
    }
}
const flushTimer = setInterval(() => { void flushLaunches(); }, CACHE_MS);
flushTimer.unref?.();

router.get('/check', async (req, res) => {
    const app = String(req.query.app || '');
    const build = parseBuild(req.query.build);
    const platform = String(req.query.platform || 'android');
    if (!APPS[app]) return res.status(400).json({ message: 'Unknown app.' });
    const answer = { app, build, updateAvailable: false, required: false, latestBuild: 0, message: '', storeUrl: storeUrl(app), marketUrl: marketUrl(app) };
    if (!build) return res.json(answer);
    try {
        if (platform === 'android') {
            const key = `${app}:${build}`;
            const pending = pendingLaunches.get(key);
            if (pending) pending.count += 1;
            else pendingLaunches.set(key, { count: 1, firstAt: new Date() });
        }
        const release = await releaseFor(app);
        const promptBuild = release?.promptBuild || 0;
        // Only Android has a store listing so far.
        if (platform === 'android' && promptBuild > build) {
            answer.updateAvailable = true;
            answer.required = Boolean(release.required);
            answer.latestBuild = promptBuild;
            answer.message = release.message || `A new version of ${APPS[app].name} is ready on the Play Store with the latest fixes and features.`;
        }
        res.json(answer);
    } catch (error) {
        console.error('App update check error:', error.message);
        res.json(answer); // never block the app because of this check
    }
});

const adminView = release => ({
    app: release.app,
    name: APPS[release.app].name,
    packageName: APPS[release.app].packageName,
    storeUrl: storeUrl(release.app),
    builds: (release.builds || []).slice().sort((a, b) => b.build - a.build),
    promptBuild: release.promptBuild || 0,
    required: Boolean(release.required),
    message: release.message || '',
    updatedBy: release.updatedBy || '',
    updatedAt: release.updatedAt || null,
    notifiedBuild: release.notifiedBuild || 0,
    notifiedAt: release.notifiedAt || null,
    notifiedUsers: release.notifiedUsers || 0
});

router.get('/', authMiddleware, superadminMiddleware, async (req, res) => {
    try {
        await flushLaunches();
        const releases = await AppRelease.find({}).lean();
        const byApp = new Map(releases.map(release => [release.app, release]));
        res.json({ apps: Object.keys(APPS).map(app => adminView(byApp.get(app) || { app })) });
    } catch (error) {
        console.error('App updates list error:', error);
        res.status(500).json({ message: 'Could not load app versions.' });
    }
});

// Pushes "update available" to everyone who has this app's notifications registered. Runs in the
// background, a few users at a time, so a big list does not flood the database.
async function notifyUsers(app, build, title, body) {
    let sent = 0;
    const cursor = User.find({ 'pushTokens.app': app }).select('_id').lean().cursor();
    let batch = [];
    const flush = async () => {
        await Promise.all(batch.map(id => sendPushNotification(id, title, body, {
            type: 'app_update', targetApp: app, build: String(build), click_action: '/update'
        }).then(results => { if (results.some(result => result.ok)) sent += 1; }).catch(() => undefined)));
        batch = [];
    };
    for await (const user of cursor) {
        batch.push(user._id);
        if (batch.length >= 3) await flush();
    }
    if (batch.length) await flush();
    await AppRelease.updateOne({ app }, { $set: { notifiedUsers: sent } }).catch(() => undefined);
    console.log(`📦 App update push for ${app} build ${build}: reached ${sent} users`);
    return sent;
}

router.put('/:app', authMiddleware, superadminMiddleware, async (req, res) => {
    const app = String(req.params.app);
    if (!APPS[app]) return res.status(404).json({ message: 'Unknown app.' });
    const body = req.body || {};
    const promptBuild = body.promptBuild === 0 || body.promptBuild === '0' ? 0 : parseBuild(body.promptBuild);
    if (body.promptBuild !== undefined && body.promptBuild !== 0 && body.promptBuild !== '0' && !promptBuild) {
        return res.status(400).json({ message: 'Enter the build number (versionCode) as a whole number.' });
    }
    const message = String(body.message ?? '').trim();
    if (message.length > 200) return res.status(400).json({ message: 'Keep the message under 200 characters.' });

    try {
        const existing = await AppRelease.findOne({ app }).lean();
        const nextBuild = body.promptBuild === undefined ? (existing?.promptBuild || 0) : promptBuild;
        const notify = Boolean(body.notify);
        if (notify && !nextBuild) return res.status(400).json({ message: 'Choose the build to update to before sending a notification.' });
        if (notify && existing?.notifiedBuild === nextBuild && existing?.notifiedAt
            && Date.now() - new Date(existing.notifiedAt).getTime() < RENOTIFY_MS) {
            return res.status(429).json({ message: 'A notification for this build went out less than an hour ago.' });
        }

        const update = {
            promptBuild: nextBuild,
            required: nextBuild ? Boolean(body.required ?? existing?.required) : false,
            message: body.message === undefined ? (existing?.message || '') : message,
            updatedBy: req.user?.email || String(req.user?._id || ''),
            updatedAt: new Date()
        };
        if (notify) Object.assign(update, { notifiedBuild: nextBuild, notifiedAt: new Date(), notifiedUsers: 0 });
        const release = await AppRelease.findOneAndUpdate({ app }, { $set: update }, { upsert: true, returnDocument: 'after' }).lean();
        cache.set(app, { release, at: Date.now() });

        if (notify) {
            const name = APPS[app].name;
            const text = update.message || `A new version of ${name} is on the Play Store. Update now for the latest fixes and features.`;
            setImmediate(() => { void notifyUsers(app, nextBuild, `Update ${name}`, text).catch(error => console.error('App update push error:', error.message)); });
        }
        res.json({ message: notify ? 'Saved. The notification is being sent now.' : 'Saved.', app: adminView(release) });
    } catch (error) {
        console.error('App update save error:', error);
        res.status(500).json({ message: 'Could not save.' });
    }
});

router.flushLaunches = flushLaunches;
module.exports = router;
