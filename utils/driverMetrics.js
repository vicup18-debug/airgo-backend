const PERIODS = new Set(['today', 'week', 'month', 'all']);

function periodStart(period = 'week', now = new Date()) {
    if (!PERIODS.has(period)) throw new Error('period must be today, week, month, or all');
    if (period === 'all') return null;

    const start = new Date(now);
    if (period === 'today') start.setHours(0, 0, 0, 0);
    if (period === 'week') start.setDate(start.getDate() - 7);
    if (period === 'month') start.setMonth(start.getMonth() - 1);
    return start;
}

function dateKey(date = new Date()) {
    return date.toISOString().slice(0, 10);
}

function onlineMinutesToday(driver, now = new Date()) {
    const stored = driver.onlineMinutesDate === dateKey(now)
        ? Number(driver.onlineMinutesToday || 0)
        : 0;
    if (!driver.isOnline || !driver.onlineSince) return Math.max(0, Math.floor(stored));

    const since = new Date(driver.onlineSince);
    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);
    const effectiveStart = since > startOfToday ? since : startOfToday;
    const currentSession = Math.max(0, (now.getTime() - effectiveStart.getTime()) / 60000);
    return Math.floor(stored + currentSession);
}

function payoutSummary(payments) {
    return payments.reduce((summary, payment) => {
        const amount = Number(payment.driverPayoutAmount || 0);
        summary.totalEarnings += amount;
        if (payment.payoutStatus === 'success') summary.paidOut += amount;
        else if (payment.payoutStatus === 'failed') summary.failed += amount;
        else summary.pending += amount;
        return summary;
    }, { totalEarnings: 0, pending: 0, paidOut: 0, failed: 0 });
}

function parseLimit(value, fallback = 20, maximum = 100) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed < 1) return fallback;
    return Math.min(parsed, maximum);
}

module.exports = { PERIODS, periodStart, dateKey, onlineMinutesToday, payoutSummary, parseLimit };
