/** Every document an applicant uploaded, labelled, from their user record and app profile (no duplicates). */
function applicationDocuments(user, profile = {}) {
    const candidates = [
        ['Profile photo', user.profileImageUrl],
        ['Valid ID', profile.identityDocumentUrl || user.idDocumentUrl],
        ["Driver's licence", profile.licenseDocumentUrl || user.driversLicenseUrl],
        ['CAC certificate', profile.cacCertificateUrl || user.cacCertificateUrl],
        ['Vehicle photo', profile.vehiclePhotoUrl || user.vehiclePhotoUrl],
        ['Vehicle registration', profile.vehicleRegistrationDocumentUrl],
        ['Roadworthiness certificate', profile.roadworthinessDocumentUrl],
        ['Vehicle insurance', profile.insuranceDocumentUrl]
    ];
    const seen = new Set();
    return candidates
        .filter(([, url]) => typeof url === 'string' && url.trim() && !seen.has(url) && seen.add(url))
        .map(([label, url]) => ({ label, url }));
}

function registeredVehicleOf(profile = {}) {
    const vehicle = profile.vehicle || {};
    return vehicle.make || vehicle.plate || vehicle.colour
        ? { make: vehicle.make || '', colour: vehicle.colour || '', plate: vehicle.plate || '' }
        : null;
}

module.exports = { applicationDocuments, registeredVehicleOf };
