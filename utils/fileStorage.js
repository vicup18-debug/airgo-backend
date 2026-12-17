const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const axios = require('axios');

/**
 * Where uploaded files (ID documents, CAC, licences, listing photos, profile pictures) are kept.
 *
 * With CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET set, files go to
 * Cloudinary and survive redeploys. Without them (local development) they are written to
 * public/uploads, which Render wipes on every deploy.
 */
function cloudinaryConfig() {
    const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
    const apiKey = (process.env.CLOUDINARY_API_KEY || '').trim();
    const apiSecret = (process.env.CLOUDINARY_API_SECRET || '').trim();
    return cloudName && apiKey && apiSecret ? { cloudName, apiKey, apiSecret } : null;
}

/** Cloudinary signs the alphabetically sorted parameters followed by the API secret. */
function cloudinarySignature(params, apiSecret) {
    const payload = Object.keys(params).sort().map((key) => `${key}=${params[key]}`).join('&');
    return crypto.createHash('sha1').update(payload + apiSecret).digest('hex');
}

/**
 * In production the server disk is wiped on every deploy, so a silent fallback to it loses people's
 * ID documents. Fail the upload with a clear, retryable error instead. Set ALLOW_LOCAL_FILE_FALLBACK=true
 * to restore the old behaviour.
 */
const localFallbackAllowed = () => process.env.NODE_ENV !== 'production' || process.env.ALLOW_LOCAL_FILE_FALLBACK === 'true';

function storageUnavailable(reason) {
    const error = new Error('We could not save your document right now. Please check your connection and try again in a moment.');
    error.status = 503;
    error.code = 'FILE_STORAGE_UNAVAILABLE';
    error.reason = reason;
    return error;
}

/**
 * Stores a file and returns its URL.
 * @param {Buffer} buffer file contents
 * @param {string} mimeType e.g. image/jpeg or application/pdf
 * @param {string} name file name without extension, unique enough to not collide
 * @param {string} folder logical folder, e.g. "documents" or "listings"
 */
async function storeFile(buffer, mimeType, name, folder) {
    const config = cloudinaryConfig();
    const safeName = String(name).replace(/[^A-Za-z0-9_-]/g, '-');
    if (config) {
        const params = { folder: `airgo/${folder}`, public_id: safeName, timestamp: Math.floor(Date.now() / 1000) };
        const form = new URLSearchParams({
            ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
            api_key: config.apiKey,
            signature: cloudinarySignature(params, config.apiSecret),
            file: `data:${mimeType};base64,${buffer.toString('base64')}`,
        });
        let lastReason = '';
        for (let attempt = 1; attempt <= 2; attempt += 1) {
            try {
                const response = await axios.post(
                    `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/auto/upload`,
                    form.toString(),
                    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 30000, maxBodyLength: Infinity },
                );
                if (response.data?.secure_url) return response.data.secure_url;
                lastReason = 'Cloudinary returned no URL';
                console.error(`Cloudinary upload returned no URL (attempt ${attempt}).`);
            } catch (error) {
                // Log the exact Cloudinary reason (e.g. "Invalid Signature", "Unknown API key").
                const status = error.response?.status;
                lastReason = error.response?.data?.error?.message || error.message;
                console.error(`Cloudinary upload failed (attempt ${attempt}, ${status || 'no response'}): ${lastReason}`);
                const retryable = !status || status >= 500 || status === 429;
                if (!retryable) break;
            }
            if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 600));
        }
        if (!localFallbackAllowed()) throw storageUnavailable(lastReason);
        console.error('Saving the file on the local disk instead (development only).');
    } else if (!localFallbackAllowed()) {
        console.error('CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET are not set. Refusing to keep uploads on the server disk, which Render wipes on every deploy.');
        throw storageUnavailable('Cloudinary is not configured');
    }
    const extension = mimeType === 'application/pdf' ? 'pdf' : mimeType.split('/')[1].replace('jpeg', 'jpg');
    const directory = path.join(__dirname, '../public/uploads');
    fs.mkdirSync(directory, { recursive: true });
    const fileName = `${safeName}.${extension}`;
    fs.writeFileSync(path.join(directory, fileName), buffer);
    return `/uploads/${fileName}`;
}

/** A random suffix so file names can't be guessed. */
const uniqueName = (prefix) => `${prefix}-${Date.now()}-${crypto.randomBytes(5).toString('hex')}`;

module.exports = { storeFile, uniqueName, cloudinarySignature };
