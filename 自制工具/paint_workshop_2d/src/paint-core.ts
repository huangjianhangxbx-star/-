export type Point = { x: number; y: number };
export type Rect = Point & { width: number; height: number };
export type PaintSource = {
  id: string; name: string; path: string; width: number; height: number; root: Point;
  fingerprint?: string; basePath?: string; category?: string;
};
export type PaintStroke = { points: Point[]; size: number; opacity: number; color: string; erase?: boolean };
export type PaintLayer = {
  id: string; name: string; kind: 'image' | 'paint' | 'group'; visible: boolean; locked: boolean;
  opacity: number; groupId?: string; mask?: Rect; strokes?: PaintStroke[];
};
export type GridPoint = Point & { u: number; v: number; fixed?: boolean };
export type PaintGrid = { columns: number; rows: number; spacing: number; points: GridPoint[] };
export type PaintInstance = {
  id: string; sourceId: string; layerId: string; x: number; y: number; scaleX: number; scaleY: number;
  rotation: number; root?: Point; grid?: PaintGrid; visible?: boolean; locked?: boolean; mask?: Rect;
};
export type TrialItem = { id: string; sourceId: string; x: number; y: number; scale: number };
export type PaintDocument = {
  version: 1; id: string; name: string; width: number; height: number; root: Point;
  sources: PaintSource[]; layers: PaintLayer[]; instances: PaintInstance[]; libraryRoots: string[]; trial: TrialItem[];
  output: { path?: string; fingerprint?: string; crop: boolean };
  unity?: { projectPath: string; guid: string; assetPath: string; width: number; height: number; revision?: number };
};
export type ImageLookup = (id: string) => CanvasImageSource | undefined;

export function createId(): string { return globalThis.crypto.randomUUID(); }

export function newDocument(name = '未命名资产', width = 640, height = 480): PaintDocument {
  if (!validSize(width, height)) throw new RangeError('画布尺寸须为 1–8192 像素且总像素数不超过 32,000,000。');
  return {
    version: 1, id: createId(), name, width, height, root: { x: width / 2, y: height / 2 }, sources: [],
    layers: [{ id: createId(), name: '素材图层', kind: 'image', visible: true, locked: false, opacity: 1 }],
    instances: [], libraryRoots: [], trial: [], output: { crop: false },
  };
}

function validSize(width: number, height: number): boolean {
  return Number.isInteger(width) && Number.isInteger(height) && width >= 1 && height >= 1 &&
    width <= 8192 && height <= 8192 && width * height <= 32_000_000;
}

function validPoint(value: unknown): value is Point {
  return typeof value === 'object' && value !== null && 'x' in value && 'y' in value &&
    Number.isFinite(value.x) && Number.isFinite(value.y);
}

export function validateDocument(value: unknown): PaintDocument {
  const doc = value as PaintDocument | null;
  if (!doc || doc.version !== 1 || typeof doc.id !== 'string' || typeof doc.name !== 'string' ||
      !validSize(doc.width, doc.height) || !validPoint(doc.root) || !Array.isArray(doc.sources) ||
      !Array.isArray(doc.layers) || !Array.isArray(doc.instances) || !Array.isArray(doc.trial) ||
      !Array.isArray(doc.libraryRoots) || doc.libraryRoots.some(path => typeof path !== 'string') ||
      typeof doc.output?.crop !== 'boolean') throw new Error('工作区格式有误或版本不受支持。');

  const sources = new Set<string>();
  for (const source of doc.sources) {
    if (!source || typeof source.id !== 'string' || sources.has(source.id) || typeof source.name !== 'string' ||
        typeof source.path !== 'string' || !validSize(source.width, source.height) || !validPoint(source.root))
      throw new Error('工作区包含无效的源素材记录。');
    sources.add(source.id);
  }
  const layerMap = new Map<string, PaintLayer>();
  for (const layer of doc.layers) {
    if (!layer || typeof layer.id !== 'string' || layerMap.has(layer.id) || !['image', 'paint', 'group'].includes(layer.kind) ||
        typeof layer.name !== 'string' || typeof layer.visible !== 'boolean' || typeof layer.locked !== 'boolean' ||
        !Number.isFinite(layer.opacity) || layer.opacity < 0 || layer.opacity > 1)
      throw new Error('工作区图层无法读取。');
    layerMap.set(layer.id, layer);
  }
  for (const layer of doc.layers) {
    const seen = new Set([layer.id]);
    let parent = layer.groupId;
    while (parent) {
      const group = layerMap.get(parent);
      if (group?.kind !== 'group' || seen.has(parent)) throw new Error('工作区包含无效的图层分组。');
      seen.add(parent);
      parent = group.groupId;
    }
    for (const stroke of layer.strokes ?? []) {
      if (!stroke || !Array.isArray(stroke.points) || stroke.points.some(point => !validPoint(point)) ||
          !Number.isFinite(stroke.size) || stroke.size <= 0 || !Number.isFinite(stroke.opacity) || typeof stroke.color !== 'string')
        throw new Error('工作区补画记录无效。');
    }
  }
  const instances = new Set<string>();
  for (const item of doc.instances) {
    if (!item || typeof item.id !== 'string' || instances.has(item.id) || !sources.has(item.sourceId) ||
        layerMap.get(item.layerId)?.kind !== 'image' || !validPoint(item) ||
        ![item.scaleX, item.scaleY, item.rotation].every(Number.isFinite) || item.scaleX === 0 || item.scaleY === 0)
      throw new Error('工作区包含无效的素材实例。');
    instances.add(item.id);
    const grid = item.grid;
    if (grid && (!Number.isInteger(grid.columns) || !Number.isInteger(grid.rows) ||
        grid.columns < 2 || grid.rows < 2 || grid.columns * grid.rows > 4096 || !Array.isArray(grid.points) ||
        grid.points.length !== grid.columns * grid.rows ||
        grid.points.some(p => !validPoint(p) || !Number.isFinite(p.u) || !Number.isFinite(p.v))))
      throw new Error('工作区包含无效的变形网格。');
  }
  return doc;
}

