const express = require('express');
const helmet = require('helmet');
const crypto = require('node:crypto');
const https = require('node:https');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const multer = require('multer');

const app = express();

const API_KEY = process.env.LASTFM_API_KEY;
const SHARED_SECRET = process.env.LASTFM_SHARED_SECRET;
const MUSICBRAINZ_API_ROOT = 'https://musicbrainz.org/ws/2/';
const MUSICBRAINZ_USER_AGENT = 'Last.ing/1.0 ( https://github.com/comet-builds/Last.ing )';
const ITUNES_API_ROOT = 'https://itunes.apple.com';
const ALLOWED_ITUNES_IMAGE_HOSTS = new Set([
    'is1-ssl.mzstatic.com',
    'is2-ssl.mzstatic.com',
    'is3-ssl.mzstatic.com',
    'is4-ssl.mzstatic.com',
    'is5-ssl.mzstatic.com'
]);
const NUMERIC_ID_REGEX = /^\d{1,15}$/;
const SESSION_KEY_COOKIE = 'lastfm_session_key';
const USERNAME_COOKIE = 'lastfm_username';
const SESSION_COOKIE_MAX_AGE = 90 * 24 * 60 * 60 * 1000;
const CACHE_SIZE_LIMIT = 500;
const MAX_STRING_LENGTH = 500;
const MAX_BODY_SIZE = 256 * 1024; // 256KB
const COOKIE_SECRET = process.env.COOKIE_SECRET;
const API_ROOT = 'https://ws.audioscrobbler.com/2.0/';

const compareAscii = (a, b) => {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
};

const signParams = (params) => {
    let signatureString = '';
    const keys = Object.keys(params).sort(compareAscii);

    for (const key of keys) {
        if (key !== 'format' && key !== 'callback') {
            signatureString += key + params[key];
        }
    }

    return crypto.createHash('md5').update(signatureString + SHARED_SECRET).digest('hex');
};

const injectApiKey = (queryParams, bodyParams, isPost, hasBody) => {
    if (queryParams.has('api_key')) queryParams.set('api_key', API_KEY);
    if (bodyParams.has('api_key')) bodyParams.set('api_key', API_KEY);

    if (!queryParams.has('api_key') && !bodyParams.has('api_key')) {
        if (isPost && hasBody) bodyParams.set('api_key', API_KEY);
        else queryParams.set('api_key', API_KEY);
    }
};

const recalculateSignature = (queryParams, bodyParams, hasBody) => {
    const hadSig = queryParams.has('api_sig') || bodyParams.has('api_sig');

    if (hadSig) {
        queryParams.delete('api_sig');
        bodyParams.delete('api_sig');

        const allParams = Object.create(null);
        queryParams.forEach((value, key) => { allParams[key] = value; });
        bodyParams.forEach((value, key) => { allParams[key] = value; });

        const newSig = signParams(allParams);

        if (hasBody) bodyParams.set('api_sig', newSig);
        else queryParams.set('api_sig', newSig);
    }
};


// Vercel routes traffic through its edge network, adding exactly one trusted proxy
// By trusting the first proxy, we correctly identify the user IP and prevent spoofing.
app.set('trust proxy', 1);

const limiter = rateLimit({
	windowMs: 15 * 60 * 1000, // 15 minutes
	max: 100, // Limit each IP to 100 requests per `window` (here, per 15 minutes)
	standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
	legacyHeaders: false, // Disable the `X-RateLimit-*` headers
});

app.use(limiter);

app.use(helmet({
    crossOriginEmbedderPolicy: { policy: "credentialless" },
    crossOriginOpenerPolicy: { policy: "same-origin" },
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'none'"],
            baseUri: ["'none'"],
            fontSrc: ["'none'"],
            formAction: ["'none'"],
            frameAncestors: ["'none'"],
            frameSrc: ["'none'"],
            imgSrc: ["'none'"],
            objectSrc: ["'none'"],
            scriptSrc: ["'none'"],
            styleSrc: ["'none'"],
            upgradeInsecureRequests: [],
        },
    },
}));


app.use('/api/2.0/', express.raw({ type: '*/*', limit: MAX_BODY_SIZE }), (req, res) => {
    if (!API_KEY || !SHARED_SECRET) {
        return res.status(500).json({ error: 'Server misconfiguration: Missing API Key or Secret' });
    }

    const targetUrl = new URL(API_ROOT);
    const isPost = req.method === 'POST';

    const processRequest = (bodyBuffer) => {
        const options = {
            method: req.method,
            headers: { ...req.headers }
        };
        delete options.headers.host;
        delete options.headers['transfer-encoding'];

        const rawQueryString = req.originalUrl.split('?')[1] || '';
        const queryParams = new URLSearchParams(rawQueryString);
        let bodyParams = new URLSearchParams();
        let hasBody = false;

        if (isPost && bodyBuffer && bodyBuffer.length > 0) {
            bodyParams = new URLSearchParams(bodyBuffer.toString('utf8'));
            hasBody = true;
        }

        injectApiKey(queryParams, bodyParams, isPost, hasBody);
        recalculateSignature(queryParams, bodyParams, hasBody);

        for (const [key, value] of queryParams.entries()) {
            targetUrl.searchParams.append(key, value);
        }

        let finalBody = bodyBuffer;
        if (hasBody) {
            finalBody = Buffer.from(bodyParams.toString(), 'utf8');
            options.headers['content-length'] = finalBody.length.toString();
        }

        const proxyReq = https.request(targetUrl, options, (proxyRes) => {
            res.writeHead(proxyRes.statusCode, proxyRes.headers);
            proxyRes.pipe(res, { end: true });
        });

        proxyReq.on('error', (err) => {
            console.error('Reverse Proxy Error:', err.message);
            if (!res.headersSent) {
                res.status(500).json({ error: 'Proxy Request Failed', details: err.message });
            }
        });

        if (finalBody) proxyReq.write(finalBody);
        proxyReq.end();
    };

    if (isPost) {
        const contentLength = req.headers['content-length'];
        const isChunked = req.headers['transfer-encoding'] === 'chunked';
        const hasBodyContent = contentLength && contentLength !== '0';

        if (hasBodyContent || isChunked) {
            const contentType = req.headers['content-type'] || '';
            if (!contentType.includes('application/x-www-form-urlencoded')) {
                return res.status(415).json({ error: 'Unsupported Media Type' });
            }
        }
        processRequest(Buffer.isBuffer(req.body) ? req.body : null);
    } else {
        processRequest(null);
    }
});

