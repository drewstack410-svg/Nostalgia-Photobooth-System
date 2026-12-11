/**
 * GET /api/library
 * Lists image and video objects in the R2 bucket so /library can show them.
 * Credentials stay in Vercel env (same names as desktop/.env). Set LIBRARY_KEY
 * and send it as ?key= or header x-library-key — the list is not public.
 */
const crypto = require("crypto");
const https = require("https");

const EMPTY_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const IMAGE = /\.(jpe?g|png|gif|webp)$/i;

function hmac(key, data) {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodePath(p) {
  return p.split("/").map(encodeRfc3986).join("/");
}

function signingKey(secret, dateStamp) {
  const kDate = hmac(`AWS4${secret}`, dateStamp);
  const kRegion = hmac(kDate, "auto");
  const kService = hmac(kRegion, "s3");
  return hmac(kService, "aws4_request");
}

function httpsGet(url, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        path: `${u.pathname}${u.search}`,
        method: "GET",
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode || 0,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.setTimeout(20000, () => {
      req.destroy();
      reject(new Error("R2 list timed out"));
    });
    req.on("error", reject);
    req.end();
  });
}

function decodeXml(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m ? decodeXml(m[1]) : "";
}

function parseList(xml) {
  const contents = [];
  const re = /<Contents>([\s\S]*?)<\/Contents>/g;
  let m;
  while ((m = re.exec(xml))) {
    const block = m[1];
    contents.push({
      key: tag(block, "Key"),
      lastModified: tag(block, "LastModified"),
      size: Number(tag(block, "Size") || 0),
    });
  }
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const next = tag(xml, "NextContinuationToken");
  return { contents, truncated, next };
}

async function listPage(cfg, prefix, token) {
  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${encodePath(cfg.bucket)}`;
  const query = [
    ["list-type", "2"],
    ["max-keys", "1000"],
  ];
  if (token) query.push(["continuation-token", token]);
  if (prefix) query.push(["prefix", prefix]);
  query.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const canonicalQuery = query
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join("&");

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const headersToSign = {
    host,
    "x-amz-content-sha256": EMPTY_SHA256,
    "x-amz-date": amzDate,
  };
  const signedHeaderNames = Object.keys(headersToSign).sort();
  const canonicalHeaders = signedHeaderNames
    .map((n) => `${n}:${headersToSign[n]}\n`)
    .join("");
  const signedHeaders = signedHeaderNames.join(";");
  const canonicalRequest = [
    "GET",
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    EMPTY_SHA256,
  ].join("\n");
  const credentialScope = `${dateStamp}/auto/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signature = crypto
    .createHmac("sha256", signingKey(cfg.secretAccessKey, dateStamp))
    .update(stringToSign, "utf8")
    .digest("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await httpsGet(`https://${host}${canonicalUri}?${canonicalQuery}`, {
    Host: host,
    "x-amz-content-sha256": EMPTY_SHA256,
    "x-amz-date": amzDate,
    Authorization: authorization,
  });
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`R2 list failed (HTTP ${res.status})`);
    err.detail = res.text.slice(0, 400);
    throw err;
  }
  return parseList(res.text);
}

function readConfig() {
  const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || "").trim();
  const bucket = (process.env.R2_BUCKET || "").trim();
  const publicUrl = (
    process.env.R2_PUBLIC_URL ||
    process.env.VITE_R2_PUBLIC_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "");
  const folder = (
    process.env.R2_FOLDER ||
    process.env.VITE_R2_FOLDER ||
    "nostalgia-photobooth"
  )
    .trim()
    .replace(/^\/+|\/+$/g, "");
  const libraryKey = (process.env.LIBRARY_KEY || "").trim();
  const missing = [];
  if (!accountId) missing.push("R2_ACCOUNT_ID");
  if (!accessKeyId) missing.push("R2_ACCESS_KEY_ID");
  if (!secretAccessKey) missing.push("R2_SECRET_ACCESS_KEY");
  if (!bucket) missing.push("R2_BUCKET");
  if (!publicUrl) missing.push("R2_PUBLIC_URL");
  if (!libraryKey) missing.push("LIBRARY_KEY");
  return {
    ok: missing.length === 0,
    missing,
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    publicUrl,
    folder,
    libraryKey,
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.status(405).json({ error: "Use GET" });
    return;
  }
  const cfg = readConfig();
  if (!cfg.ok) {
    res.status(503).json({
      error: `Set these in the Vercel project environment: ${cfg.missing.join(", ")}`,
      missing: cfg.missing,
    });
    return;
  }
  const url = new URL(req.url, "https://library.local");
  const provided = (
    req.headers["x-library-key"] ||
    url.searchParams.get("key") ||
    ""
  ).trim();
  if (provided !== cfg.libraryKey) {
    res.status(401).json({ error: "Library key required" });
    return;
  }

  const prefix = cfg.folder ? `${cfg.folder}/` : "";
  let token = url.searchParams.get("token") || "";
  try {
    const collected = [];
    let truncated = false;
    for (let pageNo = 0; pageNo < 30; pageNo++) {
      const page = await listPage(cfg, prefix, token);
      for (const object of page.contents) {
        if (IMAGE.test(object.key)) collected.push(object);
      }
      if (!page.truncated || !page.next) {
        truncated = false;
        token = "";
        break;
      }
      token = page.next;
      truncated = true;
    }
    const items = collected
      .map((o) => {
        const name = o.key.split("/").pop() || o.key;
        return {
          key: o.key,
          name,
          kind: "image",
          size: o.size,
          lastModified: o.lastModified,
          url: `${cfg.publicUrl}/${o.key.split("/").map(encodeURIComponent).join("/")}`,
        };
      })
      .sort((a, b) => (a.lastModified < b.lastModified ? 1 : -1));
    res.setHeader("Cache-Control", "private, max-age=60");
    res.status(200).json({
      items,
      truncated,
      nextToken: token,
    });
  } catch (err) {
    res.status(502).json({
      error: err.message || "Could not list R2",
      detail: err.detail || "",
    });
  }
};
