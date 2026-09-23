const axios = require('axios');
const express = require('express');

const router = express.Router();
const GOOGLE_PLACES_BASE_URL = 'https://places.googleapis.com/v1';
const REQUEST_TIMEOUT_MS = 8000;

function getApiKey() {
    return String(process.env.GOOGLE_MAPS_API_KEY || '').trim();
}

function googleHeaders(fieldMask) {
    return {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': getApiKey(),
        'X-Goog-FieldMask': fieldMask,
    };
}

function validSessionToken(value) {
    if (value === undefined || value === null || value === '') return undefined;
    const token = String(value).trim();
    return token.length <= 36 && /^[A-Za-z0-9_-]+$/.test(token) ? token : null;
}

function validLocation(value) {
    if (!value || typeof value !== 'object') return undefined;
    const latitude = Number(value.latitude);
    const longitude = Number(value.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        return null;
    }
    return { latitude, longitude };
}

function googleError(res, error, action) {
    const status = error.response?.status;
    const googleMessage = error.response?.data?.error?.message;
    console.error(`Google Places ${action} failed`, { status, message: googleMessage || error.message });
    return res.status(502).json({ message: 'Location search is temporarily unavailable. Please try again.' });
}

router.post('/autocomplete', async (req, res) => {
    const input = String(req.body?.input || '').trim();
    const sessionToken = validSessionToken(req.body?.sessionToken);
    const location = validLocation(req.body?.location);

    if (input.length < 2 || input.length > 200) {
        return res.status(400).json({ message: 'Search text must contain between 2 and 200 characters.' });
    }
    if (sessionToken === null) {
        return res.status(400).json({ message: 'Invalid location search session token.' });
    }
    if (location === null) {
        return res.status(400).json({ message: 'Invalid location coordinates.' });
    }
    if (!getApiKey()) {
        return res.status(503).json({ message: 'Location search is not configured.' });
    }

    const body = {
        input,
        includedRegionCodes: ['ng'],
        languageCode: 'en',
        ...(sessionToken ? { sessionToken } : {}),
        ...(location ? {
            locationBias: {
                circle: { center: location, radius: 50000 },
            },
        } : {}),
    };

    try {
        const response = await axios.post(`${GOOGLE_PLACES_BASE_URL}/places:autocomplete`, body, {
            headers: googleHeaders(
                'suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat',
            ),
            timeout: REQUEST_TIMEOUT_MS,
        });

        const suggestions = (response.data?.suggestions || []).flatMap((suggestion) => {
            const prediction = suggestion.placePrediction;
            const title = prediction?.structuredFormat?.mainText?.text;
            if (!prediction?.placeId || !title) return [];
            return [{
                placeId: prediction.placeId,
                title,
                subtitle: prediction.structuredFormat?.secondaryText?.text || '',
            }];
        });

        return res.json({ suggestions });
    } catch (error) {
        return googleError(res, error, 'autocomplete');
    }
});

router.get('/places/:placeId', async (req, res) => {
    const placeId = String(req.params.placeId || '').trim();
    const sessionToken = validSessionToken(req.query.sessionToken);

    if (!placeId || placeId.length > 300) {
        return res.status(400).json({ message: 'A valid place ID is required.' });
    }
    if (sessionToken === null) {
        return res.status(400).json({ message: 'Invalid location search session token.' });
    }
    if (!getApiKey()) {
        return res.status(503).json({ message: 'Location search is not configured.' });
    }

    try {
        const response = await axios.get(
            `${GOOGLE_PLACES_BASE_URL}/places/${encodeURIComponent(placeId)}`,
            {
                headers: googleHeaders('id,formattedAddress,location'),
                params: {
                    languageCode: 'en',
                    regionCode: 'NG',
                    ...(sessionToken ? { sessionToken } : {}),
                },
                timeout: REQUEST_TIMEOUT_MS,
            },
        );
        const place = response.data;
        if (!place?.location || !Number.isFinite(place.location.latitude) ||
            !Number.isFinite(place.location.longitude)) {
            return res.status(502).json({ message: 'Google did not return coordinates for this location.' });
        }
        return res.json({
            placeId: place.id || placeId,
            address: place.formattedAddress || '',
            latitude: place.location.latitude,
            longitude: place.location.longitude,
        });
    } catch (error) {
        return googleError(res, error, 'details request');
    }
});

module.exports = router;
