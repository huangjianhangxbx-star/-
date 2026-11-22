const fs = require('node:fs/promises');
const path = require('node:path');
const { ImageLimit, contained, digest, error, pathKey, pngInfo, readBounded } = require('./storage.cjs');

const applicationJson = 'application/json';
const forbidden = '工坊只连接已选 Unity 工程的本机桥接。';

class UnityConnection {
  #project = null;
  #endpoint = null;
  #targets = new Map();
  #state = null;
  #written;

  constructor(written) { this.#written = written; }

  async connect(projectPath) {
    await this.disconnect().catch(() => {});
    const candidate = await fs.realpath(projectPath);
    const bytes = await readBounded(path.join(candidate, 'Library', 'OssastraWorkshop2D', 'endpoint.json'), 16 * 1024)
      .catch(cause => { if (cause.code === 'ENOENT') throw error('bridge', 'Unity 中尚未启动画坊桥接。'); throw cause; });
    const endpoint = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    if (endpoint.protocol !== 1 || !Number.isInteger(endpoint.port) || endpoint.port < 1024 || endpoint.port > 65535 ||
        typeof endpoint.token !== 'string' || !/^[A-Za-z0-9_\-+/=]{20,160}$/.test(endpoint.token) ||
        typeof endpoint.project !== 'string' || !path.isAbsolute(endpoint.project) ||
        pathKey(await fs.realpath(endpoint.project)) !== pathKey(candidate)) throw error('bridge', forbidden);
    this.#endpoint = endpoint;
    this.#project = candidate;
    try { return await this.state(); }
    catch (cause) { this.#reset(); throw cause; }
  }

  async state() {
    const value = await this.#json('state');
    if (value.session !== this.#state?.session || value.sceneId !== this.#state?.sceneId) this.#targets.clear();
    this.#state = { ...value, projectPath: this.#project };
    return this.#state;
  }

  async targets() {
    const result = await this.#json('targets');
    const targets = result.targets ?? [];
    this.#targets = new Map(targets.map(item => [item.target, item]));
    return result;
  }

  async frame(after = 0) {
    const fields = typeof after === 'number' ? { after } : after ?? {};
    const number = (value, low, high, fallback) => Number.isFinite(value) ? Math.min(high, Math.max(low, Math.trunc(value))) : fallback;
    const query = new URLSearchParams({ after: String(number(fields.after, 0, Number.MAX_SAFE_INTEGER, 0)),
      width: String(number(fields.width, 320, 1920, 960)), fps: String(number(fields.fps, 1, 12, 4)) });
    const response = await this.#request(`frame?${query}`);
    if (response.status === 204) return null;
    if (!response.ok) await this.#failure(response);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > ImageLimit) throw error('frame', 'Unity 返回的预览帧过大。');
    const { width, height } = pngInfo(bytes);
    const id = Number(response.headers.get('x-workshop-frame'));
    return { bytes, id, frame: id, width, height, capturedAt: Number(response.headers.get('x-workshop-captured-at')),
      source: response.headers.get('x-workshop-source') ?? '' };
  }

  preview(payload) { return this.#apply('preview', payload); }
  cancel(payload) { return this.#apply('cancel', payload); }
  commit(payload) { return this.#apply('commit', payload); }

  async #apply(route, supplied) {
    const { sceneId, session, target, version, width, height, rootX, rootY, expectedSha256, sourcePaths = [] } = supplied ?? {};
    if (!this.#state || sceneId !== this.#state.sceneId || session !== this.#state.session ||
        typeof target !== 'string' || !this.#targets.has(target) || !Number.isSafeInteger(version) || version < 0)
      throw error('target', '请刷新连接并重新选择实际场景中的素材目标。');
    const candidate = this.#targets.get(target);
    const payload = { sceneId, session, target, version, width, height, rootX, rootY, expectedSha256 };
    if (route !== 'cancel' && (supplied.bytes != null || supplied.png != null)) {
      if (typeof supplied.png === 'string' && supplied.png.length > ImageLimit * 1.34) throw error('size', '候选 PNG 过大。');
      const bytes = supplied.bytes instanceof Uint8Array ? Buffer.from(supplied.bytes) :
        typeof supplied.png === 'string' ? Buffer.from(supplied.png, 'base64') : null;
      if (bytes == null || bytes.length > ImageLimit) throw error('png', '候选 PNG 格式无法识别。');
      const size = pngInfo(bytes);
      if (size.width !== Number(width) || size.height !== Number(height)) throw error('png', '候选 PNG 尺寸与画板不一致。');
      payload.png = bytes.toString('base64');
      payload.sha256 = digest(bytes);
    }
    const expected = typeof expectedSha256 === 'string' && /^[a-f0-9]{64}$/.test(expectedSha256);
    let outputPath = null;
    if (route === 'commit') {
      if (!expected) throw error('conflict', '请刷新目标文件版本，再明确应用。');
      const assetPath = candidate.path;
      if (typeof assetPath !== 'string' || !assetPath.replace(/\\/g, '/').startsWith('Assets/') ||
          !assetPath.toLowerCase().endsWith('.png')) throw error('target', forbidden);
      outputPath = await fs.realpath(path.resolve(this.#project, assetPath));
      if (!contained(path.join(this.#project, 'Assets'), outputPath)) throw error('target', forbidden);
      for (const file of sourcePaths) {
        if (typeof file !== 'string' || !path.isAbsolute(file)) throw error('source', '存在无法确认的素材路径。');
        const canonical = await fs.realpath(file).catch(() => path.resolve(file));
        if (pathKey(canonical) === pathKey(outputPath)) throw error('self-input', '先锁定这张素材的编辑基底，再应用到原 PNG。');
      }
    }
    const returned = await this.#json(route, payload);
    if (outputPath && returned.sha256) {
      this.#targets.set(target, { ...candidate, sha256: returned.sha256 });
      this.#written(outputPath, returned.sha256);
    }
    return returned;
  }

  async disconnect() {
    try { if (this.#endpoint && this.#state?.session) await this.#json('disconnect', { session: this.#state.session }); }
    finally { this.#reset(); }
  }

  #reset() { this.#endpoint = null; this.#project = null; this.#state = null; this.#targets.clear(); }

  async #request(route, payload) {
    if (!this.#endpoint) throw error('bridge', '尚未连接到 Unity。');
    try {
      return await fetch(`http://127.0.0.1:${this.#endpoint.port}/v1/${route}`, {
        method: payload == null ? 'GET' : 'POST', redirect: 'error',
        headers: { Authorization: `Bearer ${this.#endpoint.token}`, 'Content-Type': applicationJson },
        body: payload == null ? undefined : JSON.stringify(payload),
        signal: AbortSignal.timeout(payload == null ? 6000 : 15000),
      });
    } catch { throw error('bridge', 'Unity 桥接未响应。请检查 Play 或重新连接。'); }
  }

  async #failure(response, result = null) {
    if (!result) result = await response.json().catch(() => null);
    const info = result?.error;
    const detail = result?.message ?? (typeof info === 'string' ? info : info?.message);
    throw error(typeof info === 'string' ? info : info?.code ?? 'bridge', detail ?? `Unity 返回状态 ${response.status}。`);
  }

  async #json(route, payload) {
    const response = await this.#request(route, payload);
    const result = await response.json().catch(() => null);
    if (!response.ok || !result || result.ok === false) await this.#failure(response, result);
    return result;
  }
}

module.exports = { UnityConnection };
