// Render's free plan puts the server to sleep after about 15 minutes without incoming requests, and the
// next request then waits 30-60 seconds while it wakes ("check your internet connection" in the apps).
// This pings the server's own public address so it never goes idle that long.
//
// Render sets RENDER_EXTERNAL_URL automatically, so this only runs on Render (never locally).
// KEEP_ALIVE_INTERVAL_SECONDS changes the interval (default 600 = 10 minutes; minimum 60).
// KEEP_ALIVE=off switches it off (e.g. after moving to a paid instance, which never sleeps).

function startKeepAlive() {
    const base = (process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
    if (!base || process.env.KEEP_ALIVE === 'off') return null;
    const seconds = Math.max(60, Number(process.env.KEEP_ALIVE_INTERVAL_SECONDS) || 600);
    const url = `${base}/api/version?keepalive=1`;
    let failures = 0;

    const ping = async () => {
        try {
            // /api/version doesn't touch the database, so this costs nothing against Atlas limits.
            const response = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'airgo-keepalive' } });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            if (failures) console.log(`💓 Keep-alive working again after ${failures} failed ping(s).`);
            failures = 0;
        } catch (error) {
            failures += 1;
            if (failures === 1 || failures % 6 === 0) console.warn(`💔 Keep-alive ping failed (${failures}x): ${error.message}`);
        }
    };

    const timer = setInterval(() => { void ping(); }, seconds * 1000);
    timer.unref?.();
    console.log(`💓 Keep-alive: pinging ${url} every ${seconds} seconds.`);
    return timer;
}

module.exports = { startKeepAlive };
