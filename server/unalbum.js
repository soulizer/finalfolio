import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const STATE_TTL_MS = 10 * 60 * 1000;
const TOKEN_REFRESH_MARGIN_MS = 90 * 1000;
// unalbum.com can be slow to accept a *cold* TCP/TLS connection from some
// networks (10 s connect timeout, then a pooled socket answers in ~100 ms).
// Retrying only connection-level failures is safe — no request was sent — and
// turns a failed sign-in into a slow but successful one.
const RETRYABLE_CONNECT_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'ECONNRESET',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'ENOTFOUND',
]);
const TOKEN_REQUEST_TIMEOUT_MS = 25_000;
const API_REQUEST_TIMEOUT_MS = 25_000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
const DEFAULT_SCOPES = 'profile email photos.read';
const MAX_PHOTO_PAGE = 60;

function base64url(buffer) {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest();
}

function sanitizeUrl(value, { allowEmpty = false } = {}) {
  const raw = String(value ?? '').trim();
  if (!raw) {
    if (allowEmpty) {
      return '';
    }
    throw new Error('UnAlbum URL is not configured.');
  }
  const parsed = new URL(raw);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('UnAlbum URL must use http or https.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function readEnv(name) {
  return String(process.env[name] ?? '').trim();
}

/**
 * Reads the UnAlbum integration configuration once per call. The feature is
 * entirely opt-in: without a client id the whole surface stays hidden and every
 * endpoint answers "not configured" instead of failing halfway through a flow.
 */
export function readUnalbumConfig() {
  const baseUrl = readEnv('FINALFOLIO_UNALBUM_BASE_URL');
  const clientId = readEnv('FINALFOLIO_UNALBUM_CLIENT_ID');
  const clientSecret = readEnv('FINALFOLIO_UNALBUM_CLIENT_SECRET');
  const scopes = (readEnv('FINALFOLIO_UNALBUM_SCOPES') || DEFAULT_SCOPES)
    .split(/[\s,]+/)
    .map((scope) => scope.trim())
    .filter(Boolean);
  const redirectUri = readEnv('FINALFOLIO_UNALBUM_REDIRECT_URI');
  // UnAlbum serves photo bytes from this public CDN; the token is only for the
  // JSON API, so this origin must be allowed even though it is not the API host.
  const storageOrigins = Array.from(
    new Set([
      'https://storage.unalbum.com',
      ...(readEnv('FINALFOLIO_UNALBUM_STORAGE_ORIGINS') || '')
        .split(/[\s,]+/)
        .map((origin) => origin.trim())
        .filter(Boolean),
    ]),
  );

  let normalizedBase = '';
  try {
    normalizedBase = baseUrl ? sanitizeUrl(baseUrl) : '';
  } catch {
    normalizedBase = '';
  }

  return {
    baseUrl: normalizedBase,
    clientId,
    clientSecret,
    scopes,
    redirectUri,
    storageOrigins,
    configured: Boolean(normalizedBase && clientId),
  };
}

function normalizeTokenPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('UnAlbum returned an invalid token response.');
  }
  const accessToken = typeof payload.access_token === 'string' ? payload.access_token : '';
  if (!accessToken) {
    throw new Error('UnAlbum did not return an access token.');
  }
  const expiresIn = Number(payload.expires_in);
  return {
    accessToken,
    refreshToken: typeof payload.refresh_token === 'string' ? payload.refresh_token : null,
    scope: typeof payload.scope === 'string' ? payload.scope : null,
    tokenType: typeof payload.token_type === 'string' ? payload.token_type : 'Bearer',
    expiresAt:
      Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000).toISOString() : null,
  };
}

function sanitizeEmail(value) {
  if (typeof value !== 'string') {
    return '';
  }
  const email = value.trim().toLowerCase().slice(0, 160);
  // Anything that is not a usable address is treated as "not shared" so a
  // malformed value can never fail an otherwise valid sign-in.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

function sanitizeProfile(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('UnAlbum returned an invalid profile.');
  }
  const id = payload.id === undefined || payload.id === null ? '' : String(payload.id);
  if (!id) {
    throw new Error('UnAlbum profile has no account id.');
  }
  return {
    id,
    username: typeof payload.username === 'string' ? payload.username.slice(0, 64) : '',
    displayName:
      typeof payload.displayName === 'string'
        ? payload.displayName.slice(0, 120)
        : typeof payload.name === 'string'
          ? payload.name.slice(0, 120)
          : '',
    email: sanitizeEmail(payload.email),
    avatarUrl: typeof payload.avatarUrl === 'string' ? payload.avatarUrl.slice(0, 2048) : '',
  };
}

