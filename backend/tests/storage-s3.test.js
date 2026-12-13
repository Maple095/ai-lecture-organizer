import { jest } from '@jest/globals';
import crypto from 'crypto';
import fs from 'fs';
import { Readable } from 'stream';
import request from 'supertest';
import { S3StorageAdapter, createStorageAdapter, LocalStorageAdapter, storageAdapter } from '../src/storage/index.js';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/index.js';

/** 記憶體中的假 S3：只實作我們用到的四個指令 */
function createFakeS3() {
  const objects = new Map();
  const notFound = () => Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
  return {
    objects,
    async send(cmd) {
      const name = cmd.constructor.name;
      const { Key, Body } = cmd.input;
      if (name === 'PutObjectCommand') {
        let buf = Body;
        if (!Buffer.isBuffer(Body)) {
          const chunks = [];
          for await (const c of Body) chunks.push(c);
          buf = Buffer.concat(chunks);
        }
        objects.set(Key, buf);
        return {};
      }
      if (name === 'GetObjectCommand') {
        if (!objects.has(Key)) throw notFound();
        const buf = objects.get(Key);
        return { Body: Readable.from([buf]), ContentLength: buf.length };
      }
      if (name === 'HeadObjectCommand') {
        if (!objects.has(Key)) throw Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
        return {};
      }
      if (name === 'DeleteObjectCommand') {
        objects.delete(Key);
        return {};
      }
      throw new Error(`unexpected command ${name}`);
    },
  };
}

describe('S3 物件儲存適配器', () => {
  let fake;
  let adapter;
  const presigner = jest.fn(async (_client, cmd, opts) =>
    `https://bucket.example.com/${cmd.input.Key}?X-Amz-Expires=${opts.expiresIn}&cd=${encodeURIComponent(cmd.input.ResponseContentDisposition)}`
  );

  beforeEach(() => {
    fake = createFakeS3();
    adapter = new S3StorageAdapter({ bucket: 'b', prefix: 'prod/', client: fake, presigner, signedUrlTtlSeconds: 120 });
  });

  test('沒設定 bucket 時拒絕建立', () => {
    expect(() => new S3StorageAdapter({})).toThrow('S3_BUCKET');
  });

  test('依 STORAGE_DRIVER 選擇適配器', () => {
    expect(createStorageAdapter({ driver: 'local', localDir: '/tmp/x' })).toBeInstanceOf(LocalStorageAdapter);
    expect(createStorageAdapter({ driver: 's3', s3: { bucket: 'b', region: 'auto' } })).toBeInstanceOf(S3StorageAdapter);
  });

  test('拒絕路徑穿越', () => {
    expect(() => adapter.resolveSafePath('../etc/passwd')).toThrow('SECURITY_ERROR');
    expect(() => adapter.resolveSafePath('users/../../x')).toThrow('SECURITY_ERROR');
    expect(adapter.resolveSafePath('users/u/d/f.pdf')).toBe('prod/users/u/d/f.pdf');
  });

  test('上傳 Buffer：計算 SHA-256 並可讀回', async () => {
    const content = Buffer.from('雲端講義內容');
    const res = await adapter.saveFile('users/u/d/a.txt', content);
    expect(res.checksum).toBe(crypto.createHash('sha256').update(content).digest('hex'));
    expect(res.size).toBe(content.length);
    expect(fake.objects.has('prod/users/u/d/a.txt')).toBe(true);
    expect((await adapter.readFile('users/u/d/a.txt')).toString()).toBe('雲端講義內容');
  });

  test('上傳串流：計算正確長度與雜湊', async () => {
    const content = Buffer.from('stream content '.repeat(1000));
    const res = await adapter.saveFile('users/u/d/b.bin', Readable.from([content.subarray(0, 100), content.subarray(100)]));
    expect(res.size).toBe(content.length);
    expect(res.checksum).toBe(crypto.createHash('sha256').update(content).digest('hex'));
    expect(fake.objects.get('prod/users/u/d/b.bin').equals(content)).toBe(true);
  });

  test('不存在的檔案回傳 null / false', async () => {
    expect(await adapter.readFile('nope.pdf')).toBeNull();
    expect(await adapter.openStream('nope.pdf')).toBeNull();
    expect(await adapter.exists('nope.pdf')).toBe(false);
    expect(await adapter.withLocalFile('nope.pdf', async () => 'x')).toBeNull();
  });

  test('withLocalFile 下載到暫存檔，用完即刪除', async () => {
    await adapter.saveFile('users/u/d/v.mp4', Buffer.from('fake-video'));
    let seenPath;
    const out = await adapter.withLocalFile('users/u/d/v.mp4', async (p) => {
      seenPath = p;
      return fs.readFileSync(p, 'utf8');
    });
    expect(out.result).toBe('fake-video');
    expect(seenPath.endsWith('.mp4')).toBe(true);
    expect(fs.existsSync(seenPath)).toBe(false);
  });

  test('刪除與簽章網址', async () => {
    await adapter.saveFile('users/u/d/c.pdf', Buffer.from('x'));
    const url = await adapter.getSignedUrl('users/u/d/c.pdf', { filename: '講義.pdf', disposition: 'attachment' });
    expect(url).toContain('prod/users/u/d/c.pdf');
    expect(url).toContain('X-Amz-Expires=120');
    expect(decodeURIComponent(url)).toContain(`attachment; filename*=UTF-8''${encodeURIComponent('講義.pdf')}`);
    expect(await adapter.deleteFile('users/u/d/c.pdf')).toBe(true);
    expect(await adapter.exists('users/u/d/c.pdf')).toBe(false);
  });
});

