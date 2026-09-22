const mongoose = require('mongoose');

const ratingSchema = new mongoose.Schema({
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true, index: true },
    raterId: { type: mongoose.Schema.Types.ObjectId, ref: 'user', required: true },
    subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'user', required: true, index: true },
    raterRole: { type: String, enum: ['client', 'driver', 'admin'], required: true },
    subjectRole: { type: String, enum: ['client', 'driver'], required: true },
    score: { type: Number, min: 1, max: 5, required: true },
    review: { type: String, trim: true, maxlength: 500, default: '' }
}, { timestamps: true });

ratingSchema.index({ bookingId: 1, raterId: 1, subjectId: 1 }, { unique: true });

module.exports = mongoose.models.Rating || mongoose.model('Rating', ratingSchema);
