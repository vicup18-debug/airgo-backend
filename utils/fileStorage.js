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
        try {
            const response = await axios.post(
                `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/auto/upload`,
                form.toString(),
                { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 30000, maxBodyLength: Infinity },
            );
            if (response.data?.secure_url) return response.data.secure_url;
            console.error('Cloudinary upload returned no URL; saving the file on the server instead.');
        } catch (error) {
            // Never block a sign-up or listing because file storage is misconfigured: log the exact
            // Cloudinary reason (e.g. "Invalid Signature", "Unknown API key") and keep the file locally.
            const reason = error.response?.data?.error?.message || error.message;
            console.error(`Cloudinary upload failed (${error.response?.status || 'no response'}): ${reason}. Saving the file on the server instead.`);
        }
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