describe('物件儲存模式下的下載路由', () => {
  const user = { id: '11111111-1111-1111-1111-111111111111', email: 'a@b.com', displayName: 'U' };
  const doc = {
    id: 'd1', user_id: user.id, original_filename: '期末.mp4', storage_path: 'users/u/d1/x.mp4',
    file_size: 10, mime_type: 'video/mp4', checksum_sha256: 'h', file_extension: '.mp4',
  };

  afterEach(() => jest.restoreAllMocks());

  function mockS3Mode() {
    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('SELECT id, user_id')) return { rowCount: 1, rows: [doc] };
      return { rowCount: 0, rows: [] };
    });
    const original = storageAdapter.kind;
    storageAdapter.kind = 's3';
    storageAdapter.signedUrlTtlSeconds = 300;
    jest.spyOn(storageAdapter, 'exists').mockResolvedValue(true);
    jest.spyOn(storageAdapter, 'getSignedUrl').mockResolvedValue('https://r2.example.com/signed?sig=1');
    return () => { storageAdapter.kind = original; delete storageAdapter.signedUrlTtlSeconds; };
  }

  test('下載導向簽章網址（302）', async () => {
    const restore = mockS3Mode();
    try {
      const app = createApp({ testUser: user });
      const res = await request(app).get('/api/documents/d1/download');
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe('https://r2.example.com/signed?sig=1');
      expect(res.headers['cache-control']).toBe('no-store');
    } finally {
      restore();
    }
  });

  test('影片預覽導向簽章網址，並取得 signed-url JSON', async () => {
    const restore = mockS3Mode();
    try {
      const app = createApp({ testUser: user });
      const preview = await request(app).get('/api/documents/d1/preview');
      expect(preview.status).toBe(302);
      expect(storageAdapter.getSignedUrl).toHaveBeenCalledWith(doc.storage_path, expect.objectContaining({ disposition: 'inline' }));

      const json = await request(app).get('/api/documents/d1/signed-url');
      expect(json.status).toBe(200);
      expect(json.body.data).toEqual({ url: 'https://r2.example.com/signed?sig=1', expiresIn: 300 });
    } finally {
      restore();
    }
  });

  test('本機儲存模式不提供 signed-url', async () => {
    jest.spyOn(pool, 'query').mockImplementation(async (sql) => {
      if (typeof sql === 'string' && sql.includes('SELECT id, user_id')) return { rowCount: 1, rows: [doc] };
      return { rowCount: 0, rows: [] };
    });
    const app = createApp({ testUser: user });
    const res = await request(app).get('/api/documents/d1/signed-url');
    expect(res.status).toBe(400);
  });
});
