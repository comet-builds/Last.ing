const CONFIG = {
    BACKEND_URL: '/api',
    STORAGE_KEYS: {
        USERNAME: 'lastfm_username'
    }
};

const EDIT_ICON_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" class="icon" aria-hidden="true"><use href="assets/icons/sprite.svg#icon-square-pen"/></svg>`;
const DONE_ICON_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" class="icon" aria-hidden="true"><use href="assets/icons/sprite.svg#icon-check"/></svg>`;

const authSection = document.getElementById('auth-section');
const scrobbleSection = document.getElementById('scrobble-section');
const headerUserInfo = document.getElementById('header-user-info');
const loginBtn = document.getElementById('login-btn');
const logoutBtn = document.getElementById('logout-btn');
const scrobbleForm = document.getElementById('scrobble-form');
const statusMessage = document.getElementById('status-message');
const loadingSpinnerContainer = document.getElementById('loading-spinner-container');
const usernameDisplay = document.getElementById('username-display');

const artistInput = document.getElementById('artist');
const trackInput = document.getElementById('track');
const albumInput = document.getElementById('album');
const albumArtistInput = document.getElementById('album-artist');
const dateInput = document.getElementById('date');
const timeInput = document.getElementById('time');
const trackNowBtn = document.getElementById('track-now-btn');
const vaBtn = document.getElementById('va-btn');

const modeTrackBtn = document.getElementById('mode-track');
const modeAlbumBtn = document.getElementById('mode-album');
const albumScrobbleContainer = document.getElementById('album-scrobble-container');

const pinArtistBtn = document.getElementById('pin-artist');
const pinTrackBtn = document.getElementById('pin-track');
const pinAlbumBtn = document.getElementById('pin-album');
const pinAlbumArtistBtn = document.getElementById('pin-album-artist');

const listenBtn = document.getElementById('listen-btn');

const albumSearchView = document.getElementById('album-search-view');
const albumSearchInput = document.getElementById('album-search-input');
const albumSearchBtn = document.getElementById('album-search-btn');
const albumResults = document.getElementById('album-results');

const albumVerificationView = document.getElementById('album-verification-view');
const backToSearchBtn = document.getElementById('back-to-search');
const selectedAlbumName = document.getElementById('selected-album-name');
const selectedAlbumArtist = document.getElementById('selected-album-artist');
const albumLinkDisplay = document.getElementById('album-link-display');
const artistLinkDisplay = document.getElementById('artist-link-display');
const editAlbumBtn = document.getElementById('edit-album-btn');
const albumViewMode = document.getElementById('album-view-mode');
const albumEditMode = document.getElementById('album-edit-mode');
const albumDateInput = document.getElementById('album-date');
const albumDateGroup = albumDateInput ? albumDateInput.closest('.form-group') : null;
const albumTimeInput = document.getElementById('album-time');
const albumNowBtn = document.getElementById('album-now-btn');
const tracklistContainer = document.getElementById('tracklist-container');
const confirmAlbumScrobbleBtn = document.getElementById('confirm-album-scrobble-btn');
const albumTracksNotFound = document.getElementById('album-tracks-not-found');
const continueManualBtn = document.getElementById('continue-manual-btn');

const AppState = {
    user: {
        name: localStorage.getItem(CONFIG.STORAGE_KEYS.USERNAME)
    },
    ui: {
        statusTimeout: null
    },
    album: {
        tracks: [],
        selectAllBtn: null
    }
};

const DEFAULT_TRACK_DURATION = 180;

// --- Audio Recognition ---

function getAudioFilename(mimeType) {
    if (mimeType?.includes('mp4')) return 'sample.mp4';
    if (mimeType?.includes('ogg')) return 'sample.ogg';
    return 'sample.webm';
}

listenBtn.addEventListener('click', async () => {
    if (listenBtn.classList.contains('listen-active')) {
        return; // Already listening
    }

    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false
            }
        });
        listenBtn.classList.add('listen-active');
        showStatus('Listening…', 'success');

        const mediaRecorder = new MediaRecorder(stream);
        const audioChunks = [];

        mediaRecorder.addEventListener('dataavailable', event => {
            if (event.data.size > 0) {
                audioChunks.push(event.data);
            }
        });

        mediaRecorder.addEventListener('stop', async () => {
            listenBtn.classList.remove('listen-active');
            stream.getTracks().forEach(track => track.stop());

            const audioBlob = new Blob(audioChunks, { type: mediaRecorder.mimeType });

            if (audioBlob.size < 10000) {
                showStatus('Microphone is busy. Close background apps and try again.', 'error');
                return;
            }

            showStatus('Identifying…', 'success');

            const formData = new FormData();
            formData.append('audio', audioBlob, getAudioFilename(mediaRecorder.mimeType));

            try {
                const response = await fetch(`${CONFIG.BACKEND_URL}/recognize`, {
                    method: 'POST',
                    body: formData
                });

                const data = await response.json();

                if (!response.ok) {
                    throw new Error(data.error || data.details);
                }

                if (data.artist && data.track) {
                    artistInput.value = data.artist;
                    trackInput.value = data.track;
                    showStatus(`Identified: ${data.artist} - ${data.track}`, 'success');
                } else {
                    showStatus('Could not identify the song.', 'error');
                }
            } catch (error) {
                showStatus(error.message, 'error');
            }
        });

        mediaRecorder.start();

        // Record for 10 seconds
        setTimeout(() => {
            if (mediaRecorder.state !== 'inactive') {
                mediaRecorder.stop();
            }
        }, 10000);

    } catch {
        showStatus('Microphone access denied or unavailable.', 'error');
        listenBtn.classList.remove('listen-active');
    }
});

