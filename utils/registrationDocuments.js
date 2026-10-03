const { storeFile, uniqueName } = require('./fileStorage');

/** Validates an uploaded ID / CAC / licence document (data URL) and stores it. Returns its URL. */
async function saveRegistrationDocument(dataUrl, prefix) {
    if (typeof dataUrl !== 'string') throw new Error('Both identity and CAC documents are required.');
    const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp|heic|heif)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw new Error('Documents must be JPEG, PNG, WebP, HEIC, or PDF files.');
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > 8 * 1024 * 1024) throw new Error('Each document must be 8 MB or smaller.');
    return storeFile(buffer, match[1], uniqueName(prefix), 'documents');
}

module.exports = { saveRegistrationDocument };
