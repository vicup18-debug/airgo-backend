const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '../.env') });

const User = require('../models/user');
const AppMembership = require('../models/appMembership');
const { createMembership, legacyMemberships, profileForRegistration } = require('../services/appAccess');

async function migrate() {
    const apply = process.argv.includes('--apply');
    // --email=person@example.com limits the run to a single account (recommended for a first run).
    const emailArg = process.argv.find(arg => arg.startsWith('--email='));
    const onlyEmail = emailArg ? emailArg.slice('--email='.length).trim().toLowerCase() : '';
    if (emailArg && !onlyEmail) throw new Error('--email needs an address, e.g. --email=person@example.com');
    if (!process.env.MONGO_URI) throw new Error('MONGO_URI is required.');
    await mongoose.connect(process.env.MONGO_URI);

    const filter = { role: { $in: ['client', 'user', 'driver', 'partner'] } };
    if (onlyEmail) filter.email = onlyEmail;
    const users = await User.find(filter);
    if (onlyEmail && !users.length) {
        console.log(`No account with a legacy role was found for ${onlyEmail}. Nothing to do.`);
        return;
    }
    let existing = 0;
    let planned = 0;
    let created = 0;

    for (const user of users) {
        for (const access of legacyMemberships(user)) {
            const found = await AppMembership.exists({ userId: user._id, app: access.app, role: access.role });
            if (found) {
                existing += 1;
                continue;
            }
            planned += 1;
            if (!apply) continue;
            await createMembership(user, access, {
                status: access.status,
                metadata: { migratedFromLegacyRole: user.role },
                profile: profileForRegistration(user, access, user.toObject())
            });
            created += 1;
        }
    }

    console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', scope: onlyEmail || 'all legacy accounts', users: users.length, existing, planned, created }, null, 2));
    if (!apply) console.log('No records were changed. Re-run with --apply after reviewing this count.');
}

migrate()
    .catch(error => {
        console.error('Membership migration failed:', error);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