// --- Auth Functions ---

const doCheckAuth = async () => {
    try {
        const response = await fetch(`${CONFIG.BACKEND_URL}/check-auth`);
        const data = await response.json();

        if (data.authenticated) {
            const wasHidden = scrobbleSection.classList.contains('hidden');
            if (data.user?.name) {
                updateUserSession(data.user.name);
            }
            if (!AppState.user.name) {
                clearUserSession();
                showAuthUI();
                return;
            }
            showScrobbleUI(wasHidden);
        } else {
            clearUserSession();
            showAuthUI();
        }
    } catch {
        if (!AppState.user.name) {
            showAuthUI();
        }
    }
};

const doCheckAuthWithSpinner = withSpinner(doCheckAuth);

async function checkAuthStatus() {
    return await doCheckAuth();
}

async function checkAuthStatusWithSpinner() {
    return await doCheckAuthWithSpinner();
}

function clearUserSession() {
    localStorage.removeItem(CONFIG.STORAGE_KEYS.USERNAME);
    localStorage.removeItem('lastfm_user_image');
    AppState.user.name = null;
}

function showAuthUI() {
    authSection.classList.remove('hidden');
    scrobbleSection.classList.add('hidden');
    headerUserInfo.classList.add('hidden');
}

function showScrobbleUI(shouldRenderState = true) {
    authSection.classList.add('hidden');
    scrobbleSection.classList.remove('hidden');
    headerUserInfo.classList.remove('hidden');
    if (AppState.user.name) {
        usernameDisplay.textContent = AppState.user.name;
        usernameDisplay.href = `https://www.last.fm/user/${encodeLastFmParam(AppState.user.name)}`;
    }

    if (shouldRenderState) {
        renderStateFromUrl();
    }
}

loginBtn.addEventListener('click', withSpinner(async () => {
    try {
        const response = await fetch(`${CONFIG.BACKEND_URL}/login-url`);
        const data = await response.json();

        if (data.error) {
            throw new Error(data.error);
        }

        if (data.url && isLastFmDomain(data.url)) {
            globalThis.location.href = data.url;
        } else {
            throw new Error('No valid login URL returned from server');
        }
    } catch (error) {
        showStatus(`Login Failed: ${error.message}`, 'error');
    }
}));

const handleAuthCallback = withSpinner(async (token) => {
    try {
        const response = await fetch(`${CONFIG.BACKEND_URL}/auth`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ token })
        });

        const data = await response.json();

        if (data.error) {
            throw new Error(data.message || data.error);
        }

        updateUserSession(data.session.name);

        globalThis.history.replaceState({}, document.title, globalThis.location.pathname);
        showScrobbleUI();

    } catch (error) {
        showStatus(`Login Failed: ${error.message}`, 'error');
        showAuthUI();
    }
});

logoutBtn.addEventListener('click', async () => {
    try {
        await fetch(`${CONFIG.BACKEND_URL}/logout`, { method: 'POST' });
    } catch {
    }

    clearUserSession();
    showAuthUI();
});

// --- Utility Functions ---

function encodeLastFmParam(param) {
    if (!param) return '';
    return encodeURIComponent(param).replaceAll('%20', '+').replaceAll('%2B', '%252B');
}

function toArray(val) {
    if (!val) return [];
    return Array.isArray(val) ? val : [val];
}

function isValidUrl(url) {
    if (typeof url !== 'string') return false;
    return url.startsWith('https://');
}

function isLastFmDomain(url) {
    if (typeof url !== 'string') return false;
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'https:' && (parsed.hostname === 'www.last.fm' || parsed.hostname === 'last.fm');
    } catch {
        return false;
    }
}

function sanitizeString(str) {
    if (typeof str !== 'string') return '';
    return str.replace(/[<>&"']/g, (match) => {
        const escapeMap = {
            '<': '&lt;',
            '>': '&gt;',
            '&': '&amp;',
            '"': '&quot;',
            "'": '&#39;'
        };
        return escapeMap[match];
    });
}

function updateUserSession(name) {
    if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(name)) {
        return;
    }

    AppState.user.name = sanitizeString(name);
    localStorage.setItem(CONFIG.STORAGE_KEYS.USERNAME, AppState.user.name);
}

