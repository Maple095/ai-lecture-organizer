import crypto from 'crypto';
import fs from 'fs';

function getS3Config() {
  const bucket = process.env.S3_BUCKET || '';
  const endpoint = (process.env.S3_ENDPOINT || '').replace(/\/+$/, '');
  const region = process.env.S3_REGION || 'auto';
  const accessKeyId = process.env.S3_ACCESS_KEY_ID || '';
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY || '';
  return { bucket, endpoint, region, accessKeyId, secretAccessKey };
}

export function isS3Configured() {
  const { bucket, endpoint, accessKeyId, secretAccessKey } = getS3Config();
  return Boolean(bucket && endpoint && accessKeyId && secretAccessKey);
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function getSigningKey(secretKey, dateStamp, region, service) {
  const kDate = hmacSha256(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

function buildS3Url(endpoint, bucket, key) {
  const encodedKey = String(key)
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${endpoint}/${encodeURIComponent(bucket)}/${encodedKey}`;
}

function signS3Request({ method, url, region, accessKeyId, secretAccessKey, payloadHash, extraHeaders = {} }) {
  const parsed = new URL(url);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);

  const headers = {
    host: parsed.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...extraHeaders,
  };

  const sortedHeaderKeys = Object.keys(headers)
    .map((k) => k.toLowerCase())
    .sort();
  const canonicalHeaders = sortedHeaderKeys
    .map((k) => `${k}:${String(headers[k]).trim()}\n`)
    .join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [
    method,
    parsed.pathname,
    parsed.search ? parsed.search.slice(1) : '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = getSigningKey(secretAccessKey, dateStamp, region, 's3');
  const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');

  return {
    ...headers,
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export async function putS3Object({ key, filePath, buffer, contentType = 'application/octet-stream' }) {
  const { bucket, endpoint, region, accessKeyId, secretAccessKey } = getS3Config();
  if (!isS3Configured()) {
    throw new Error('S3 is not configured');
  }
  const bodyBuffer = buffer || await fs.promises.readFile(filePath);
  const payloadHash = sha256Hex(bodyBuffer);
  const url = buildS3Url(endpoint, bucket, key);
  const headers = signS3Request({
    method: 'PUT',
    url,
    region,
    accessKeyId,
    secretAccessKey,
    payloadHash,
    extraHeaders: {
      'content-type': contentType,
    },
  });

  const res = await fetch(url, {
    method: 'PUT',
    headers,
    body: bodyBuffer,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`S3 PUT failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  return { key };
}

export async function getS3ObjectBuffer({ key }) {
  const { bucket, endpoint, region, accessKeyId, secretAccessKey } = getS3Config();
  if (!isS3Configured()) {
    throw new Error('S3 is not configured');
  }
  const payloadHash = sha256Hex('');
  const url = buildS3Url(endpoint, bucket, key);
  const headers = signS3Request({
    method: 'GET',
    url,
    region,
    accessKeyId,
    secretAccessKey,
    payloadHash,
  });

  const res = await fetch(url, { method: 'GET', headers });
  if (!res.ok) {
    throw new Error(`S3 GET failed (${res.status})`);
  }
  const arrayBuf = await res.arrayBuffer();
  return Buffer.from(arrayBuf);
}

export async function deleteS3Object({ key }) {
  const { bucket, endpoint, region, accessKeyId, secretAccessKey } = getS3Config();
  if (!isS3Configured() || !key) return false;
  const payloadHash = sha256Hex('');
  const url = buildS3Url(endpoint, bucket, key);
  const headers = signS3Request({
    method: 'DELETE',
    url,
    region,
    accessKeyId,
    secretAccessKey,
    payloadHash,
  });
  const res = await fetch(url, { method: 'DELETE', headers });
  return res.ok;
}
