const mongoose = require('mongoose');
const Rating = require('../models/rating');

/** Someone's average star rating (one decimal) and how many ratings it is based on. */
async function ratingSummary(subjectId) {
    if (!subjectId || !mongoose.Types.ObjectId.isValid(String(subjectId))) return { average: null, count: 0 };
    const match = { subjectId: new mongoose.Types.ObjectId(String(subjectId)) };
    // A plain total and count (not $avg) so this also runs on lighter MongoDB-compatible databases.
    const [count, [summary]] = await Promise.all([
        Rating.countDocuments(match),
        Rating.aggregate([{ $match: match }, { $group: { _id: null, total: { $sum: '$score' } } }])
    ]);
    return count && summary
        ? { average: Number((summary.total / count).toFixed(1)), count }
        : { average: null, count: 0 };
}

module.exports = { ratingSummary };