function setElementImage(element, images, preferences) {
    const imageUrls = getSortedImageUrls(images, preferences);
    return setImageWithFallback(element, imageUrls);
}

function getSortedImageUrls(images, preferences = ['large', 'extralarge', 'medium', 'small']) {
    if (!images || !Array.isArray(images)) return [];

    const sortedUrls = [];

    for (const size of preferences) {
        let url;

        for (const img of images) {
            if (img.size === size) {
                url = img['#text'];
                break;
            }
        }

        if (url && !sortedUrls.includes(url)) {
            sortedUrls.push(url);
        }
    }

    return sortedUrls;
}

function createFallbackSvg(el) {
    if (el.tagName.toLowerCase() === 'svg') return el;

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", el.className);
    if (el.id) svg.setAttribute("id", el.id);
    if (el.alt) {
        svg.setAttribute("role", "img");
        svg.setAttribute("aria-label", el.alt);
    } else {
        svg.setAttribute("aria-hidden", "true");
    }

    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "assets/icons/sprite.svg#icon-disc-3");
    svg.appendChild(use);

    if (el.parentNode) {
        el.parentNode.replaceChild(svg, el);
    }
    return svg;
}

function setImageWithFallback(element, imageUrls) {
    if (!imageUrls || imageUrls.length === 0) {
        return createFallbackSvg(element);
    }

    let imgElement = element;
    if (element.tagName.toLowerCase() === 'svg') {
        const img = document.createElement('img');
        const cls = element.getAttribute('class');
        if (cls) img.className = cls;
        if (element.id) img.id = element.id;
        const label = element.getAttribute('aria-label');
        if (label) img.alt = label;

        if (element.parentNode) {
            element.parentNode.replaceChild(img, element);
        }
        imgElement = img;
    }

    imgElement.onerror = null;

    let currentIndex = 0;

    const loadNext = () => {
        if (currentIndex >= imageUrls.length) {
            createFallbackSvg(imgElement);
            return;
        }

        const url = imageUrls[currentIndex];
        currentIndex++;
        imgElement.src = url;
    };

    imgElement.onerror = () => {
        loadNext();
    };

    loadNext();
    return imgElement;
}

function showStatus(message, type) {
    if (typeof message === 'string' && message.endsWith('.')) {
        message = message.slice(0, -1);
    }

    if (AppState.ui.statusTimeout) {
        clearTimeout(AppState.ui.statusTimeout);
        AppState.ui.statusTimeout = null;
    }

    statusMessage.textContent = message;
    statusMessage.className = type;
    statusMessage.classList.remove('hidden');

    statusMessage.classList.add('toast');

    AppState.ui.statusTimeout = setTimeout(() => {
        statusMessage.classList.add('hidden');
        AppState.ui.statusTimeout = null;
    }, 5000);
}

function toggleSpinner(show) {
    if (show) {
        loadingSpinnerContainer.classList.remove('hidden');
    } else {
        loadingSpinnerContainer.classList.add('hidden');
    }
}

function withSpinner(fn) {
    return async (...args) => {
        toggleSpinner(true);
        try {
            return await fn(...args);
        } finally {
            toggleSpinner(false);
        }
    };
}

function updateDateTimeInputs(dateObj, dateEl, timeEl) {
    if (!dateObj) return;

    const year = dateObj.getFullYear();
    const month = String(dateObj.getMonth() + 1).padStart(2, '0');
    const day = String(dateObj.getDate()).padStart(2, '0');
    const hours = String(dateObj.getHours()).padStart(2, '0');
    const minutes = String(dateObj.getMinutes()).padStart(2, '0');
    const seconds = String(dateObj.getSeconds()).padStart(2, '0');

    if (dateEl) dateEl.value = `${year}-${month}-${day}`;
    if (timeEl) timeEl.value = `${hours}:${minutes}:${seconds}`;
}

function setTimestampToNow(dateEl, timeEl) {
    const now = new Date();
    updateDateTimeInputs(now, dateEl, timeEl);
}

function syncVaButtonState() {
    if (!vaBtn || !albumArtistInput) return;
    if (albumArtistInput.value === 'Various Artists') {
        vaBtn.classList.add('active');
    } else {
        vaBtn.classList.remove('active');
    }
}

function getTimestampFromInputs(dateEl, timeEl) {
    const dateVal = dateEl.value;
    const timeVal = timeEl.value;

    if (!dateVal || !timeVal) return null;

    const dateObj = new Date(`${dateVal}T${timeVal}`);
    const timeMs = dateObj.getTime();
    if (Number.isNaN(timeMs)) return null;
    return Math.floor(timeMs / 1000);
}

// --- Toggle Logic ---

function showTrackMode() {
    modeTrackBtn.classList.add('active');
    modeAlbumBtn.classList.remove('active');
    scrobbleForm.classList.remove('hidden');
    albumScrobbleContainer.classList.add('hidden');
    artistInput.focus();
}

