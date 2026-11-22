const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { crc32 } = require('node:zlib');

const ImageLimit = 128 * 1024 * 1024;
const DocumentLimit = 128 * 1024 * 1024;
const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const pendingWrites = new Map();

function error(code, message) { return Object.assign(new Error(message), { code }); }
function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function pathKey(file) { return process.platform === 'win32' ? path.normalize(file).toLowerCase() : path.normalize(file); }

function contained(root, file) {
  const relative = path.relative(pathKey(root), pathKey(file));
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function sourcePath(root, relative) {
  if (typeof relative !== 'string' || relative.split(/[\\/]/).includes('..') || path.isAbsolute(relative) ||
      !relative.toLowerCase().endsWith('.png')) throw error('source', '请选择素材目录内的 PNG。');
  const resolved = await fs.realpath(path.resolve(root, relative));
  if (!contained(root, resolved) || path.extname(resolved).toLowerCase() !== '.png')
    throw error('source', '素材链接指向关联目录之外。');
  return resolved;
}

async function listPngs(root) {
  const records = [];
  const folders = [root];
  while (folders.length) {
    const folder = folders.pop();
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) folders.push(file);
      else if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.png') {
        const relative = path.relative(root, file).split(path.sep).join('/');
        records.push({ id: digest(`${pathKey(root)}\0${pathKey(relative)}`), relative, name: entry.name, path: file });
      }
    }
  }
  return records.sort((a, b) => a.relative.localeCompare(b.relative, 'zh-CN'));
}

async function readBounded(file, limit) {
  const handle = await fs.open(file, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size > limit) throw error('size', '文件过大或无法作为普通文件读取。');
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (before.size !== bytes.length || before.mtimeMs !== after.mtimeMs || before.size !== after.size)
      throw error('pending', '文件仍在保存。完成后会刷新素材。');
    return bytes;
  } finally { await handle.close(); }
}

async function fileRevision(file, limit = ImageLimit) {
  try { return digest(await readBounded(file, limit)); }
  catch (cause) { if (cause.code === 'ENOENT') return null; throw cause; }
}

async function versionedWrite(file, bytes, expectedRevision = null, limit = ImageLimit) {
  const key = pathKey(file);
  const previous = pendingWrites.get(key) ?? Promise.resolve();
  const task = previous.catch(() => {}).then(async () => {
    const requireCurrent = async () => {
      if (await fileRevision(file, limit) !== expectedRevision)
        throw error('conflict', '文件已被修改。重新打开或另存后再写入。');
    };
    if (!Buffer.isBuffer(bytes) || bytes.length > limit) throw error('size', '输出内容大小超出支持范围。');
    await requireCurrent();
    const temp = path.join(path.dirname(file), `.paint-${randomUUID()}.tmp`);
    try {
      const output = await fs.open(temp, 'wx');
      try { await output.writeFile(bytes); await output.sync(); }
      finally { await output.close(); }
      await requireCurrent();
      if (expectedRevision === null) await fs.link(temp, file).catch(cause => {
        if (cause.code === 'EEXIST') throw error('conflict', '目标已出现。请选择其他文件名。');
        throw cause;
      });
      else await fs.rename(temp, file);
      return digest(bytes);
    } finally { await fs.rm(temp, { force: true }); }
  });
  pendingWrites.set(key, task);
  try { return await task; }
  finally { if (pendingWrites.get(key) === task) pendingWrites.delete(key); }
}

function pngInfo(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 45 || !bytes.subarray(0, 8).equals(pngMagic))
    throw error('png', 'PNG 内容不完整。');
  let pixels = false;
  let width, height;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const end = offset + 8 + size;
    if (end + 4 > bytes.length || bytes.readUInt32BE(end) !== crc32(bytes.subarray(offset + 4, end)))
      throw error('png', 'PNG 数据块尚未保存完整或无法识别。');
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (offset === 8) {
      if (type !== 'IHDR' || size !== 13) throw error('png', 'PNG 缺少画布信息。');
      width = bytes.readUInt32BE(offset + 8);
      height = bytes.readUInt32BE(offset + 12);
      if (!width || !height || width * height > 67108864) throw error('size', 'PNG 画布超出支持范围。');
    }
    if (type === 'IDAT') pixels = true;
    if (type === 'IEND' && size === 0 && end + 4 === bytes.length && pixels) return { width, height };
    offset = end + 4;
  }
  throw error('png', 'PNG 尚未保存完整。');
}

async function readPng(file) {
  const bytes = await readBounded(file, ImageLimit);
  return { ...pngInfo(bytes), revision: digest(bytes), bytes };
}

function checkDocument(document) {
  if (!document || document.version !== 1 || typeof document.id !== 'string' ||
      typeof document.name !== 'string' || !Array.isArray(document.layers) ||
      !Number.isInteger(document.width) || !Number.isInteger(document.height) || document.width <= 0 || document.height <= 0)
    throw error('format', '请选择当前版本的绘图工坊工程。');
}

async function readDocument(file) {
  const bytes = await readBounded(file, DocumentLimit);
  const document = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  checkDocument(document);
  return { path: file, document, revision: digest(bytes) };
}

async function writeDocument(file, document, expected) {
  checkDocument(document);
  const bytes = Buffer.from(JSON.stringify(document));
  const revision = await versionedWrite(file, bytes, expected, DocumentLimit);
  return { path: file, document, revision };
}

module.exports = { ImageLimit, DocumentLimit, contained, digest, error, pathKey, sourcePath, listPngs,
  readBounded, fileRevision, versionedWrite, pngInfo, readPng, readDocument, writeDocument };
