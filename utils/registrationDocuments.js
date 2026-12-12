const { storeFile, uniqueName } = require('./fileStorage');

/** Validates an uploaded ID / CAC / licence document (data URL) and stores it. Returns its URL. */
function documentError(message, code) {
    const error = new Error(message);
    error.status = 400;
    error.code = code;
    return error;
}

async function saveRegistrationDocument(dataUrl, prefix) {
    if (typeof dataUrl !== 'string') throw documentError('A required document is missing. Please add it and submit again.', 'DOCUMENT_MISSING');
    // Some Android pickers label JPEGs as image/jpg, and phones may wrap base64 across lines.
    const match = dataUrl.replace(/\s+/g, '').match(/^data:(image\/(?:jpeg|jpg|png|webp|heic|heif)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw documentError('Documents must be JPEG, PNG, WebP, HEIC, or PDF files.', 'DOCUMENT_TYPE_INVALID');
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > 8 * 1024 * 1024) throw documentError('Each document must be 8 MB or smaller.', 'DOCUMENT_TOO_LARGE');
    const mimeType = match[1] === 'image/jpg' ? 'image/jpeg' : match[1];
    return storeFile(buffer, mimeType, uniqueName(prefix), 'documents');
}

/**
 * Validates a profile photo (data URL) and stores it. Phones may wrap base64 across lines, so
 * whitespace is removed first. Returns the photo's URL.
 */
async function saveProfilePhoto(dataUrl, prefix = 'profile') {
    if (typeof dataUrl !== 'string') throw new Error('Choose a photo.');
    const match = dataUrl.replace(/\s+/g, '').match(/^data:(image\/(?:jpeg|jpg|png|webp|heic|heif));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw new Error('Your photo must be a JPEG, PNG, WebP or HEIC image.');
    const buffer = Buffer.from(match[2], 'base64');
    if (!buffer.length) throw new Error('That photo could not be read.');
    if (buffer.length > 5 * 1024 * 1024) throw new Error('Your photo must be 5 MB or smaller.');
    const mimeType = match[1] === 'image/jpg' ? 'image/jpeg' : match[1];
    return storeFile(buffer, mimeType, uniqueName(prefix), 'profiles');
}

module.exports = { saveProfilePhoto, saveRegistrationDocument };