function showAlbumMode() {
    modeAlbumBtn.classList.add('active');
    modeTrackBtn.classList.remove('active');
    scrobbleForm.classList.add('hidden');
    albumScrobbleContainer.classList.remove('hidden');
    albumSearchInput.focus();
}

modeTrackBtn.addEventListener('click', () => {
    updateUrl({ mode: 'track', q: null, artist: null, album: null, id: null, mbid: null });
});

modeAlbumBtn.addEventListener('click', () => {
    updateUrl({ mode: 'album' });
});

// --- Pin Logic ---

function setupPin(btn) {
    if (!btn) return;
    btn.addEventListener('click', () => {
        btn.classList.toggle('active');
    });
}

setupPin(pinArtistBtn);
setupPin(pinTrackBtn);
setupPin(pinAlbumBtn);
setupPin(pinAlbumArtistBtn);

// --- Track Scrobble Logic ---

const submitScrobble = withSpinner(async (payload) => {
    try {
        const response = await fetch(`${CONFIG.BACKEND_URL}/scrobble`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        const data = await response.json();

        if (response.status === 401) {
            clearUserSession();
            showAuthUI();
            throw new Error(data.error || 'Session expired. Please log in again');
        }

        if (data.error) {
            throw new Error(data.message || data.error);
        }

        showStatus(`Scrobbled`, 'success');
        return true;

    } catch (error) {
        showStatus(`Error: ${error.message}`, 'error');
        return false;
    }
});

scrobbleForm.addEventListener('submit', async (e) => {
    e.preventDefault();

    const artist = artistInput.value;
    const track = trackInput.value;
    const album = albumInput.value;
    const albumArtist = albumArtistInput.value;
    const timestamp = getTimestampFromInputs(dateInput, timeInput);

    if (!artist || !track || !timestamp) {
        showStatus('Please fill in all required fields', 'error');
        return;
    }

    const payload = {
        artist,
        track,
        timestamp
    };

    if (album) payload.album = album;
    if (albumArtist) payload.albumArtist = albumArtist;

    const success = await submitScrobble(payload);

    if (success) {
        if (!pinArtistBtn.classList.contains('active')) artistInput.value = '';
        if (!pinTrackBtn.classList.contains('active')) trackInput.value = '';
        if (!pinAlbumBtn.classList.contains('active')) albumInput.value = '';
        if (!pinAlbumArtistBtn.classList.contains('active')) {
            albumArtistInput.value = '';
            syncVaButtonState();
        }

        setTimestampToNow(dateInput, timeInput);
    }
});

// --- Track Album Lookup Logic ---

const findAlbumBtn = document.getElementById('find-album-btn');
const trackAlbumResults = document.getElementById('track-album-results');

const fetchTrackAlbums = withSpinner(async (artist, track) => {
    trackAlbumResults.replaceChildren();
    trackAlbumResults.classList.remove('hidden');

    try {
        const response = await fetch(`${CONFIG.BACKEND_URL}/lookup-track-albums?artist=${encodeURIComponent(artist)}&track=${encodeURIComponent(track)}`);
        const data = await response.json();

        if (data.error) {
            throw new Error(data.message || data.error);
        }

        const albums = data.albums || [];

        if (albums.length === 0) {
            showStatus('No suitable albums found', 'error');
            trackAlbumResults.classList.add('hidden');
            return;
        }

        renderTrackAlbumResults(albums);

    } catch (error) {
        showStatus(`Error: ${error.message}`, 'error');
        trackAlbumResults.classList.add('hidden');
    }
});

if (findAlbumBtn) {
    findAlbumBtn.addEventListener('click', async () => {
        const artist = artistInput.value.trim();
        const track = trackInput.value.trim();

        if (!artist || !track) {
            showStatus('Please enter Artist and Track first', 'error');
            return;
        }

        await fetchTrackAlbums(artist, track);
    });
}

function createAlbumCard(album, onClick) {
    const card = document.createElement('div');
    card.className = 'album-card';

    const img = document.createElement('img');
    img.alt = album.name;
    img.className = 'album-cover';
    const coverEl = setElementImage(img, album.image);

    const info = document.createElement('div');
    info.className = 'album-info';

    const nameStr = document.createElement('strong');
    nameStr.textContent = album.name;

    const artistStr = document.createElement('span');
    artistStr.textContent = album.artist;

    info.appendChild(nameStr);
    info.appendChild(artistStr);

    card.appendChild(coverEl);
    card.appendChild(info);

    if (onClick) {
        card.addEventListener('click', () => onClick(album));
    }

    return card;
}

function renderTrackAlbumResults(albums) {
    trackAlbumResults.replaceChildren();

    if (!albums || albums.length === 0) {
        const noResults = document.createElement('p');
        noResults.className = 'no-results';
        noResults.textContent = 'No albums found for this track.';
        trackAlbumResults.appendChild(noResults);
        return;
    }

    const fragment = document.createDocumentFragment();

    albums.forEach(album => {
        const card = createAlbumCard(album, (selectedAlbum) => {
            albumInput.value = selectedAlbum.name;
            if (selectedAlbum.artist) {
                albumArtistInput.value = selectedAlbum.artist;
                syncVaButtonState();
            }

            trackAlbumResults.classList.add('hidden');
            trackAlbumResults.replaceChildren();
        });

        fragment.appendChild(card);
    });

    trackAlbumResults.appendChild(fragment);
}

// --- Album Search Logic ---

const fetchAlbumSearch = withSpinner(async (query) => {
    albumResults.replaceChildren();

    try {
        const response = await fetch(`${CONFIG.BACKEND_URL}/search-album?query=${encodeURIComponent(query)}`);
        const data = await response.json();

        if (data.error) {
            throw new Error(data.message || data.error);
        }

        const albums = toArray(data.results?.albummatches?.album);

        if (albums.length === 0) {
            showStatus('No albums found', 'error');
            return;
        }

        renderAlbumResults(albums);
        albumResults.dataset.query = query;

    } catch (error) {
        showStatus(`Error: ${error.message}`, 'error');
    }
});

async function performAlbumSearch() {
    const query = albumSearchInput.value.trim();
    if (!query) {
        showStatus('Please enter an artist or album name', 'error');
        return;
    }

    const currentParams = new URLSearchParams(globalThis.location.search);
    if (currentParams.get('q') !== query) {
        updateUrl({ mode: 'album', q: query, artist: null, album: null, id: null, mbid: null });
        return;
    }

    await fetchAlbumSearch(query);
}

albumSearchBtn.addEventListener('click', performAlbumSearch);

let lastCompositionEndAt = null;
albumSearchInput.addEventListener('compositionend', (e) => {
    lastCompositionEndAt = e.timeStamp;
});

albumSearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        if (e.isComposing) {
            return;
        }
        if (lastCompositionEndAt !== null && Math.abs(e.timeStamp - lastCompositionEndAt) < 50) {
            return;
        }
        void performAlbumSearch();
    }
});