app.use('/api/2.0/', (err, req, res, next) => {
    if (err?.status === 413) {
        return res.status(413).json({ error: 'Payload Too Large' });
    }
    next(err);
});

app.use(express.json({ limit: '256kb' }));
app.use(cookieParser(COOKIE_SECRET));

app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
});


const REQUEST_TIMEOUT_MS = 30000;

const parseResponseBody = (text) => {
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
};

const fetchJson = async (url, options = {}) => {
    const response = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });

    const text = await response.text();
    const data = parseResponseBody(text);

    if (!response.ok) {
        const error = new Error(`Request failed with status code ${response.status}`);
        error.response = {
            status: response.status,
            statusText: response.statusText,
            data
        };
        throw error;
    }

    return data;
};

// Simple LRU Cache for Album Info
class SimpleLRUCache {
    constructor(limit = CACHE_SIZE_LIMIT) {
        this.limit = limit;
        this.cache = new Map();
    }

    get(key) {
        if (!this.cache.has(key)) return undefined;
        const value = this.cache.get(key);
        // Refresh key
        this.cache.delete(key);
        this.cache.set(key, value);
        return value;
    }

    set(key, value) {
        if (this.cache.has(key)) {
            this.cache.delete(key);
        } else if (this.cache.size >= this.limit) {
            this.cache.delete(this.cache.keys().next().value);
        }
        this.cache.set(key, value);
    }
}

const albumCache = new SimpleLRUCache(CACHE_SIZE_LIMIT);
const albumSearchCache = new SimpleLRUCache(CACHE_SIZE_LIMIT);
const mbMbidCache = new SimpleLRUCache(CACHE_SIZE_LIMIT);
const mbTracklistCache = new SimpleLRUCache(CACHE_SIZE_LIMIT);
const searchCache = new SimpleLRUCache(CACHE_SIZE_LIMIT);

// --- Helper Functions ---

const clearSessionCookies = (res) => {
    res.clearCookie(SESSION_KEY_COOKIE, { httpOnly: true, secure: true, sameSite: 'Strict', signed: true });
    res.clearCookie(USERNAME_COOKIE, { httpOnly: true, secure: true, sameSite: 'Strict', signed: true });
};

const isInvalidSessionError = (error) => error?.response?.data?.error === 9;

const ensureString = (val, maxLength = MAX_STRING_LENGTH) => {
    if (typeof val !== 'string') return false;
    if (val.length > maxLength) return false;
    return true;
};

