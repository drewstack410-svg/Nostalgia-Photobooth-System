/**
 * List booth gallery sessions published to Cloudflare R2.
 * Desktop booths write manifests at `{folder}/s/{code}.json`.
 */

const crypto = require('crypto');
const https = require('https');
const { getR2Config } = require('../config/r2');

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const SESSION_KEY = /(?:^|\/)s\/([^/]+)\.json$/i;
const INDEX_TTL_MS = 5 * 60 * 1000;
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16 });

let sessionIndexCache = {
  expiresAt: 0,
  objects: [],
};

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodePath(value) {
  return String(value)
    .split('/')
    .map(encodeRfc3986)
    .join('/');
}

function signingKey(secret, dateStamp) {
  const kDate = hmac(`AWS4${secret}`, dateStamp);
  const kRegion = hmac(kDate, 'auto');
  const kService = hmac(kRegion, 's3');
  return hmac(kService, 'aws4_request');
}

function httpsGet(url, headers) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = https.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers,
        agent: httpsAgent,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.setTimeout(20000, () => {
      req.destroy();
      reject(new Error('R2 list timed out'));
    });
    req.on('error', reject);
    req.end();
  });
}

function decodeXml(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function tag(block, name) {
  const match = block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return match ? decodeXml(match[1]) : '';
}

function parseList(xml) {
  const contents = [];
  const re = /<Contents>([\s\S]*?)<\/Contents>/g;
  let match;
  while ((match = re.exec(xml))) {
    const block = match[1];
    contents.push({
      key: tag(block, 'Key'),
      lastModified: tag(block, 'LastModified'),
      size: Number(tag(block, 'Size') || 0),
    });
  }

  return {
    contents,
    truncated: /<IsTruncated>true<\/IsTruncated>/.test(xml),
    next: tag(xml, 'NextContinuationToken'),
  };
}

async function listPage(cfg, prefix, token) {
  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${encodePath(cfg.bucket)}`;
  const query = [
    ['list-type', '2'],
    ['max-keys', '1000'],
  ];
  if (token) query.push(['continuation-token', token]);
  if (prefix) query.push(['prefix', prefix]);
  query.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const canonicalQuery = query.map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`).join('&');

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const headersToSign = {
    host,
    'x-amz-content-sha256': EMPTY_SHA256,
    'x-amz-date': amzDate,
  };
  const signedHeaderNames = Object.keys(headersToSign).sort();
  const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${headersToSign[name]}\n`).join('');
  const signedHeaders = signedHeaderNames.join(';');
  const canonicalRequest = [
    'GET',
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    EMPTY_SHA256,
  ].join('\n');
  const credentialScope = `${dateStamp}/auto/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');
  const signature = crypto
    .createHmac('sha256', signingKey(cfg.secretAccessKey, dateStamp))
    .update(stringToSign, 'utf8')
    .digest('hex');

  const response = await httpsGet(`https://${host}${canonicalUri}?${canonicalQuery}`, {
    Host: host,
    'x-amz-content-sha256': EMPTY_SHA256,
    'x-amz-date': amzDate,
    Authorization: `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  });

  if (response.status < 200 || response.status >= 300) {
    const error = new Error(`R2 list failed (HTTP ${response.status})`);
    error.detail = response.text.slice(0, 400);
    throw error;
  }

  return parseList(response.text);
}

function publicObjectUrl(cfg, key) {
  if (!key) return '';
  if (/^https?:\/\//i.test(key)) return key;
  return `${cfg.publicUrl}/${encodePath(key)}`;
}

function asKeyList(value) {
  return []
    .concat(value || [])
    .map((item) => String(item || '').trim())
    .filter(Boolean);
}

async function readManifest(cfg, key) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(publicObjectUrl(cfg, key), {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function mapPool(items, limit, mapper) {
  const results = new Array(items.length);
  let index = 0;

  async function worker() {
    while (index < items.length) {
      const current = index;
      index += 1;
      results[current] = await mapper(items[current], current);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function toSession(cfg, object, manifest) {
  const match = object.key.match(SESSION_KEY);
  const code = match ? match[1] : '';
  if (!code || !manifest) return null;

  const photoKeys = asKeyList(manifest.ids);
  const fullKeys = asKeyList(manifest.fullIds);
  const printKey = String(manifest.print || '').trim();
  const gifKey = String(manifest.gif || '').trim();
  const photos = (photoKeys.length ? photoKeys : fullKeys).map((key) => publicObjectUrl(cfg, key));
  const coverUrl =
    publicObjectUrl(cfg, printKey) ||
    publicObjectUrl(cfg, gifKey) ||
    photos[0] ||
    '';

  return {
    code,
    title: String(manifest.title || 'Nostalgia Photobooth'),
    createdAt: object.lastModified || null,
    photoCount: photos.length,
    coverUrl,
    printUrl: publicObjectUrl(cfg, printKey),
    gifUrl: publicObjectUrl(cfg, gifKey),
    photos,
    galleryUrl: `${cfg.galleryBaseUrl}/?s=${encodeURIComponent(code)}`,
  };
}

async function listSessionObjects(cfg) {
  if (sessionIndexCache.objects.length && sessionIndexCache.expiresAt > Date.now()) {
    return sessionIndexCache.objects;
  }

  const prefix = `${cfg.folder}/s/`;
  const objects = [];
  let token = '';

  for (let pageNo = 0; pageNo < 40; pageNo += 1) {
    const page = await listPage(cfg, prefix, token);
    for (const object of page.contents) {
      if (SESSION_KEY.test(object.key)) objects.push(object);
    }
    if (!page.truncated || !page.next) break;
    token = page.next;
  }

  objects.sort((a, b) => String(b.lastModified || '').localeCompare(String(a.lastModified || '')));
  sessionIndexCache = {
    expiresAt: Date.now() + INDEX_TTL_MS,
    objects,
  };
  return objects;
}

async function listGallerySessions({ limit = 24, offset = 0 } = {}) {
  const cfg = getR2Config();
  if (!cfg.ok) {
    const error = new Error(`R2 is not configured. Set ${cfg.missing.join(', ')}.`);
    error.status = 503;
    throw error;
  }

  const objects = await listSessionObjects(cfg);
  const safeLimit = Math.min(Math.max(Number(limit) || 24, 1), 60);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  const pageObjects = objects.slice(safeOffset, safeOffset + safeLimit);

  const sessions = (
    await mapPool(pageObjects, 8, async (object) => {
      try {
        const manifest = await readManifest(cfg, object.key);
        return toSession(cfg, object, manifest);
      } catch (error) {
        console.error('Failed to read gallery manifest:', object.key, error.message);
        return null;
      }
    })
  ).filter(Boolean);

  const nextOffset = safeOffset + safeLimit < objects.length ? safeOffset + safeLimit : null;

  return {
    sessions,
    total: objects.length,
    nextOffset,
  };
}

module.exports = {
  listGallerySessions,
};