export class History<T> {
  current: T;
  private past: T[] = [];
  private future: T[] = [];
  private before?: T;

  constructor(value: T) { this.current = value; }
  get canUndo(): boolean { return this.past.length > 0; }
  get canRedo(): boolean { return this.future.length > 0; }

  begin(): void { if (this.before === undefined) this.before = structuredClone(this.current); }
  commit(): boolean {
    const prior = this.before;
    this.before = undefined;
    if (prior === undefined || JSON.stringify(prior) === JSON.stringify(this.current)) return false;
    this.past.push(prior);
    if (this.past.length > 50) this.past.shift();
    this.future.length = 0;
    return true;
  }

  cancel(): T {
    if (this.before !== undefined) this.current = this.before;
    this.before = undefined;
    return this.current;
  }

  undo(): T {
    this.cancel();
    const prior = this.past.pop();
    if (prior !== undefined) { this.future.push(this.current); this.current = prior; }
    return this.current;
  }

  redo(): T {
    this.cancel();
    const next = this.future.pop();
    if (next !== undefined) { this.past.push(this.current); this.current = next; }
    return this.current;
  }
}

export function instancePoint(instance: PaintInstance, source: PaintSource, point: Point, inverse = false): Point {
  const root = instance.root ?? source.root;
  const angle = instance.rotation * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  if (inverse) {
    const x = point.x - instance.x;
    const y = point.y - instance.y;
    return { x: root.x + (x * cos + y * sin) / instance.scaleX, y: root.y + (-x * sin + y * cos) / instance.scaleY };
  }
  const x = (point.x - root.x) * instance.scaleX;
  const y = (point.y - root.y) * instance.scaleY;
  return { x: instance.x + x * cos - y * sin, y: instance.y + x * sin + y * cos };
}

export function makeGrid(width: number, height: number, spacing: number, root?: Point): PaintGrid {
  if (!validSize(width, height) || !Number.isFinite(spacing) || spacing < 2) throw new Error('网格尺寸或间距无效。');
  const axis = (size: number, anchor?: number) => {
    const count = Math.ceil(size / spacing);
    if (count > 63) throw new Error('请增大点间距，单轴最多 64 个控制点。');
    const coordinates = Array.from({ length: count + 1 }, (_, i) => Math.min(i * spacing, size));
    if (anchor !== undefined && anchor > 0 && anchor < size && !coordinates.includes(anchor)) {
      coordinates.push(anchor);
      coordinates.sort((a, b) => a - b);
    }
    return coordinates;
  };
  const xs = axis(width, root?.x), ys = axis(height, root?.y);
  if (xs.length * ys.length > 4096) throw new Error('请增大网格点间距。');
  const points = ys.flatMap(y => xs.map(x => {
    const point: GridPoint = { x, y, u: x, v: y };
    if (root?.x === x && root?.y === y) point.fixed = true;
    return point;
  }));
  return { columns: xs.length, rows: ys.length, spacing, points };
}

function orderedLayers(document: PaintDocument): PaintLayer[] {
  return document.layers;
}

function contains(rect: Rect, point: Point): boolean {
  return point.x >= rect.x && point.y >= rect.y && point.x <= rect.x + rect.width && point.y <= rect.y + rect.height;
}