const toArray = (val) => {
    if (!val) return [];
    return Array.isArray(val) ? val : [val];
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isValidUUID = (val) => {
    return typeof val === 'string' && UUID_REGEX.test(val);
};

const isValidNumericId = (val) => {
    return typeof val === 'string' && NUMERIC_ID_REGEX.test(val);
};

const LUCENE_ESCAPE_REGEX = /([+\-!(){}[\]^"~*?:/\\&|])/g;

const escapeLucene = (str) => {
    return str.replaceAll(LUCENE_ESCAPE_REGEX, String.raw`\$1`);
};

const ITUNES_ARTWORK_SIZE_REGEX = /\b\d{1,4}x\d{1,4}bb\b/;

const normalizeItunesArtworkUrl = (url) => {
    if (typeof url !== 'string' || !url) return null;
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'https:' || !ALLOWED_ITUNES_IMAGE_HOSTS.has(parsed.hostname)) {
            return null;
        }
        return parsed.href;
    } catch {
        return null;
    }
};

const buildItunesImages = (artworkUrl100) => {
    const baseUrl = normalizeItunesArtworkUrl(artworkUrl100);
    if (!baseUrl) return [];

    if (!ITUNES_ARTWORK_SIZE_REGEX.test(baseUrl)) {
        return [{ size: 'medium', '#text': baseUrl }];
    }

    const sizes = [
        ['small', '100x100bb'],
        ['medium', '300x300bb'],
        ['large', '600x600bb'],
        ['extralarge', '1000x1000bb']
    ];

    return sizes.map(([size, dim]) => ({
        size,
        '#text': baseUrl.replace(ITUNES_ARTWORK_SIZE_REGEX, dim)
    }));
};

const fetchItunesJson = async (path, params = {}) => {
    const url = new URL(path, ITUNES_API_ROOT);
    if (Object.keys(params).length > 0) {
        url.search = new URLSearchParams(params).toString();
    }
    return await fetchJson(url);
};

const searchItunesAlbums = async (query) => {
    const data = await fetchItunesJson('/search', {
        term: query,
        entity: 'album',
        media: 'music',
        limit: '30'
    });

    const albums = toArray(data?.results)
        .filter((item) => item?.collectionName && item?.collectionId)
        .map((item) => ({
            name: item.collectionName,
            artist: item.artistName || '',
            image: buildItunesImages(item.artworkUrl100),
            albumId: String(item.collectionId)
        }));

    return deduplicateAlbums(albums);
};

const formatItunesAlbumInfo = (collection, tracks) => {
    const sortedTracks = [...tracks].sort((a, b) => {
        const discDiff = (a.discNumber || 1) - (b.discNumber || 1);
        if (discDiff !== 0) return discDiff;
        return (a.trackNumber || 0) - (b.trackNumber || 0);
    });

    return {
        album: {
            name: collection.collectionName || '',
            artist: collection.artistName || '',
            image: buildItunesImages(collection.artworkUrl100),
            albumId: String(collection.collectionId),
            tracks: {
                track: sortedTracks.map((t, index) => ({
                    name: t.trackName,
                    duration: Number.isFinite(t.trackTimeMillis) ? Math.round(t.trackTimeMillis / 1000) : 0,
                    artist: { name: t.artistName || collection.artistName || '' },
                    rank: index + 1
                }))
            }
        }
    };
};

const getItunesAlbumById = async (collectionId) => {
    if (!isValidNumericId(collectionId)) {
        return null;
    }

    const data = await fetchItunesJson('/lookup', {
        id: collectionId,
        entity: 'song',
        limit: '200'
    });
    const results = toArray(data?.results);
    const collection = results.find((r) => r?.wrapperType === 'collection');
    if (!collection) {
        return null;
    }

    const tracks = results.filter((r) => r?.wrapperType === 'track' && (!r.kind || r.kind === 'song') && r.trackName);
    return formatItunesAlbumInfo(collection, tracks);
};

const findBestItunesAlbumMatch = (results, artist, album) => {
    if (!results || results.length === 0) return null;

    const targetAlbum = album.trim().toLowerCase();
    const targetArtist = artist.trim().toLowerCase();

    const exactBoth = results.find(
        (item) => item.collectionName?.trim().toLowerCase() === targetAlbum && item.artistName?.trim().toLowerCase() === targetArtist
    );
    if (exactBoth) return exactBoth;

    const exactAlbumPartialArtist = results.find((item) => {
        const itemArtist = item.artistName?.trim().toLowerCase() || '';
        return item.collectionName?.trim().toLowerCase() === targetAlbum &&
            (itemArtist.includes(targetArtist) || targetArtist.includes(itemArtist));
    });
    if (exactAlbumPartialArtist) return exactAlbumPartialArtist;

    const looseOverlap = results.find((item) => {
        const itemTitle = item.collectionName?.trim().toLowerCase() || '';
        const itemArtist = item.artistName?.trim().toLowerCase() || '';
        const titleMatches = itemTitle.includes(targetAlbum) || targetAlbum.includes(itemTitle);
        const artistMatches = itemArtist.includes(targetArtist) || targetArtist.includes(itemArtist);
        return titleMatches && artistMatches;
    });

    return looseOverlap || results[0];
};

const getItunesAlbumByArtistAndName = async (artist, album) => {
    const data = await fetchItunesJson('/search', {
        term: `${artist} ${album}`.trim(),
        entity: 'album',
        media: 'music',
        limit: '15'
    });
    const results = toArray(data?.results).filter((item) => item?.collectionId && item?.collectionName);
    const bestMatch = findBestItunesAlbumMatch(results, artist, album);
    if (!bestMatch) {
        return null;
    }

    return await getItunesAlbumById(String(bestMatch.collectionId));
};

const scoreTrackMatch = (item, targetArtist, targetTrack) => {
    const itemArtist = item.artistName?.trim().toLowerCase() || '';
    const itemTrack = item.trackName?.trim().toLowerCase() || '';
    let score = 0;
    if (itemArtist === targetArtist) score += 2;
    else if (itemArtist.includes(targetArtist) || targetArtist.includes(itemArtist)) score += 1;
    if (itemTrack === targetTrack) score += 2;
    else if (itemTrack.includes(targetTrack) || targetTrack.includes(itemTrack)) score += 1;
    return score;
};

const searchItunesTrackAlbums = async (artist, track) => {
    const data = await fetchItunesJson('/search', {
        term: `${artist} ${track}`.trim(),
        entity: 'song',
        media: 'music',
        limit: '25'
    });

    const targetArtist = artist.trim().toLowerCase();
    const targetTrack = track.trim().toLowerCase();

    const sortedResults = toArray(data?.results)
        .filter((t) => t?.collectionName)
        .sort((a, b) => scoreTrackMatch(b, targetArtist, targetTrack) - scoreTrackMatch(a, targetArtist, targetTrack));

    const albums = sortedResults.map((t) => ({
        name: t.collectionName,
        artist: t.artistName || artist,
        image: buildItunesImages(t.artworkUrl100),
        ...(t.collectionId ? { albumId: String(t.collectionId) } : {})
    }));

    return deduplicateAlbums(albums);
};

const searchMusicBrainzRelease = async (artist, album) => {
    const cacheKey = JSON.stringify([artist, album]);
    const cachedData = mbMbidCache.get(cacheKey);

    if (cachedData !== undefined) {
        return cachedData;
    }

    const escapedAlbum = escapeLucene(album);
    const escapedArtist = escapeLucene(artist);

    const query = `release:${escapedAlbum} AND artist:${escapedArtist}`;
    const searchUrl = new URL(`${MUSICBRAINZ_API_ROOT}release/`);
    searchUrl.search = new URLSearchParams({ query, fmt: 'json' }).toString();

    const searchData = await fetchJson(searchUrl, {
        headers: {
            'User-Agent': MUSICBRAINZ_USER_AGENT
        }
    });

    const releases = searchData.releases;
    if (releases && releases.length > 0) {
        // Use the first result
        const mbid = releases[0].id;
        mbMbidCache.set(cacheKey, mbid);
        return mbid;
    }

    // Cache negative result
    mbMbidCache.set(cacheKey, null);
    return null;
};

const fetchMusicBrainzRelease = async (mbid) => {
    const lookupUrl = new URL(`${MUSICBRAINZ_API_ROOT}release/${encodeURIComponent(mbid)}`);
    lookupUrl.search = new URLSearchParams({
        inc: 'recordings+artist-credits',
        fmt: 'json'
    }).toString();

    const lookupData = await fetchJson(lookupUrl, {
        headers: {
            'User-Agent': MUSICBRAINZ_USER_AGENT
        }
    });

    return {
        title: lookupData.title || '',
        artist: lookupData['artist-credit']?.[0]?.artist?.name || lookupData['artist-credit']?.[0]?.name || '',
        media: lookupData.media || []
    };
};

const parseReleaseTracks = (media, defaultArtist) => {
    const tracks = [];
    let rank = 1;

    media.forEach(medium => {
        if (medium.tracks) {
            medium.tracks.forEach(track => {
                tracks.push({
                    name: track.title,
                    duration: track.length ? Math.round(track.length / 1000) : 0, // Convert ms to seconds
                    artist: {
                        name: track['artist-credit']?.[0]?.artist?.name || defaultArtist
                    },
                    rank: rank++
                });
            });
        }
    });

    return tracks;
};

const getReleaseTracks = async (mbid, defaultArtist) => {
    if (!isValidUUID(mbid)) {
        return [];
    }

    const cacheKey = mbid;
    const cachedData = mbTracklistCache.get(cacheKey);

    if (cachedData !== undefined) {
        return cachedData;
    }

    const { media } = await fetchMusicBrainzRelease(mbid);

    if (!media || media.length === 0) {
        // Cache negative result
        mbTracklistCache.set(cacheKey, []);
        return [];
    }

    const tracks = parseReleaseTracks(media, defaultArtist);

    mbTracklistCache.set(cacheKey, tracks);
    return tracks;
};

const getMusicBrainzTracklist = async (artist, album, mbid) => {
    let releaseMbid = mbid;

    if (releaseMbid && !isValidUUID(releaseMbid)) {
        console.warn('Invalid MBID format provided');
        releaseMbid = null;
    }

    // If no MBID, search for the release
    if (!releaseMbid) {
        releaseMbid = await searchMusicBrainzRelease(artist, album);
    }

    if (!releaseMbid) {
        return [];
    }

    return await getReleaseTracks(releaseMbid, artist);
};

const searchMusicBrainzAlbums = async (query) => {
    const searchUrl = new URL(`${MUSICBRAINZ_API_ROOT}release/`);
    searchUrl.search = new URLSearchParams({
        query: escapeLucene(query),
        limit: '25',
        fmt: 'json'
    }).toString();

    const data = await fetchJson(searchUrl, {
        headers: {
            'User-Agent': MUSICBRAINZ_USER_AGENT
        }
    });

    const albums = toArray(data?.releases)
        .filter((r) => r?.title)
        .map((r) => ({
            name: r.title,
            artist: r['artist-credit']?.[0]?.artist?.name || r['artist-credit']?.[0]?.name || '',
            image: [],
            mbid: r.id
        }));

    return deduplicateAlbums(albums);
};

const getMusicBrainzAlbumInfo = async (artist, album, mbid) => {
    let releaseMbid = mbid && isValidUUID(mbid) ? mbid : null;

    if (!releaseMbid && artist && album) {
        releaseMbid = await searchMusicBrainzRelease(artist, album);
    }

    if (!releaseMbid) {
        if (artist && album) {
            return {
                album: {
                    name: album,
                    artist,
                    image: [],
                    tracks: { track: [] }
                }
            };
        }
        return null;
    }

    const release = await fetchMusicBrainzRelease(releaseMbid);
    const resolvedArtist = artist || release.artist;
    const resolvedAlbum = album || release.title;
    const tracks = parseReleaseTracks(release.media, resolvedArtist);
    mbTracklistCache.set(releaseMbid, tracks);

    return {
        album: {
            name: resolvedAlbum,
            artist: resolvedArtist,
            mbid: releaseMbid,
            image: [],
            tracks: { track: tracks }
        }
    };
};

const searchMusicBrainzTrackAlbums = async (artist, track) => {
    const query = `recording:${escapeLucene(track)} AND artist:${escapeLucene(artist)}`;
    const searchUrl = new URL(`${MUSICBRAINZ_API_ROOT}recording/`);
    searchUrl.search = new URLSearchParams({
        query,
        limit: '10',
        fmt: 'json'
    }).toString();

    const data = await fetchJson(searchUrl, {
        headers: {
            'User-Agent': MUSICBRAINZ_USER_AGENT
        }
    });

    const albums = [];
    for (const recording of toArray(data?.recordings)) {
        const recArtist = recording['artist-credit']?.[0]?.artist?.name || artist;
        for (const rel of toArray(recording?.releases)) {
            if (rel?.title) {
                albums.push({
                    name: rel.title,
                    artist: recArtist,
                    image: [],
                    ...(rel.id ? { mbid: rel.id } : {})
                });
            }
        }
    }

    return deduplicateAlbums(albums);
};


const sanitizeError = (error) => {
    let responseData;
    if (error.response?.data && typeof error.response.data === 'object') {
        responseData = { error: error.response.data.error, message: error.response.data.message };
    } else if (typeof error.response?.data === 'string') {
        responseData = error.response.data;
    }

    return {
        message: error.message,
        status: error.response?.status,
        statusText: error.response?.statusText,
        responseData
    };
};

const handleRouteError = (res, error, contextMessage) => {
    const sanitizedError = sanitizeError(error);
    console.error(`${contextMessage}:`, sanitizedError);
    const status = error.response?.status || 500;

    if (status === 400 && sanitizedError.responseData) {
         return res.status(400).json(sanitizedError.responseData);
    }

    res.status(status).json({ error: contextMessage });
};

const prepareLastFmParams = (method, params, signed) => {
    if (!API_KEY) {
        throw new Error('Server misconfiguration: Missing API Key');
    }

    const requestParams = {
        method,
        api_key: API_KEY,
        ...params
    };

    if (signed) {
        if (!SHARED_SECRET) {
            throw new Error('Server misconfiguration: Missing API Secret');
        }
        const apiSig = signParams(requestParams);
        requestParams.api_sig = apiSig;
    }

    requestParams.format = 'json';
    return requestParams;
};

const executeLastFmRequest = async (httpMethod, requestParams) => {
    let data;

    if (httpMethod === 'POST') {
        data = await fetchJson(API_ROOT, {
            method: 'POST',
            body: new URLSearchParams(requestParams)
        });
    } else {
        const url = new URL(API_ROOT);
        url.search = new URLSearchParams(requestParams).toString();
        data = await fetchJson(url);
    }

    if (data.error) {
        const error = new Error(data.message);
        error.response = { data, status: 400 };
        throw error;
    }

    return data;
};

const makeLastFmRequest = async (method, params = {}, { signed = false, httpMethod = 'GET' } = {}) => {
    const requestParams = prepareLastFmParams(method, params, signed);
    return executeLastFmRequest(httpMethod, requestParams);
};

const validateAlbumInfoParams = (artist, album, mbid, id) => {
    if (id !== undefined && id !== '' && !isValidNumericId(id)) {
        return { error: 'Invalid id format: must be a numeric album ID' };
    }

    if (mbid !== undefined && mbid !== '' && !isValidUUID(mbid)) {
        return { error: 'Invalid mbid format: must be a valid UUID string' };
    }

    if ((id !== undefined && id !== '') || (mbid !== undefined && mbid !== '')) {
        return { error: null };
    }

    if (artist !== undefined || album !== undefined) {
        if (!ensureString(artist) || !ensureString(album) || !artist.trim() || !album.trim()) {
            return { error: `Invalid parameters: artist and album must be non-empty strings under ${MAX_STRING_LENGTH} characters` };
        }
        return { error: null };
    }

    return { error: 'Missing required parameters: (artist and album), id, or mbid' };
};

const hasAlbumTracks = (album) => {
    const tracks = album?.tracks?.track;
    return Array.isArray(tracks) ? tracks.length > 0 : !!tracks;
};

const updateAlbumTracks = (album, mbTracks) => {
    if (mbTracks.length > 0) {
        if (!album.tracks) {
            album.tracks = {};
        }
        album.tracks.track = mbTracks;
    }
};

const enrichAlbumWithMusicBrainzFallback = async (data, artist, album, mbid) => {
    if (hasAlbumTracks(data.album)) {
        return;
    }

    try {
        const mbTracks = await getMusicBrainzTracklist(
            data.album?.artist || artist,
            data.album?.name || album,
            data.album?.mbid || mbid
        );

        updateAlbumTracks(data.album, mbTracks);
    } catch {
        console.warn('MusicBrainz fallback failed');
    }
};

const validateTrackDataTypes = (artist, track, album, albumArtist, indexStr) => {
    if (!ensureString(artist) || !ensureString(track)) {
        return { isValid: false, error: `Invalid data types${indexStr}: artist, track, album, and albumArtist must be strings under ${MAX_STRING_LENGTH} characters` };
    }
    if (album && !ensureString(album)) {
        return { isValid: false, error: `Invalid data types${indexStr}: artist, track, album, and albumArtist must be strings under ${MAX_STRING_LENGTH} characters` };
    }
    if (albumArtist && !ensureString(albumArtist)) {
        return { isValid: false, error: `Invalid data types${indexStr}: artist, track, album, and albumArtist must be strings under ${MAX_STRING_LENGTH} characters` };
    }
    return { isValid: true };
};

const validateTrackData = (trackData, index) => {
    const indexStr = index === undefined ? '' : ` at index ${index}`;

    if (trackData === null || trackData === undefined || typeof trackData !== 'object') {
        return { isValid: false, error: `Invalid track data${indexStr}` };
    }

    const { artist, track, timestamp, album, albumArtist } = trackData;

    if (!artist || !track || !timestamp) {
        return { isValid: false, error: `Missing required fields${indexStr} (artist, track, timestamp)` };
    }

    const typeValidation = validateTrackDataTypes(artist, track, album, albumArtist, indexStr);
    if (!typeValidation.isValid) return typeValidation;

    if (typeof timestamp !== 'number' || !Number.isInteger(timestamp)) {
        return { isValid: false, error: `Invalid data type${indexStr}: timestamp must be an integer` };
    }

    return { isValid: true };
};

const validateScrobbleTrack = (trackData) => validateTrackData(trackData);

const validateBatchScrobbleTracks = (tracks) => {
    if (!tracks || !Array.isArray(tracks) || tracks.length === 0) {
        return { isValid: false, error: 'Missing tracks array' };
    }

    if (tracks.length > 50) {
        return { isValid: false, error: 'Batch limit exceeded: Max 50 tracks per request' };
    }

    for (let i = 0; i < tracks.length; i++) {
        const validation = validateTrackData(tracks[i], i);
        if (!validation.isValid) {
            return validation;
        }
    }

    return { isValid: true };
};

const formatScrobbleParams = (trackData, sessionKey) => {
    const params = {
        artist: trackData.artist,
        track: trackData.track,
        timestamp: trackData.timestamp,
        sk: sessionKey
    };

    if (trackData.album) params.album = trackData.album;
    if (trackData.albumArtist) params.albumArtist = trackData.albumArtist;

    return params;
};

const formatBatchScrobbleParams = (tracks, sessionKey) => {
    const params = { sk: sessionKey };

    tracks.forEach((trackData, index) => {
        params[`artist[${index}]`] = trackData.artist;
        params[`track[${index}]`] = trackData.track;
        params[`timestamp[${index}]`] = trackData.timestamp;

        if (trackData.album) {
            params[`album[${index}]`] = trackData.album;
        }
        if (trackData.albumArtist) {
            params[`albumArtist[${index}]`] = trackData.albumArtist;
        }
    });

    return params;
};

const deduplicateAlbums = (albums) => {
    const uniqueAlbums = [];
    const seen = new Map();

    for (const album of albums) {
        const nameLower = album.name.toLowerCase();

        let artistSet = seen.get(nameLower);
        if (!artistSet) {
            artistSet = new Set();
            seen.set(nameLower, artistSet);
        }

        const artistLower = album.artist.toLowerCase();

        if (!artistSet.has(artistLower)) {
            artistSet.add(artistLower);
            uniqueAlbums.push(album);
        }
    }

    return uniqueAlbums;
};

const lookupTrackAlbums = async (artist, track) => {
    const cacheKey = JSON.stringify(['track-albums', artist, track]);
    const cachedData = searchCache.get(cacheKey);
    if (cachedData !== undefined) {
        return cachedData;
    }

    let albums = [];
    try {
        albums = await searchItunesTrackAlbums(artist, track);
    } catch {
        console.warn('iTunes track lookup failed, falling back to MusicBrainz');
    }

    if (albums.length === 0) {
        try {
            albums = await searchMusicBrainzTrackAlbums(artist, track);
        } catch {
            console.warn('MusicBrainz track lookup failed');
        }
    }

    if (albums.length > 0) {
        searchCache.set(cacheKey, albums);
    }

    return albums;
};

// --- Routes ---

app.get('/api/login-url', (req, res) => {
    if (!API_KEY) {
        return res.status(500).json({ error: 'Server misconfiguration: Missing API Key' });
    }

    let frontendUrl = process.env.FRONTEND_URL;
    if (!frontendUrl && process.env.VERCEL_URL) {
        frontendUrl = `https://${process.env.VERCEL_URL}`;
    }

    if (!frontendUrl) {
        return res.status(500).json({ error: 'Server misconfiguration: Missing FRONTEND_URL or VERCEL_URL' });
    }

    const callbackUrl = `${frontendUrl.replace(/\/$/, '')}/#`;
    const authUrl = `https://www.last.fm/api/auth/?api_key=${API_KEY}&cb=${encodeURIComponent(callbackUrl)}`;
    res.json({ url: authUrl });
});

app.post('/api/auth', async (req, res) => {
    if (!COOKIE_SECRET) {
        return res.status(500).json({ error: 'Server misconfiguration: Missing Cookie Secret' });
    }

    const { token } = req.body;

    if (!token || typeof token !== 'string') {
        return res.status(400).json({ error: 'Token is required and must be a string' });
    }

    try {
        const sessionData = await makeLastFmRequest('auth.getSession', { token }, { signed: true });

        res.cookie(SESSION_KEY_COOKIE, sessionData.session.key, {
            httpOnly: true,
            secure: true,
            sameSite: 'Strict',
            signed: true,
            maxAge: SESSION_COOKIE_MAX_AGE
        });
        res.cookie(USERNAME_COOKIE, sessionData.session.name, {
            httpOnly: true,
            secure: true,
            sameSite: 'Strict',
            signed: true,
            maxAge: SESSION_COOKIE_MAX_AGE
        });

        const safeSession = { ...sessionData.session };
        delete safeSession.key;

        res.json({ session: safeSession });
    } catch (error) {
        handleRouteError(res, error, 'Failed to authenticate with Last.fm');
    }
});

app.get('/api/check-auth', (req, res) => {
    const sessionKey = req.signedCookies[SESSION_KEY_COOKIE];
    const username = req.signedCookies[USERNAME_COOKIE];

    if (!sessionKey) {
        return res.json({ authenticated: false });
    }

    if (username) {
        return res.json({
            authenticated: true,
            user: { name: username }
        });
    }

    // Legacy cookie support for users authenticated before lastfm_username cookie was added
    return res.json({ authenticated: true });
});

app.post('/api/logout', (req, res) => {
    clearSessionCookies(res);
    res.json({ message: 'Logged out' });
});

app.post('/api/scrobble', async (req, res) => {
    const sessionKey = req.signedCookies[SESSION_KEY_COOKIE];

    if (!sessionKey) {
        return res.status(401).json({ error: 'Unauthorized: No session key found' });
    }

    const validationResult = validateScrobbleTrack(req.body);
    if (!validationResult.isValid) {
        return res.status(400).json({ error: validationResult.error });
    }

    try {
        const params = formatScrobbleParams(req.body, sessionKey);
        const data = await makeLastFmRequest('track.scrobble', params, { signed: true, httpMethod: 'POST' });
        return res.json(data);
    } catch (error) {
        if (isInvalidSessionError(error)) {
            clearSessionCookies(res);
            return res.status(401).json({ error: 'Session expired. Please log in again.', sessionExpired: true });
        }
        handleRouteError(res, error, 'Failed to scrobble track');
    }
});

app.get('/api/lookup-track-albums', async (req, res) => {
    const { artist, track } = req.query;

    if (!ensureString(artist) || !ensureString(track)) {
        return res.status(400).json({ error: `Invalid parameters: artist and track must be strings under ${MAX_STRING_LENGTH} characters` });
    }

    if (artist === undefined || track === undefined || artist === '' || track === '') {
        return res.status(400).json({ error: 'Missing required parameters: artist and track' });
    }


    try {
        const uniqueAlbums = await lookupTrackAlbums(artist, track);
        res.json({ albums: uniqueAlbums });
    } catch (error) {
        handleRouteError(res, error, 'Failed to lookup albums');
    }
});

app.get('/api/search-album', async (req, res) => {
    const { query } = req.query;

    if (!ensureString(query)) {
        return res.status(400).json({ error: `Invalid query parameter: must be a string under ${MAX_STRING_LENGTH} characters` });
    }

    if (query === undefined || query.trim() === '') {
        return res.status(400).json({ error: 'Missing query parameter' });
    }

    const normalizedQuery = query.trim();
    const cachedData = albumSearchCache.get(normalizedQuery);
    if (cachedData !== undefined) {
        return res.json(cachedData);
    }

    try {
        let albums = [];
        try {
            albums = await searchItunesAlbums(normalizedQuery);
        } catch {
            console.warn('iTunes album search failed, falling back to MusicBrainz');
        }

        if (albums.length === 0) {
            albums = await searchMusicBrainzAlbums(normalizedQuery);
        }

        const responseData = {
            results: {
                albummatches: {
                    album: albums
                }
            }
        };

        if (albums.length > 0) {
            albumSearchCache.set(normalizedQuery, responseData);
        }
        return res.json(responseData);
    } catch (error) {
        handleRouteError(res, error, 'Failed to search for albums');
    }
});

const resolveAlbumInfo = async (artist, album, mbid, id) => {
    let data = null;

    if (id) {
        try {
            data = await getItunesAlbumById(id);
        } catch {
            console.warn('iTunes album lookup by ID failed');
        }
        if (!data && artist && album) {
            data = await getMusicBrainzAlbumInfo(artist, album, mbid);
        }
        return data;
    }

    if (artist && album) {
        try {
            data = await getItunesAlbumByArtistAndName(artist, album);
        } catch {
            console.warn('iTunes album lookup failed, falling back to MusicBrainz');
        }
        if (!data) {
            data = await getMusicBrainzAlbumInfo(artist, album, mbid);
        }
        return data;
    }

    if (mbid) {
        return await getMusicBrainzAlbumInfo(artist, album, mbid);
    }

    return null;
};

const getAlbumCacheKey = (artist, album, mbid, id) => {
    if (id) return `itunes:${id}`;
    if (mbid) return `mbid:${mbid}`;
    return JSON.stringify(['album', artist, album]);
};

app.get('/api/get-album-info', async (req, res) => {
    const { artist, album, mbid, id } = req.query;

    const validation = validateAlbumInfoParams(artist, album, mbid, id);
    if (validation.error) {
        return res.status(400).json({ error: validation.error });
    }

    try {
        const cacheKey = getAlbumCacheKey(artist, album, mbid, id);
        const cachedData = albumCache.get(cacheKey);

        if (cachedData) {
            return res.json(cachedData);
        }

        const data = await resolveAlbumInfo(artist, album, mbid, id);
        if (!data?.album) {
            return res.status(404).json({ error: 'Album not found' });
        }

        await enrichAlbumWithMusicBrainzFallback(data, artist, album, mbid);

        albumCache.set(cacheKey, data);
        return res.json(data);
    } catch (error) {
        handleRouteError(res, error, 'Failed to get album info');
    }
});

app.post('/api/scrobble-batch', async (req, res) => {
    const { tracks } = req.body;
    const sessionKey = req.signedCookies[SESSION_KEY_COOKIE];

    if (!sessionKey) {
        return res.status(401).json({ error: 'Unauthorized: No session key found' });
    }

    const validationResult = validateBatchScrobbleTracks(tracks);
    if (!validationResult.isValid) {
        return res.status(400).json({ error: validationResult.error });
    }

    try {
        const params = formatBatchScrobbleParams(tracks, sessionKey);
        const data = await makeLastFmRequest('track.scrobble', params, { signed: true, httpMethod: 'POST' });
        return res.json(data);
    } catch (error) {
        if (isInvalidSessionError(error)) {
            clearSessionCookies(res);
            return res.status(401).json({ error: 'Session expired. Please log in again.', sessionExpired: true });
        }
        handleRouteError(res, error, 'Failed to scrobble batch');
    }
});


const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 2 * 1024 * 1024 // 2 MB limit
    }
});

