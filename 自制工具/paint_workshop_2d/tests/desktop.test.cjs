const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { versionedWrite, sourcePath, listPngs, digest, pngInfo } = require('../desktop/storage.cjs');
const { UnityConnection } = require('../desktop/unity.cjs');

const transparentPixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWPgV7KsBwABmADq0/yhuAAAAABJRU5ErkJggg==', 'base64');

async function temporary(t) {
  const temp = await fs.realpath(os.tmpdir());
  const dir = await fs.realpath(await fs.mkdtemp(path.join(temp, 'ossastra-paint-desktop-')));
  assert.equal(path.dirname(dir), temp);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('rejects external changes and competing expected revisions before replacement', async t => {
  const dir = await temporary(t);
  const target = path.join(dir, 'draft.json');
  const first = await versionedWrite(target, Buffer.from('original'));
  await fs.writeFile(target, 'external edit');
  await assert.rejects(versionedWrite(target, Buffer.from('our edit'), first), error => error.code === 'conflict');
  assert.equal(await fs.readFile(target, 'utf8'), 'external edit');

  const external = digest(Buffer.from('external edit'));
  const writes = await Promise.allSettled([
    versionedWrite(target, Buffer.from('one'), external),
    versionedWrite(target, Buffer.from('two'), external),
  ]);
  assert.equal(writes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(writes.filter(item => item.status === 'rejected' && item.reason.code === 'conflict').length, 1);
  assert.deepEqual(await fs.readdir(dir), ['draft.json']);
});

test('source identities distinguish repeated names and traversal cannot leave the selected directory', async t => {
  const dir = await temporary(t);
  const folder = path.join(dir, '素材');
  await fs.mkdir(path.join(folder, '甲'), { recursive: true });
  await fs.mkdir(path.join(folder, '乙'));
  await fs.writeFile(path.join(folder, '甲', '边.png'), 'one');
  await fs.writeFile(path.join(folder, '乙', '边.png'), 'two');
  await fs.writeFile(path.join(dir, 'outside.png'), 'outside');
  const first = await listPngs(folder);
  assert.equal(first.length, 2);
  assert.notEqual(first[0].id, first[1].id);
  const second = await listPngs(folder);
  assert.deepEqual(first.map(item => item.id), second.map(item => item.id));
  await assert.rejects(sourcePath(folder, '../outside.png'));
  await assert.rejects(sourcePath(folder, '..\\outside.png'));
});

test('truncated PNG never replaces a valid preview', () => {
  assert.deepEqual(pngInfo(transparentPixel), { width: 1, height: 1 });
  assert.throws(() => pngInfo(transparentPixel.subarray(0, -6)));
});

test('Unity proxy rejects old sessions and source self-overwrite before sending a write', async t => {
  const project = await temporary(t);
  const endpoint = path.join(project, 'Library', 'OssastraWorkshop2D');
  const asset = path.join(project, 'Assets', '石沿.png');
  const sourceHash = digest(transparentPixel);
  const token = '3f19c660bb234934a68789c3e7f3ffc8';
  let session = 'first-play';
  const received = [];
  await fs.mkdir(endpoint, { recursive: true });
  await fs.mkdir(path.dirname(asset));
  await fs.writeFile(asset, transparentPixel);

  const bridge = http.createServer(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) return response.writeHead(401).end();
    const payload = { ok: true };
    if (request.url === '/v1/state') Object.assign(payload, { session, sceneId: 'scene', play: true });
    if (request.url === '/v1/targets') payload.targets = [{ target: 'tile', path: 'Assets/石沿.png', sha256: sourceHash }];
    if (request.method === 'POST') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      received.push({ url: request.url, body: JSON.parse(Buffer.concat(chunks).toString()) });
      if (request.url === '/v1/commit') payload.sha256 = sourceHash;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
  });
  await new Promise(resolve => bridge.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => bridge.close(resolve)));
  await fs.writeFile(path.join(endpoint, 'endpoint.json'), JSON.stringify({ protocol: 1, project, token, port: bridge.address().port }));
  const writes = [];
  const connection = new UnityConnection((file, revision) => writes.push({ file, revision }));
  await connection.connect(project);
  await connection.targets();
  const payload = { sceneId: 'scene', session, target: 'tile', version: 1, width: 1, height: 1,
    rootX: .5, rootY: .5, expectedSha256: sourceHash, bytes: new Uint8Array(transparentPixel) };
  await assert.rejects(connection.commit({ ...payload, sourcePaths: [asset] }), error => error.code === 'self-input');
  assert.equal(received.length, 0);
  await connection.preview(payload);
  assert.equal(received[0].url, '/v1/preview');
  assert.equal(received[0].body.sha256, sourceHash);
  assert.equal(received[0].body.sourcePaths, undefined);

  session = 'next-play';
  await connection.state();
  await connection.targets();
  await assert.rejects(connection.preview(payload), error => error.code === 'target');
  assert.equal(received.length, 1);
  await connection.commit({ ...payload, session });
  assert.equal(writes[0].revision, sourceHash);
  await connection.disconnect();
});