export function pickInstance(doc: PaintDocument, point: Point): PaintInstance | undefined {
  const layers = orderedLayers(doc);
  for (const layer of layers.slice().reverse()) {
    const ancestry = new Set<string>();
    let owner: PaintLayer | undefined = layer;
    while (owner && !ancestry.has(owner.id) && owner.visible && !owner.locked && owner.opacity > 0 &&
           (!owner.mask || contains(owner.mask, point))) {
      ancestry.add(owner.id);
      owner = layers.find(item => item.id === owner?.groupId);
    }
    if (owner || layer.kind !== 'image') continue;
    for (let index = doc.instances.length - 1; index >= 0; index--) {
      const instance = doc.instances[index];
      if (instance.layerId !== layer.id || instance.visible === false || instance.locked) continue;
      const source = doc.sources.find(item => item.id === instance.sourceId);
      if (!source) continue;
      const local = instancePoint(instance, source, point, true);
      if (instance.mask && !contains(instance.mask, local)) continue;
      if (instance.grid ? gridTriangles(instance.grid).some(triangle => !!triangleLocation(triangle, local.x, local.y)) :
          contains({ x: 0, y: 0, width: source.width, height: source.height }, local)) return instance;
    }
  }
  return undefined;
}

function canvasOf(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

type Triangle = [GridPoint, GridPoint, GridPoint];
function gridTriangles(grid: PaintGrid): Triangle[] {
  const triangles: Triangle[] = [];
  for (let y = 0; y < grid.rows - 1; y++) for (let x = 0; x < grid.columns - 1; x++) {
    const i = y * grid.columns + x;
    const a = grid.points[i], b = grid.points[i + 1];
    const c = grid.points[i + grid.columns], d = grid.points[i + grid.columns + 1];
    triangles.push([a, b, c], [c, b, d]);
  }
  return triangles;
}

function triangleLocation([a, b, c]: Triangle, x: number, y: number): [number, number, number] | undefined {
  const den = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
  if (Math.abs(den) < 1e-7) return undefined;
  const u = ((b.y - c.y) * (x - c.x) + (c.x - b.x) * (y - c.y)) / den;
  const v = ((c.y - a.y) * (x - c.x) + (a.x - c.x) * (y - c.y)) / den;
  const w = 1 - u - v;
  return Math.min(u, v, w) >= -1e-7 ? [u, v, w] : undefined;
}

type WarpedImage = { canvas: HTMLCanvasElement; minX: number; minY: number };
const warpCache = new WeakMap<object, Map<string, WarpedImage>>();

function warpImage(image: CanvasImageSource, source: PaintSource, grid: PaintGrid, mask?: Rect): WarpedImage | undefined {
  if (!grid.points.some(p => p.x !== p.u || p.y !== p.v)) return undefined;
  const key = JSON.stringify({ points: grid.points, mask });
  let cache = warpCache.get(image);
  if (!cache) { cache = new Map(); warpCache.set(image, cache); }
  const existing = cache.get(key);
  if (existing) return existing;
  const minX = Math.floor(Math.min(...grid.points.map(p => p.x))), minY = Math.floor(Math.min(...grid.points.map(p => p.y)));
  const width = Math.ceil(Math.max(...grid.points.map(p => p.x))) - minX;
  const height = Math.ceil(Math.max(...grid.points.map(p => p.y))) - minY;
  if (!validSize(width, height)) return undefined;
  const original = canvasOf(source.width, source.height);
  const input = original.getContext('2d', { willReadFrequently: true })!;
  input.drawImage(image, 0, 0, original.width, original.height);
  const rgba = input.getImageData(0, 0, original.width, original.height).data;
  const result = canvasOf(width, height);
  const context = result.getContext('2d')!;
  const pixels = context.createImageData(width, height);
  const dest = pixels.data;
  for (const triangle of gridTriangles(grid)) {
    const [a, b, c] = triangle;
    const endX = Math.ceil(Math.max(a.x, b.x, c.x));
    const endY = Math.ceil(Math.max(a.y, b.y, c.y));
    for (let y = Math.floor(Math.min(a.y, b.y, c.y)); y < endY; y++) {
      for (let x = Math.floor(Math.min(a.x, b.x, c.x)); x < endX; x++) {
        const weights = triangleLocation(triangle, x + .5, y + .5);
        if (!weights) continue;
        const [wa, wb, wc] = weights;
        const u = a.u * wa + b.u * wb + c.u * wc;
        const v = a.v * wa + b.v * wb + c.v * wc;
        if (mask && !contains(mask, { x: u, y: v })) continue;
        const ix = Math.min(original.width - 1, Math.max(0, Math.floor(u)));
        const iy = Math.min(original.height - 1, Math.max(0, Math.floor(v)));
        const from = (iy * original.width + ix) * 4;
        const to = ((y - minY) * width + x - minX) * 4;
        dest[to] = rgba[from]; dest[to + 1] = rgba[from + 1]; dest[to + 2] = rgba[from + 2]; dest[to + 3] = rgba[from + 3];
      }
    }
  }
  context.putImageData(pixels, 0, 0);
  const warped = { canvas: result, minX, minY };
  cache.clear();
  cache.set(key, warped);
  return warped;
}

function applyMask(context: CanvasRenderingContext2D, mask?: Rect): void {
  if (!mask) return;
  context.beginPath();
  context.rect(mask.x, mask.y, mask.width, mask.height);
  context.clip();
}

function drawImageInstance(context: CanvasRenderingContext2D, instance: PaintInstance, source: PaintSource, image: CanvasImageSource): void {
  const root = instance.root ?? source.root;
  context.save();
  try {
    context.translate(instance.x, instance.y);
    context.rotate(instance.rotation * Math.PI / 180);
    context.scale(instance.scaleX, instance.scaleY);
    context.translate(-root.x, -root.y);
    const warp = instance.grid ? warpImage(image, source, instance.grid, instance.mask) : undefined;
    if (warp) context.drawImage(warp.canvas, warp.minX, warp.minY);
    else {
      applyMask(context, instance.mask);
      context.drawImage(image, 0, 0, source.width, source.height);
    }
  } finally { context.restore(); }
}

function paintStroke(context: CanvasRenderingContext2D, stroke: PaintStroke): void {
  if (stroke.points.length === 0) return;
  context.save();
  try {
    context.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
    context.globalAlpha = Math.max(0, Math.min(1, stroke.opacity));
    context.fillStyle = context.strokeStyle = stroke.color;
    context.lineWidth = stroke.size;
    context.lineCap = context.lineJoin = 'round';
    const start = stroke.points[0];
    context.beginPath();
    if (stroke.points.length === 1) {
      context.arc(start.x, start.y, stroke.size / 2, 0, Math.PI * 2);
      context.fill();
    } else {
      context.moveTo(start.x, start.y);
      for (const point of stroke.points.slice(1)) context.lineTo(point.x, point.y);
      context.stroke();
    }
  } finally { context.restore(); }
}

/** Composites only the document. Viewport overlays are drawn by the workspace, never by the exporter. */
export function renderDocument(context: CanvasRenderingContext2D, doc: PaintDocument, lookup: ImageLookup): void {
  const sources = new Map(doc.sources.map(source => [source.id, source]));
  const layers = orderedLayers(doc);
  const visits = new Set<string>();
  function renderLayer(target: CanvasRenderingContext2D, layer: PaintLayer): void {
    if (!layer.visible || layer.opacity <= 0 || visits.has(layer.id)) return;
    visits.add(layer.id);
    target.save();
    try {
      applyMask(target, layer.mask);
      target.globalAlpha *= layer.opacity;
      if (layer.kind === 'group' || layer.kind === 'paint') {
        const buffer = canvasOf(doc.width, doc.height);
        const local = buffer.getContext('2d')!;
        if (layer.kind === 'group') for (const child of layers) {
          if (child.groupId === layer.id) renderLayer(local, child);
        } else for (const stroke of layer.strokes ?? []) paintStroke(local, stroke);
        target.drawImage(buffer, 0, 0);
      } else {
        for (const instance of doc.instances) {
          if (instance.layerId !== layer.id || instance.visible === false) continue;
          const source = sources.get(instance.sourceId);
          const image = lookup(instance.sourceId);
          if (source && image) drawImageInstance(target, instance, source, image);
        }
      }
    } finally {
      visits.delete(layer.id);
      target.restore();
    }
  }
  for (const layer of layers) if (!layer.groupId) renderLayer(context, layer);
}

export function renderExport(doc: PaintDocument, lookup: ImageLookup, crop = doc.output.crop):
  { canvas: HTMLCanvasElement; width: number; height: number; offset: Point; root: Point } {
  const canvas = canvasOf(doc.width, doc.height);
  const context = canvas.getContext('2d', { willReadFrequently: crop })!;
  renderDocument(context, doc, lookup);
  const full = { canvas, width: canvas.width, height: canvas.height, offset: { x: 0, y: 0 }, root: { ...doc.root } };
  if (!crop) return full;
  const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let minX = canvas.width, minY = canvas.height, maxX = -1, maxY = -1;
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
    if (rgba[(y * canvas.width + x) * 4 + 3] === 0) continue;
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  if (maxX === -1 || (minX === 0 && minY === 0 && maxX === canvas.width - 1 && maxY === canvas.height - 1)) return full;
  const width = maxX - minX + 1, height = maxY - minY + 1;
  const cropped = canvasOf(width, height);
  cropped.getContext('2d')!.drawImage(canvas, minX, minY, width, height, 0, 0, width, height);
  return { canvas: cropped, width, height, offset: { x: minX, y: minY }, root: { x: doc.root.x - minX, y: doc.root.y - minY } };
}