export function createUnalbumStore({ dataRoot, now = () => new Date().toISOString(), fetchImpl = fetch } = {}) {
  const stateDir = path.join(dataRoot, 'unalbum', 'states');
  const bindingDir = path.join(dataRoot, 'unalbum', 'bindings');

  async function ensureDirectories() {
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(bindingDir, { recursive: true, mode: 0o700 });
  }

  function statePath(state) {
    return path.join(stateDir, `${base64url(sha256(state))}.json`);
  }

  function bindingPath(userId) {
    return path.join(bindingDir, `${base64url(sha256(userId))}.json`);
  }

  async function writeJson(filename, value) {
    const tempFile = `${filename}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tempFile, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tempFile, filename);
  }

  async function readJson(filename) {
    try {
      return JSON.parse(await fs.readFile(filename, 'utf8'));
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  function buildRedirectUri(publicOrigin) {
    const config = readUnalbumConfig();
    if (config.redirectUri) {
      return config.redirectUri;
    }
    return `${publicOrigin.replace(/\/+$/, '')}/api/unalbum/callback`;
  }

  async function readBinding(userId) {
    if (!userId) {
      return null;
    }
    const payload = await readJson(bindingPath(userId));
    if (!payload || typeof payload.accessToken !== 'string' || !payload.account?.id) {
      return null;
    }
    return payload;
  }

  async function writeBinding(userId, binding) {
    await ensureDirectories();
    const previous = await readBinding(userId);
    const timestamp = now();
    await writeJson(bindingPath(userId), {
      ...binding,
      boundAt: previous?.boundAt ?? timestamp,
      updatedAt: timestamp,
    });
  }

  async function deleteBinding(userId) {
    await fs.rm(bindingPath(userId), { force: true });
  }

  /**
   * Starts an OAuth 2.1 authorization-code flow with PKCE (S256). The state
   * record is single-use, expires in ten minutes, and carries the FinalFolio
   * user that started a *binding* flow so the callback never trusts a cookie
   * alone.
   */
  // Unused states are only cleaned when they are consumed, so a burst of
  // abandoned flows could accumulate files. Sweep opportunistically once the
  // directory grows; the check is cheap and bounded.
  async function sweepExpiredStates() {
    const entries = await fs.readdir(stateDir).catch(() => []);
    if (entries.length < 64) {
      return;
    }
    const cutoff = Date.now() - STATE_TTL_MS;
    await Promise.all(
      entries.slice(0, 200).map(async (entry) => {
        const filename = path.join(stateDir, entry);
        const stats = await fs.stat(filename).catch(() => null);
        if (stats && stats.mtimeMs < cutoff) {
          await fs.rm(filename, { force: true }).catch(() => null);
        }
      }),
    );
  }

  async function startAuthorization({ intent, userId = null, publicOrigin, returnTo = '' }) {
    const config = readUnalbumConfig();
    if (!config.configured) {
      throw Object.assign(new Error('UnAlbum is not configured.'), { statusCode: 503, code: 'unalbum_not_configured' });
    }

    const state = base64url(crypto.randomBytes(32));
    const verifier = base64url(crypto.randomBytes(48));
    const challenge = base64url(sha256(verifier));
    const redirectUri = buildRedirectUri(publicOrigin);

    await ensureDirectories();
    await sweepExpiredStates();
    await writeJson(statePath(state), {
      intent,
      userId,
      verifier,
      redirectUri,
      returnTo: typeof returnTo === 'string' ? returnTo.slice(0, 500) : '',
      createdAt: now(),
      expiresAt: new Date(Date.now() + STATE_TTL_MS).toISOString(),
    });

    const authorizeUrl = new URL(`${config.baseUrl}/oauth/authorize`);
    authorizeUrl.searchParams.set('response_type', 'code');
    authorizeUrl.searchParams.set('client_id', config.clientId);
    authorizeUrl.searchParams.set('redirect_uri', redirectUri);
    authorizeUrl.searchParams.set('scope', config.scopes.join(' '));
    authorizeUrl.searchParams.set('state', state);
    authorizeUrl.searchParams.set('code_challenge', challenge);
    authorizeUrl.searchParams.set('code_challenge_method', 'S256');
    return { authorizeUrl: authorizeUrl.toString(), state, redirectUri };
  }

  /** Returns the state record exactly once; expired or unknown states are rejected. */
  async function consumeState(state) {
    const value = typeof state === 'string' ? state.trim() : '';
    if (!value || value.length > 200) {
      return null;
    }
    const filename = statePath(value);
    const record = await readJson(filename);
    await fs.rm(filename, { force: true });
    if (!record) {
      return null;
    }
    const expiresAt = Date.parse(record.expiresAt ?? '') || 0;
    if (!expiresAt || expiresAt < Date.now()) {
      return null;
    }
    return record;
  }

  async function fetchWithRetry(url, init, { attempts = 3 } = {}) {
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await fetchImpl(url, init);
      } catch (error) {
        lastError = error;
        const causeCode = error?.cause?.code;
        // A stalled cold TLS handshake surfaces as a timeout rather than a
        // connect error. Retrying is safe for the calls made here (GETs and a
        // code exchange that was never delivered), and it is what turns the
        // slow first connection into a successful sign-in.
        const canRetry =
          RETRYABLE_CONNECT_CODES.has(causeCode) || error?.name === 'TimeoutError' || error?.name === 'AbortError';
        if (!canRetry || attempt === attempts) {
          throw error;
        }
        console.warn(`UnAlbum request retry ${attempt}/${attempts} (${causeCode || error?.name || 'network'}).`);
        await sleep(400 * attempt);
      }
    }
    throw lastError;
  }

  async function requestToken(params) {
    const config = readUnalbumConfig();
    const body = new URLSearchParams(params);
    if (config.clientSecret) {
      body.set('client_id', config.clientId);
      body.set('client_secret', config.clientSecret);
    } else {
      body.set('client_id', config.clientId);
    }
    const response = await fetchWithRetry(`${config.baseUrl}/oauth/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body,
      signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      let code = '';
      try {
        code = String(JSON.parse(detail)?.error?.code ?? JSON.parse(detail)?.error ?? '');
      } catch {
        code = '';
      }
      if (params.grant_type === 'refresh_token' && (response.status === 400 || response.status === 401)) {
        const expired = new Error('The UnAlbum authorization expired. Reconnect your account.');
        expired.statusCode = 401;
        expired.code = 'unalbum_reconnect';
        throw expired;
      }
      throw new Error(`UnAlbum token exchange failed (${response.status}).${detail ? ` ${detail.slice(0, 200)}` : ''}`);
    }
    return normalizeTokenPayload(await response.json());
  }

  async function exchangeCode({ code, verifier, redirectUri }) {
    return requestToken({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
  }

  async function refreshAccessToken(binding) {
    if (!binding?.refreshToken) {
      throw new Error('The UnAlbum authorization expired. Reconnect your account.');
    }
    const refreshed = await requestToken({
      grant_type: 'refresh_token',
      refresh_token: binding.refreshToken,
    });
    return {
      ...binding,
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken ?? binding.refreshToken,
      scope: refreshed.scope ?? binding.scope,
      expiresAt: refreshed.expiresAt,
    };
  }

  async function apiRequest(binding, pathname, { method = 'GET', searchParams } = {}) {
    const config = readUnalbumConfig();
    let current = binding;
    if (current.expiresAt) {
      const expiresAt = Date.parse(current.expiresAt) || 0;
      if (expiresAt && expiresAt - Date.now() < TOKEN_REFRESH_MARGIN_MS) {
        current = await refreshAccessToken(current);
      }
    }

    const url = new URL(`${config.baseUrl}${pathname}`);
    if (searchParams) {
      Object.entries(searchParams).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
          url.searchParams.set(key, String(value));
        }
      });
    }

    const send = async (token) => {
      const response = await fetchWithRetry(url.toString(), {
        method,
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(API_REQUEST_TIMEOUT_MS),
      });
      return response;
    };

    let response = await send(current.accessToken);
    if (response.status === 401 && current.refreshToken) {
      current = await refreshAccessToken(current);
      response = await send(current.accessToken);
    }
    if (response.status === 429) {
      const retryAfter = Number(response.headers.get('retry-after') ?? '');
      const error = new Error('UnAlbum is rate limiting requests. Try again shortly.');
      error.statusCode = 429;
      error.code = 'unalbum_rate_limited';
      if (Number.isFinite(retryAfter) && retryAfter > 0) {
        error.retryAfterSeconds = retryAfter;
      }
      throw error;
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      const error = new Error(`UnAlbum request failed (${response.status}).${detail ? ` ${detail.slice(0, 200)}` : ''}`);
      error.statusCode = response.status === 401 ? 401 : 502;
      if (response.status === 401) {
        error.code = 'unalbum_reconnect';
      }
      throw error;
    }
    return { payload: await response.json(), binding: current };
  }

  /**
   * Runs a request against the stored binding and persists a rotated refresh
   * token immediately. UnAlbum invalidates the old refresh token on every use,
   * so a lost rotation would strand the account until it reconnects.
   */
  async function withUserBinding(userId, run) {
    const binding = await readBinding(userId);
    if (!binding) {
      const error = new Error('Connect your UnAlbum account first.');
      error.statusCode = 409;
      error.code = 'unalbum_not_bound';
      throw error;
    }
    try {
      const result = await run(binding);
      if (result.binding !== binding) {
        await writeBinding(userId, result.binding);
      }
      return result;
    } catch (error) {
      if (error?.code === 'unalbum_reconnect') {
        await deleteBinding(userId);
      }
      throw error;
    }
  }

  function listPhotosForUser(userId, options) {
    return withUserBinding(userId, (binding) => listPhotos(binding, options));
  }

  function getPhotoForUser(userId, photoId) {
    return withUserBinding(userId, (binding) => getPhoto(binding, photoId));
  }

  async function fetchProfile(binding) {
    const { payload, binding: current } = await apiRequest(binding, '/api/v1/me');
    return { profile: sanitizeProfile(payload?.user ?? payload?.data ?? payload), binding: current };
  }

  function normalizeVariantUrl(value) {
    if (typeof value !== 'string' || !value.trim()) {
      return '';
    }
    try {
      // UnAlbum may hand back relative paths; resolve them against the API
      // origin so the browser and the import path see the same absolute URL.
      return new URL(value.trim(), readUnalbumConfig().baseUrl).toString();
    } catch {
      return '';
    }
  }

  function normalizeVariant(variant) {
    if (!variant || typeof variant !== 'object') {
      return null;
    }
    const url = normalizeVariantUrl(variant.url);
    return {
      ...variant,
      ...(url ? { url } : {}),
    };
  }

  function normalizePhoto(photo) {
    return {
      id: photo?.id === undefined || photo?.id === null ? '' : String(photo.id).slice(0, 120),
      filename: typeof photo?.filename === 'string' ? photo.filename.slice(0, 200) : '',
      name: typeof photo?.name === 'string' ? photo.name.slice(0, 200) : '',
      width: Number.isFinite(photo?.width) ? Math.round(photo.width) : null,
      height: Number.isFinite(photo?.height) ? Math.round(photo.height) : null,
      bytes: Number.isFinite(photo?.bytes) ? Math.round(photo.bytes) : null,
      createdAt: typeof photo?.createdAt === 'string' ? photo.createdAt : null,
      analysis: photo?.analysis && typeof photo.analysis === 'object' ? photo.analysis : null,
      variants:
        photo?.variants && typeof photo.variants === 'object'
          ? {
              original: normalizeVariant(photo.variants.original),
              preview: normalizeVariant(photo.variants.preview),
              thumb: normalizeVariant(photo.variants.thumb),
            }
          : {},
    };
  }

  /** One photo with its variants and analysis, used by the import step. */
  async function getPhoto(binding, photoId) {
    const idPart = String(photoId ?? '').trim();
    if (!idPart || idPart.length > 120) {
      throw Object.assign(new Error('Unknown UnAlbum photo.'), { statusCode: 400 });
    }
    const { payload, binding: current } = await apiRequest(binding, `/api/v1/me/photos/${encodeURIComponent(idPart)}`);
    const photo = normalizePhoto(payload?.photo ?? payload?.data ?? payload);
    if (!photo.id) {
      throw Object.assign(new Error('Unknown UnAlbum photo.'), { statusCode: 404 });
    }
    return { photo, binding: current };
  }

  async function listPhotos(binding, { cursor = '', query = '', limit = MAX_PHOTO_PAGE } = {}) {
    const boundedLimit = Math.max(1, Math.min(MAX_PHOTO_PAGE, Number(limit) || MAX_PHOTO_PAGE));
    const { payload, binding: current } = await apiRequest(binding, '/api/v1/me/photos', {
      searchParams: { limit: boundedLimit, cursor, q: query },
    });
    const photos = Array.isArray(payload?.photos)
      ? payload.photos
      : Array.isArray(payload?.items)
        ? payload.items
        : Array.isArray(payload?.data)
          ? payload.data
          : [];
    return {
      binding: current,
      photos: photos.map(normalizePhoto).filter((photo) => photo.id),
      nextCursor:
        (typeof payload?.nextCursor === 'string' && payload.nextCursor) ||
        (typeof payload?.next_cursor === 'string' && payload.next_cursor) ||
        null,
    };
  }

  return {
    config: readUnalbumConfig,
    readBinding,
    writeBinding,
    deleteBinding,
    startAuthorization,
    consumeState,
    exchangeCode,
    refreshAccessToken,
    fetchProfile,
    listPhotos,
    getPhoto,
    listPhotosForUser,
    getPhotoForUser,
  };
}