function renderAlbumResults(albums) {
    albumResults.replaceChildren();

    if (!albums || albums.length === 0) {
        const noResults = document.createElement('p');
        noResults.className = 'no-results';
        noResults.textContent = 'No albums found.';
        albumResults.appendChild(noResults);
        return;
    }

    const fragment = document.createDocumentFragment();

    albums.forEach(album => {
        const card = createAlbumCard(album, selectAlbum);
        fragment.appendChild(card);
    });

    albumResults.appendChild(fragment);
}

// --- Album Selection & Verification Logic ---

const fetchAndSelectAlbum = withSpinner(async (album) => {
    try {
        const params = new URLSearchParams({
            artist: album.artist,
            album: album.name
        });
        if (album.albumId) {
            params.set('id', album.albumId);
        } else if (album.mbid) {
            params.set('mbid', album.mbid);
        }

        const url = `${CONFIG.BACKEND_URL}/get-album-info?${params.toString()}`;
        const response = await fetch(url);
        const data = await response.json();

        if (data.error) {
            throw new Error(data.message || data.error);
        }

        const albumInfo = data.album;
        prepareVerificationView(albumInfo);

    } catch (error) {
        showStatus(`Error: ${error.message}`, 'error');
    }
});

async function selectAlbum(album) {
    const currentParams = new URLSearchParams(globalThis.location.search);
    const urlArtist = currentParams.get('artist');
    const urlAlbum = currentParams.get('album');
    const urlId = currentParams.get('id');
    const urlMbid = currentParams.get('mbid');
    const urlQuery = currentParams.get('q');

    const targetId = album.albumId || null;
    const targetMbid = album.mbid || null;

    if (urlArtist !== album.artist || urlAlbum !== album.name || urlId !== targetId || urlMbid !== targetMbid) {
         updateUrl({
             mode: 'album',
             q: urlQuery,
             artist: album.artist,
             album: album.name,
             id: targetId,
             mbid: targetMbid
         });
         return;
    }

    await fetchAndSelectAlbum(album);
}

function prepareVerificationView(albumInfo) {
    toggleVerificationView(true);
    updateAlbumDetails(albumInfo);

    AppState.album.tracks = [];
    const trackArray = toArray(albumInfo.tracks?.track);

    if (trackArray.length === 0) {
        handleEmptyAlbum(albumInfo);
    } else {
        renderAlbumTracks(trackArray, albumInfo);
    }
}

function toggleVerificationView(show) {
    if (show) {
        albumSearchView.classList.add('hidden');
        albumVerificationView.classList.remove('hidden');
        if (albumViewMode) albumViewMode.classList.remove('hidden');
        if (albumEditMode) albumEditMode.classList.add('hidden');
        if (editAlbumBtn) {
            editAlbumBtn.innerHTML = EDIT_ICON_SVG;
            editAlbumBtn.title = "Edit Album Details";
            editAlbumBtn.setAttribute('aria-label', "Edit Album Details");
        }
    }
}