const generateACRCloudSignature = (accessSecret, accessKey, endpoint, dataType, signatureVersion, timestamp) => {
    const stringToSign = ['POST', endpoint, accessKey, dataType, signatureVersion, timestamp].join('\n');

    return crypto
        .createHmac('sha1', accessSecret)
        .update(Buffer.from(stringToSign, 'utf-8'))
        .digest()
        .toString('base64');
};

const createACRCloudFormData = (file, accessKey, dataType, signatureVersion, signature, timestamp) => {
    const formData = new FormData();
    const audioBlob = new Blob([file.buffer], { type: file.mimetype });
    formData.append('sample', audioBlob, file.originalname || 'sample.webm');
    formData.append('access_key', accessKey);
    formData.append('data_type', dataType);
    formData.append('signature_version', signatureVersion);
    formData.append('signature', signature);
    formData.append('sample_bytes', String(file.size));
    formData.append('timestamp', timestamp);
    return formData;
};

const parseACRCloudResponse = (data) => {
    const code = data?.status?.code;
    if (code === 0 && data.metadata?.music?.length > 0) {
        const trackInfo = data.metadata.music[0];
        const artist = trackInfo.artists && trackInfo.artists.length > 0 ? trackInfo.artists[0].name : '';
        const track = trackInfo.title || '';
        return { success: true, artist, track };
    }
    return {
        success: false,
        code,
        details: data?.status ? data.status.msg : 'Unknown error'
    };
};

