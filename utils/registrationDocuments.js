const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function saveRegistrationDocument(dataUrl, prefix) {
    if (typeof dataUrl !== 'string') throw new Error('Both identity and CAC documents are required.');
    const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp|heic|heif)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw new Error('Documents must be JPEG, PNG, WebP, HEIC, or PDF files.');
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > 8 * 1024 * 1024) throw new Error('Each document must be 8 MB or smaller.');
    const extension = match[1] === 'application/pdf' ? 'pdf' : match[1].split('/')[1].replace('jpeg', 'jpg');
    const directory = path.join(__dirname, '../public/uploads');
    fs.mkdirSync(directory, { recursive: true });
    const name = `${prefix}-${Date.now()}-${crypto.randomBytes(5).toString('hex')}.${extension}`;
    fs.writeFileSync(path.join(directory, name), buffer);
    return `/uploads/${name}`;
}

module.exports = { saveRegistrationDocument };
