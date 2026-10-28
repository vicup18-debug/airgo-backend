const mongoose = require('mongoose');

// One document per mobile app. The apps report their build number when they open; an admin
// picks the build everyone must be on, and older builds are asked to update from the Play Store.
const appReleaseSchema = new mongoose.Schema({
    app: { type: String, enum: ['client', 'vehicle', 'property'], required: true, unique: true },
    // The newest builds phones have opened recently, newest first (a few kept), with launch counts,
    // so the admin can see when a Play Store release has reached people.
    builds: [{
        _id: false,
        build: { type: Number, required: true },
        launches: { type: Number, default: 0 },
        firstSeenAt: { type: Date, default: Date.now },
        lastSeenAt: { type: Date, default: Date.now }
    }],
    // Phones on a build below this are asked to update. 0 = no prompt.
    promptBuild: { type: Number, default: 0 },
    // When true the prompt cannot be dismissed (use for breaking server changes only).
    required: { type: Boolean, default: false },
    message: { type: String, default: '' },
    updatedBy: { type: String, default: '' },
    updatedAt: { type: Date },
    notifiedBuild: { type: Number, default: 0 },
    notifiedAt: { type: Date },
    notifiedUsers: { type: Number, default: 0 }
});

module.exports = mongoose.models.AppRelease || mongoose.model('AppRelease', appReleaseSchema);