const getACRCloudErrorResponse = ({ code, details }) => {
    if (code === 1001) {
        return { status: 404, body: { error: 'Could not identify the song.', details } };
    }
    if (typeof code === 'number' && code >= 3000) {
        return { status: 502, body: { error: `Recognition service error: ${details}`, details } };
    }
    return { status: 422, body: { error: `Could not identify the audio (${details}).`, details } };
};

const normalizeACRCloudHost = (rawHost) => {
    if (!rawHost) return '';
    const withoutProtocol = rawHost.trim().replace(/^https?:\/\//i, '');
    return withoutProtocol.split('/')[0];
};

app.post('/api/recognize', upload.single('audio'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No audio file provided' });
        }

        const host = normalizeACRCloudHost(process.env.ACRCLOUD_HOST);
        const accessKey = process.env.ACRCLOUD_ACCESS_KEY?.trim();
        const accessSecret = process.env.ACRCLOUD_ACCESS_SECRET?.trim();

        if (!host || !accessKey || !accessSecret) {
            return res.status(500).json({ error: 'ACRCloud credentials are not configured on the server.' });
        }

        const endpoint = '/v1/identify';
        const signatureVersion = '1';
        const dataType = 'audio';
        const timestamp = Math.floor(Date.now() / 1000).toString();

        const signature = generateACRCloudSignature(accessSecret, accessKey, endpoint, dataType, signatureVersion, timestamp);
        const formData = createACRCloudFormData(req.file, accessKey, dataType, signatureVersion, signature, timestamp);

        const data = await fetchJson(`https://${host}${endpoint}`, {
            method: 'POST',
            body: formData
        });

        const parsedResponse = parseACRCloudResponse(data);

        if (parsedResponse.success) {
            return res.json({ artist: parsedResponse.artist, track: parsedResponse.track });
        }

        const errorResponse = getACRCloudErrorResponse(parsedResponse);
        return res.status(errorResponse.status).json(errorResponse.body);
    } catch (error) {
        const safeMessage = typeof error?.message === 'string'
            ? error.message.replaceAll(/[\r\n]/g, ' ')
            : 'Unknown error';
        console.error('ACRCloud error:', safeMessage);
        res.status(500).json({ error: 'Failed to communicate with the recognition service.' });
    }
});

app.get('/api/health', (req, res) => {
    res.send('Last.ing Backend is running.');
});

app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(413).json({ error: 'Audio file too large (max 2MB)' });
        }
        return res.status(400).json({ error: err.message });
    }
    if (err?.status === 413) {
        return res.status(413).json({ error: 'Payload Too Large' });
    }
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
        return res.status(400).json({ error: 'Invalid JSON payload' });
    }
    next(err);
});

module.exports = app;