function updateAlbumDetails(albumInfo) {
    selectedAlbumName.value = albumInfo.name;
    selectedAlbumArtist.value = albumInfo.artist;

    if (artistLinkDisplay) {
        artistLinkDisplay.textContent = albumInfo.artist;
        artistLinkDisplay.href = `https://www.last.fm/music/${encodeLastFmParam(albumInfo.artist)}`;
    }
    if (albumLinkDisplay) {
        albumLinkDisplay.textContent = albumInfo.name;
        albumLinkDisplay.href = `https://www.last.fm/music/${encodeLastFmParam(albumInfo.artist)}/${encodeLastFmParam(albumInfo.name)}`;
    }

    const currentCover = document.getElementById('selected-album-cover');
    if (currentCover) {
        setElementImage(currentCover, albumInfo.image);
    }
}

function handleEmptyAlbum(albumInfo) {
    tracklistContainer.classList.add('hidden');
    confirmAlbumScrobbleBtn.classList.add('hidden');
    if (albumDateGroup) albumDateGroup.classList.add('hidden');

    if (albumTracksNotFound) albumTracksNotFound.classList.remove('hidden');

    if (continueManualBtn) {
        continueManualBtn.onclick = () => {
            modeTrackBtn.click();

            artistInput.value = albumInfo.artist;
            albumInput.value = albumInfo.name;
            albumArtistInput.value = albumInfo.artist;
            syncVaButtonState();

            if (!pinArtistBtn.classList.contains('active')) pinArtistBtn.click();
            if (!pinAlbumBtn.classList.contains('active')) pinAlbumBtn.click();
            if (!pinAlbumArtistBtn.classList.contains('active')) pinAlbumArtistBtn.click();

            trackInput.focus();
        };
    }
}

function renderAlbumTracks(trackArray, albumInfo) {
    tracklistContainer.classList.remove('hidden');
    confirmAlbumScrobbleBtn.classList.remove('hidden');
    if (albumDateGroup) albumDateGroup.classList.remove('hidden');
    if (albumTracksNotFound) albumTracksNotFound.classList.add('hidden');

    const headerRow = document.createElement('div');
    headerRow.className = 'track-row header';

    const selectAllBtn = document.createElement('button');
    selectAllBtn.className = 'btn secondary small-btn active';
    selectAllBtn.textContent = 'Select All';
    selectAllBtn.addEventListener('click', () => {
        const shouldCheckAll = !selectAllBtn.classList.contains('active');
        selectAllBtn.classList.toggle('active', shouldCheckAll);

        AppState.album.tracks.forEach(track => {
            if (track.checkbox) {
                track.checkbox.checked = shouldCheckAll;
            }
        });
        updateTrackTimestamps();
    });
    AppState.album.selectAllBtn = selectAllBtn;

    headerRow.appendChild(selectAllBtn);

    albumDateInput.removeEventListener('input', updateTrackTimestamps);
    albumTimeInput.removeEventListener('input', updateTrackTimestamps);

    const fragment = document.createDocumentFragment();

    trackArray.forEach((track, index) => {
        const row = createTrackRow(track, index, albumInfo);
        fragment.appendChild(row);
    });

    tracklistContainer.replaceChildren(headerRow, fragment);

    setTimestampToNow(albumDateInput, albumTimeInput);

    albumDateInput.addEventListener('input', updateTrackTimestamps);
    albumTimeInput.addEventListener('input', updateTrackTimestamps);

    setTimeout(updateTrackTimestamps, 0);
}

function createTrackCheckbox(trackObj, index) {
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = `track-${index}`;
    checkbox.checked = true;
    checkbox.setAttribute('aria-label', trackObj.name);
    checkbox.addEventListener('change', updateTrackTimestamps);
    trackObj.checkbox = checkbox;
    return checkbox;
}

function createTrackInfo(track, index, trackObj, albumInfo) {
    const trackInfo = document.createElement('div');
    trackInfo.className = 'track-info';

    const numSpan = document.createElement('span');
    numSpan.className = 'track-number';
    numSpan.textContent = `${index + 1}.`;

    const nameLink = document.createElement('a');
    nameLink.className = 'track-name';
    nameLink.textContent = track.name;

    if (track.url && isValidUrl(track.url)) {
        nameLink.href = track.url;
    } else {
        nameLink.href = `https://www.last.fm/music/${encodeLastFmParam(track.artist?.name || albumInfo.artist)}/_/${encodeLastFmParam(track.name)}`;
    }
    nameLink.target = '_blank';
    nameLink.rel = 'noopener noreferrer';

    const timestampSpan = document.createElement('span');
    timestampSpan.className = 'track-timestamp';
    timestampSpan.id = `timestamp-${index}`;
    trackObj.timestampSpan = timestampSpan;

    trackInfo.appendChild(numSpan);
    trackInfo.appendChild(nameLink);
    trackInfo.appendChild(timestampSpan);

    return trackInfo;
}

