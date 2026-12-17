const LIMITS = { make: 60, colour: 30, plate: 15 };
const ALLOWED = /^[\p{L}\p{N} .,'&/()-]+$/u;

/**
 * Merges the vehicle make, colour and plate a driver or dispatch rider sends into the details they
 * already have saved, so one field (say a mistyped plate) can be fixed without resending the rest.
 * Returns { vehicle } on success or { error } with a message that is safe to show the person.
 */
function mergeVehicleDetails(existing, input) {
    const vehicle = {
        make: String(existing?.make || '').trim(),
        colour: String(existing?.colour || '').trim(),
        plate: String(existing?.plate || '').trim()
    };
    let provided = false;
    for (const field of ['make', 'colour', 'plate']) {
        const raw = input?.[field];
        if (raw === undefined) continue;
        if (typeof raw !== 'string') return { error: `Vehicle ${field} must be text.` };
        provided = true;
        const value = raw.replace(/\s+/g, ' ').trim();
        if (value.length > LIMITS[field]) return { error: `Vehicle ${field} is too long.` };
        if (value && !ALLOWED.test(value)) return { error: `Vehicle ${field} can only use letters, numbers and basic punctuation.` };
        vehicle[field] = field === 'plate' ? value.toUpperCase() : value;
    }
    if (!provided) return { error: 'Send your vehicle make, colour or plate number.' };
    if (!vehicle.make || !vehicle.plate) return { error: 'Add your vehicle make and plate number.' };
    return { vehicle };
}

module.exports = { mergeVehicleDetails };
