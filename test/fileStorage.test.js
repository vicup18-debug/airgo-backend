const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const axios = require('axios');

const { storeFile, cloudinarySignature } = require('../utils/fileStorage');

test('Cloudinary signature signs sorted params followed by the secret', () => {
  const expected = crypto.createHash('sha1').update('folder=airgo/x&public_id=a&timestamp=1secret').digest('hex');
  assert.equal(cloudinarySignature({ timestamp: 1, public_id: 'a', folder: 'airgo/x' }, 'secret'), expected);
});

test('uploads go to Cloudinary when it is configured, and return its URL', async () => {
  const original = axios.post;
  const env = { ...process.env };
  Object.assign(process.env, { CLOUDINARY_CLOUD_NAME: 'demo', CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's' });
  let sent;
  axios.post = async (url, body) => { sent = { url, body: new URLSearchParams(body) }; return { data: { secure_url: 'https://res.cloudinary.com/demo/x.jpg' } }; };
  try {
    const url = await storeFile(Buffer.from('hi'), 'image/jpeg', 'partner-id-1', 'documents');
    assert.equal(url, 'https://res.cloudinary.com/demo/x.jpg');
    assert.equal(sent.url, 'https://api.cloudinary.com/v1_1/demo/auto/upload');
    assert.equal(sent.body.get('folder'), 'airgo/documents');
    assert.equal(sent.body.get('api_key'), 'k');
    assert.equal(sent.body.get('file'), `data:image/jpeg;base64,${Buffer.from('hi').toString('base64')}`);
    assert.ok(!sent.body.has('api_secret'), 'the secret is never sent');
  } finally {
    axios.post = original;
    process.env = env;
  }
});