function createTrackRow(track, index, albumInfo) {
    const duration = Number.parseInt(track.duration) || DEFAULT_TRACK_DURATION;

    const trackObj = {
        name: track.name,
        artist: track.artist?.name || albumInfo.artist,
        duration: duration,
        album: albumInfo.name,
        albumArtist: albumInfo.artist
    };
    AppState.album.tracks.push(trackObj);

    const row = document.createElement('div');
    row.className = 'track-row';

    const checkbox = createTrackCheckbox(trackObj, index);
    const trackInfo = createTrackInfo(track, index, trackObj, albumInfo);

    row.addEventListener('click', (e) => {
        if (e.target === trackObj.checkbox) return;
        if (e.target.tagName === 'A') return;

        trackObj.checkbox.checked = !trackObj.checkbox.checked;
        updateTrackTimestamps();
    });

    row.appendChild(checkbox);
    row.appendChild(trackInfo);

    return row;
}

function formatLocalTime(timestamp, tzOffsetSeconds) {
    const localSeconds = timestamp - tzOffsetSeconds;
    const secondsInDay = ((localSeconds % 86400) + 86400) % 86400;

    const h = Math.floor(secondsInDay / 3600);
    const m = Math.floor((secondsInDay % 3600) / 60);
    const s = secondsInDay % 60;

    const pad = (n) => (n < 10 ? '0' + n : n);

    return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

function updateTrackTimestamps() {
    const endTimestamp = getTimestampFromInputs(albumDateInput, albumTimeInput);
    if (!endTimestamp) return;

    const checkedIndices = [];
    AppState.album.tracks.forEach((track, index) => {
        if (track.checkbox?.checked) {
            checkedIndices.push(index);
        } else if (track.timestampSpan) {
            track.timestampSpan.textContent = '';
        }
    });

    if (AppState.album.selectAllBtn) {
        const allChecked = AppState.album.tracks.length > 0 && checkedIndices.length === AppState.album.tracks.length;
        AppState.album.selectAllBtn.classList.toggle('active', allChecked);
    }

    if (checkedIndices.length === 0) return;

    let currentStart = endTimestamp;
    const tzOffsetSeconds = new Date(endTimestamp * 1000).getTimezoneOffset() * 60;

    for (let i = checkedIndices.length - 1; i >= 0; i--) {
        const trackIndex = checkedIndices[i];
        const track = AppState.album.tracks[trackIndex];

        track.calculatedTimestamp = currentStart;

        const span = track.timestampSpan;
        if (span) {
            const formattedTime = formatLocalTime(currentStart, tzOffsetSeconds);
            if (span.textContent !== formattedTime) {
                span.textContent = formattedTime;
            }
        }

        if (i > 0) {
            const prevTrackIndex = checkedIndices[i-1];
            const prevTrack = AppState.album.tracks[prevTrackIndex];
            currentStart -= prevTrack.duration;
        }
    }
}

backToSearchBtn.addEventListener('click', () => {
    const q = new URLSearchParams(globalThis.location.search).get('q');
    updateUrl({ mode: 'album', q: q, artist: null, album: null, id: null, mbid: null });
});

if (editAlbumBtn) {
    editAlbumBtn.addEventListener('click', () => {
        if (albumViewMode && albumEditMode) {
            const isEditing = !albumEditMode.classList.contains('hidden');

            if (isEditing) {
                // Save Changes
                const newAlbumName = selectedAlbumName.value.trim();
                const newArtistName = selectedAlbumArtist.value.trim();

                if (newAlbumName) albumLinkDisplay.textContent = newAlbumName;
                if (newArtistName) artistLinkDisplay.textContent = newArtistName;

                if (newAlbumName && newArtistName) {
                    albumLinkDisplay.href = `https://www.last.fm/music/${encodeLastFmParam(newArtistName)}/${encodeLastFmParam(newAlbumName)}`;
                    artistLinkDisplay.href = `https://www.last.fm/music/${encodeLastFmParam(newArtistName)}`;
                }

                albumViewMode.classList.remove('hidden');
                albumEditMode.classList.add('hidden');

                editAlbumBtn.innerHTML = EDIT_ICON_SVG;
                editAlbumBtn.title = "Edit Album Details";
                editAlbumBtn.setAttribute('aria-label', "Edit Album Details");
            } else {
                // Enter Edit Mode
                albumViewMode.classList.add('hidden');
                albumEditMode.classList.remove('hidden');
                selectedAlbumName.focus();

                editAlbumBtn.innerHTML = DONE_ICON_SVG;
                editAlbumBtn.title = "Save Changes";
                editAlbumBtn.setAttribute('aria-label', "Save Changes");
            }
        }
    });
}

// --- Batch Scrobbling Logic ---

const processBatchScrobble = withSpinner(async (tracksToScrobble) => {
    try {
        const batchSize = 50;
        const batches = [];

        for (let i = 0; i < tracksToScrobble.length; i += batchSize) {
            batches.push(tracksToScrobble.slice(i, i + batchSize));
        }

        await Promise.all(batches.map(async (batch) => {
            const response = await fetch(`${CONFIG.BACKEND_URL}/scrobble-batch`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tracks: batch })
            });

            const data = await response.json();
            if (response.status === 401) {
                clearUserSession();
                showAuthUI();
                throw new Error(data.error || 'Session expired. Please log in again');
            }
            if (data.error) {
                throw new Error(data.message || data.error);
            }
            return data;
        }));

        showStatus('Scrobbled', 'success');

    } catch (error) {
        showStatus(`Error: ${error.message}`, 'error');
    }
});

