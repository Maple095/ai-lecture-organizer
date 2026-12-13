import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { pipeline } from 'stream/promises';
import { PassThrough } from 'stream';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl as presign } from '@aws-sdk/s3-request-presigner';

/**
 * S3 相容物件儲存適配器（AWS S3、Cloudflare R2、MinIO 皆可）。
 *
 * 與 LocalStorageAdapter 提供相同介面，讓上層程式不需要知道檔案實際存在哪裡。
 * 好處：Render 重新部署不會遺失檔案，PostgreSQL 也不用再存整個檔案（BYTEA），
 * 下載時可以發給瀏覽器短效的簽章網址，流量不經過我們的伺服器。
 */
export class S3StorageAdapter {
  /**
   * @param {object} opts
   * @param {string} opts.bucket
   * @param {string} [opts.region]
   * @param {string} [opts.endpoint] - R2: https://<account>.r2.cloudflarestorage.com
   * @param {string} [opts.accessKeyId]
   * @param {string} [opts.secretAccessKey]
   * @param {boolean} [opts.forcePathStyle] - MinIO 需要 true
   * @param {string} [opts.prefix] - 所有物件的共同前綴，例如 "prod/"
   * @param {number} [opts.signedUrlTtlSeconds] - 簽章網址有效秒數
   * @param {object} [opts.client] - 測試時注入假的 S3 client
   * @param {Function} [opts.presigner] - 測試時注入假的簽章函式
   */
  constructor(opts = {}) {
    if (!opts.bucket) {
      throw new Error('[Storage] STORAGE_DRIVER=s3 時必須設定 S3_BUCKET');
    }
    this.kind = 's3';
    this.bucket = opts.bucket;
    this.prefix = (opts.prefix || '').replace(/^\/+/, '');
    this.signedUrlTtlSeconds = opts.signedUrlTtlSeconds || 300;
    this.presigner = opts.presigner || presign;
    this.client =
      opts.client ||
      new S3Client({
        region: opts.region || 'auto',
        endpoint: opts.endpoint || undefined,
        forcePathStyle: Boolean(opts.forcePathStyle),
        credentials:
          opts.accessKeyId && opts.secretAccessKey
            ? { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey }
            : undefined,
      });
  }

  /**
   * 把相對路徑轉成物件 key，並拒絕路徑穿越（與本機版行為一致）
   * @param {string} relativePath
   * @returns {string}
   */
  resolveSafePath(relativePath) {
    const normalized = path.posix.normalize(String(relativePath || '').replace(/\\/g, '/'));
    if (!normalized || normalized.startsWith('..') || normalized.startsWith('/') || normalized.includes('/../')) {
      throw new Error('SECURITY_ERROR: Path traversal detected');
    }
    return `${this.prefix}${normalized}`;
  }

  /**
   * 上傳檔案並計算 SHA-256
   * @param {string} relativePath
   * @param {Buffer|NodeJS.ReadableStream} content
   */
  async saveFile(relativePath, content, { contentType } = {}) {
    const key = this.resolveSafePath(relativePath);

    if (Buffer.isBuffer(content)) {
      const checksum = crypto.createHash('sha256').update(content).digest('hex');
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: content,
          ContentLength: content.length,
          ContentType: contentType,
        })
      );
      return { storagePath: relativePath, checksum, size: content.length };
    }

    // 串流內容：先寫入暫存檔以取得長度與雜湊（S3 PutObject 需要已知長度），再上傳
    const tmpPath = path.join(os.tmpdir(), `s3-upload-${crypto.randomUUID()}`);
    const hash = crypto.createHash('sha256');
    let size = 0;
    const meter = new PassThrough();
    meter.on('data', (chunk) => {
      hash.update(chunk);
      size += chunk.length;
    });
    try {
      await pipeline(content, meter, fs.createWriteStream(tmpPath));
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: fs.createReadStream(tmpPath),
          ContentLength: size,
          ContentType: contentType,
        })
      );
      return { storagePath: relativePath, checksum: hash.digest('hex'), size };
    } finally {
      await fs.promises.unlink(tmpPath).catch(() => {});
    }
  }

  async _get(relativePath) {
    if (!relativePath) return null;
    const key = this.resolveSafePath(relativePath);
    try {
      return await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async readFile(relativePath) {
    const obj = await this._get(relativePath);
    if (!obj) return null;
    return streamToBuffer(obj.Body);
  }

  async openStream(relativePath) {
    const obj = await this._get(relativePath);
    if (!obj) return null;
    return { stream: obj.Body, size: Number(obj.ContentLength) || undefined };
  }

  /**
   * 下載到暫存檔後交給 fn 使用（FFmpeg 需要實體路徑），用完自動刪除
   */
  async withLocalFile(relativePath, fn) {
    const obj = await this._get(relativePath);
    if (!obj) return null;
    const ext = path.extname(relativePath || '');
    const tmpPath = path.join(os.tmpdir(), `s3-dl-${crypto.randomUUID()}${ext}`);
    try {
      await pipeline(obj.Body, fs.createWriteStream(tmpPath));
      return { result: await fn(tmpPath) };
    } finally {
      await fs.promises.unlink(tmpPath).catch(() => {});
    }
  }

  async exists(relativePath) {
    if (!relativePath) return false;
    try {
      await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: this.resolveSafePath(relativePath) })
      );
      return true;
    } catch (err) {
      if (isNotFound(err)) return false;
      throw err;
    }
  }

  fileExists() {
    // 物件儲存無法同步查詢；呼叫端請改用 await exists()
    throw new Error('S3StorageAdapter.fileExists is async-only; use exists()');
  }

  async deleteFile(relativePath) {
    try {
      await this.client.send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: this.resolveSafePath(relativePath) })
      );
      return true;
    } catch (err) {
      console.error(`[S3Storage Error] Failed to delete ${relativePath}:`, err.message);
      return false;
    }
  }

  /**
   * 產生短效簽章下載網址（預設 5 分鐘）
   * @param {string} relativePath
   * @param {{ filename?: string, disposition?: 'inline'|'attachment', mimeType?: string, expiresIn?: number }} opts
   */
  async getSignedUrl(relativePath, opts = {}) {
    const disposition = opts.disposition === 'inline' ? 'inline' : 'attachment';
    const encoded = encodeURIComponent(opts.filename || path.basename(relativePath));
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: this.resolveSafePath(relativePath),
      ResponseContentDisposition: `${disposition}; filename*=UTF-8''${encoded}`,
      ResponseContentType: opts.mimeType || undefined,
    });
    return this.presigner(this.client, command, {
      expiresIn: opts.expiresIn || this.signedUrlTtlSeconds,
    });
  }
}

function isNotFound(err) {
  const status = err?.$metadata?.httpStatusCode;
  return status === 404 || err?.name === 'NoSuchKey' || err?.name === 'NotFound';
}

async function streamToBuffer(body) {
  if (!body) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (typeof body.transformToByteArray === 'function') {
    return Buffer.from(await body.transformToByteArray());
  }
  const chunks = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