confirmAlbumScrobbleBtn.addEventListener('click', async () => {
    const endTimestamp = getTimestampFromInputs(albumDateInput, albumTimeInput);

    if (!endTimestamp) {
        showStatus('Please select a valid timestamp', 'error');
        return;
    }

    updateTrackTimestamps();

    const tracksToScrobble = [];
    const finalAlbumName = selectedAlbumName.value.trim();
    const finalAlbumArtist = selectedAlbumArtist.value.trim();

    AppState.album.tracks.forEach((track) => {
        if (track.checkbox?.checked) {
            if (!track.calculatedTimestamp) return;

            let finalArtist = track.artist;
            if (track.artist === track.albumArtist && finalAlbumArtist) {
                finalArtist = finalAlbumArtist;
            }

            tracksToScrobble.push({
                artist: finalArtist,
                track: track.name,
                album: finalAlbumName,
                albumArtist: finalAlbumArtist,
                timestamp: track.calculatedTimestamp
            });
        }
    });

    if (tracksToScrobble.length === 0) {
        showStatus('No tracks selected', 'error');
        return;
    }

    await processBatchScrobble(tracksToScrobble);
});

// --- Initialization ---

setTimestampToNow(dateInput, timeInput);
setTimestampToNow(albumDateInput, albumTimeInput);

if (trackNowBtn) {
    trackNowBtn.addEventListener('click', () => setTimestampToNow(dateInput, timeInput));
}

if (vaBtn && albumArtistInput) {
    vaBtn.addEventListener('click', () => {
        if (albumArtistInput.value === 'Various Artists') {
            albumArtistInput.value = '';
            vaBtn.classList.remove('active');
        } else {
            albumArtistInput.value = 'Various Artists';
            vaBtn.classList.add('active');
        }
    });

    albumArtistInput.addEventListener('input', syncVaButtonState);
}

if (albumNowBtn) {
    albumNowBtn.addEventListener('click', () => {
        setTimestampToNow(albumDateInput, albumTimeInput);
        updateTrackTimestamps();
    });
}

const searchParams = new URLSearchParams(globalThis.location.search);
const fragmentParams = new URLSearchParams(globalThis.location.hash.substring(1));
const token = fragmentParams.get('token') || searchParams.get('token');

// --- State Management ---

function updateUrl(params) {
    const url = new URL(globalThis.location);

    Object.keys(params).forEach(key => {
        if (params[key] === null) {
            url.searchParams.delete(key);
        } else {
            url.searchParams.set(key, params[key]);
        }
    });

    globalThis.history.pushState({}, '', url);
    renderStateFromUrl();
}

globalThis.addEventListener('popstate', renderStateFromUrl);

function renderStateFromUrl() {
    const params = new URLSearchParams(globalThis.location.search);
    const mode = params.get('mode') || 'track';

    if (mode === 'album') {
        handleAlbumModeState(params);
    } else {
        showTrackMode();
    }
}

function handleAlbumModeState(params) {
    showAlbumMode();
    const q = params.get('q');
    const artist = params.get('artist');
    const album = params.get('album');
    const id = params.get('id');
    const mbid = params.get('mbid');

    if (artist && album) {
        const currentArtist = selectedAlbumArtist.value;
        const currentAlbum = selectedAlbumName.value;
        const isVerificationView = !albumVerificationView.classList.contains('hidden');

        if (!isVerificationView || currentArtist !== artist || currentAlbum !== album) {
            void selectAlbum({
                artist,
                name: album,
                ...(id ? { albumId: id } : {}),
                ...(mbid ? { mbid } : {})
            });
        }
    } else if (q) {
        if (albumSearchInput.value !== q || albumResults.dataset.query !== q || albumResults.children.length === 0) {
            albumSearchInput.value = q;
            void performAlbumSearch();
        } else {
            albumVerificationView.classList.add('hidden');
            albumSearchView.classList.remove('hidden');
        }
    } else {
        albumVerificationView.classList.add('hidden');
        albumSearchView.classList.remove('hidden');
    }
}

if (token) {
    await handleAuthCallback(token);
} else if (AppState.user.name) {
    showScrobbleUI();
    await checkAuthStatus();
} else {
    showAuthUI();
    await checkAuthStatus();
}

if ('serviceWorker' in navigator) {
    globalThis.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch((error) => {
        });
    });
}
