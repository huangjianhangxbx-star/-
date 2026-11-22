import { createId, instancePoint, pickInstance, renderDocument } from "./paint-core";
import type { PaintDocument, PaintInstance, PaintLayer, PaintSource, PaintStroke, Point } from "./paint-core";

export type Tool = "select" | "stamp" | "pan" | "root" | "grid" | "brush" | "erase" | "eyedropper" | "marquee";
export type Area = { x: number; y: number; width: number; height: number };

interface Controls {
  canvas: HTMLCanvasElement;
  document(): PaintDocument;
  tool(): Tool;
  lookup(id: string): CanvasImageSource | undefined;
  brush(): PaintSource | undefined;
  selected(): Set<string>;
  select(ids: string[]): void;
  activeLayer(): PaintLayer | undefined;
  layerSelected(id: string): void;
  position(point: Point): void;
  zoom(scale: number): void;
  range(bounds: Area | null): void;
  rangeValue(): Area | null;
  color(color: string): void;
  paint(): { color: string; opacity: number; size: number };
  snap(): { enabled: boolean; step: number };
  begin(): void;
  commit(): void;
  cancel(): void;
  status(message: string, error?: boolean): void;
}

type Gesture =
  | { kind: "pan"; start: Point; origin: Point }
  | { kind: "move"; start: Point; places: Array<{ instance: PaintInstance; x: number; y: number }> }
  | { kind: "paint"; stroke: PaintStroke }
  | { kind: "marquee"; start: Point }
  | { kind: "grid"; instance: PaintInstance; source: PaintSource; index: number };

const zoomLimit = (value: number) => Math.min(24, Math.max(.025, value));
const gated = (layer: PaintLayer | undefined) => layer?.visible !== false && !layer?.locked;
const dist2 = (left: Point, right: Point) => (left.x - right.x) ** 2 + (left.y - right.y) ** 2;

export function createViewport(control: Controls) {
  const { canvas } = control;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法初始化绘制视图");
  const composite = document.createElement("canvas");
  const renderContext = composite.getContext("2d", { willReadFrequently: true });
  if (!renderContext) throw new Error("无法初始化透明画布");
  const editor = context;
  const renderer = renderContext;
  let scale = 1, origin: Point = { x: 0, y: 0 }, hover: Point | null = null;
  let gesture: Gesture | null = null;
  let frame = 0, paintDirty = true, fitOnResize = true;
  let temporaryPan = false;
  const size = () => ({ width: canvas.clientWidth, height: canvas.clientHeight });
  const screenPoint = (event: PointerEvent | WheelEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const screenToDocument = (point: Point) => ({ x: (point.x - origin.x) / scale, y: (point.y - origin.y) / scale });
  const toScreen = (point: Point) => ({ x: origin.x + point.x * scale, y: origin.y + point.y * scale });

  function fit() {
    const paper = control.document();
    const screen = size();
    if (screen.width < 1 || screen.height < 1) { fitOnResize = true; return; }
    fitOnResize = false;
    scale = zoomLimit(Math.min((screen.width - 52) / paper.width, (screen.height - 48) / paper.height, 3));
    origin = { x: (screen.width - paper.width * scale) / 2, y: (screen.height - paper.height * scale) / 2 };
    control.zoom(scale);
    schedule(false);
  }

  function zoomAt(multiplier: number, position = { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 }) {
    const world = screenToDocument(position);
    scale = zoomLimit(scale * multiplier);
    origin = { x: position.x - world.x * scale, y: position.y - world.y * scale };
    control.zoom(scale);
    schedule(false);
  }

  function schedule(changed = true) {
    paintDirty ||= changed;
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function snapped(point: Point, excluded: Set<string> = new Set(), noSnap = false): Point {
    const settings = control.snap();
    if (!settings.enabled || noSnap) return point;
    const doc = control.document();
    let best = doc.instances.filter(item => !excluded.has(item.id) && item.visible !== false)
      .map(item => ({ x: item.x, y: item.y })).concat(doc.root)
      .reduce<Point | null>((result, target) => dist2(point, target) < (result === null ? (8 / scale) ** 2 : dist2(point, result)) ? target : result, null);
    if (best === null) {
      const grid = Math.max(1, settings.step);
      best = { x: Math.round(point.x / grid) * grid, y: Math.round(point.y / grid) * grid };
      if (Math.abs(point.x - doc.root.x) < 5 / scale) best.x = doc.root.x;
      if (Math.abs(point.y - doc.root.y) < 5 / scale) best.y = doc.root.y;
    }
    return best;
  }

  function draw() {
    frame = 0;
    const paper = control.document();
    const { width: screenWidth, height: screenHeight } = size();
    if (!screenWidth || !screenHeight) return;
    const dpr = window.devicePixelRatio || 1;
    const width = Math.round(screenWidth * dpr), height = Math.round(screenHeight * dpr);
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    if (paintDirty || composite.width !== paper.width || composite.height !== paper.height) {
      if (composite.width !== paper.width || composite.height !== paper.height) { composite.width = paper.width; composite.height = paper.height; }
      renderer.clearRect(0, 0, paper.width, paper.height);
      renderDocument(renderer, paper, control.lookup);
      paintDirty = false;
    }
    editor.setTransform(dpr, 0, 0, dpr, 0, 0);
    editor.clearRect(0, 0, screenWidth, screenHeight);
    const widthOnScreen = paper.width * scale, heightOnScreen = paper.height * scale;
    editor.save();
    const tile = document.createElement("canvas");
    tile.width = tile.height = 24;
    const check = tile.getContext("2d");
    if (check) {
      check.fillStyle = "#2a3038";
      check.fillRect(0, 0, 24, 24);
      check.fillStyle = "#363f4a";
      check.fillRect(12, 0, 12, 12);
      check.fillRect(0, 12, 12, 12);
      editor.fillStyle = editor.createPattern(tile, "repeat") || "#2a3038";
    }
    editor.fillRect(origin.x, origin.y, widthOnScreen, heightOnScreen);
    editor.strokeStyle = "#54616f";
    editor.strokeRect(origin.x - .5, origin.y - .5, widthOnScreen + 1, heightOnScreen + 1);
    editor.imageSmoothingEnabled = scale < 2;
    editor.drawImage(composite, origin.x, origin.y, widthOnScreen, heightOnScreen);
    editor.restore();

    const tool = control.tool();
    canvas.dataset.tool = temporaryPan ? "pan" : tool;
    const range = control.rangeValue();
    if (range !== null) {
      const corner = toScreen(range);
      editor.save();
      editor.strokeStyle = "#9ad5d8";
      editor.setLineDash([6, 4]);
      editor.strokeRect(corner.x, corner.y, range.width * scale, range.height * scale);
      editor.restore();
    }
    for (const instance of paper.instances) {
      if (!control.selected().has(instance.id)) continue;
      const source = paper.sources.find(item => item.id === instance.sourceId);
      if (source) drawInstance(instance, source, tool === "grid");
    }
    if (tool === "root") cross(toScreen(paper.root), "#9ed0d3");
    const source = control.brush();
    if (!gesture && hover && source && tool === "stamp") {
      const bitmap = control.lookup(source.id);
      const at = toScreen(snapped(hover));
      if (bitmap) {
        editor.save();
        editor.globalAlpha = .55;
        editor.drawImage(bitmap, at.x - source.root.x * scale, at.y - source.root.y * scale, source.width * scale, source.height * scale);
        editor.restore();
      }
      cross(at, "#d8bd86");
    }
    if (hover && (tool === "brush" || tool === "erase")) {
      const p = toScreen(hover);
      editor.strokeStyle = "#f2d59c";
      editor.beginPath();
      editor.arc(p.x, p.y, control.paint().size * scale / 2, 0, Math.PI * 2);
      editor.stroke();
    }
  }

  function cross(at: Point, color: string) {
    editor.strokeStyle = color;
    editor.beginPath();
    editor.moveTo(at.x - 7, at.y); editor.lineTo(at.x + 7, at.y);
    editor.moveTo(at.x, at.y - 7); editor.lineTo(at.x, at.y + 7);
    editor.stroke();
  }

  function drawInstance(instance: PaintInstance, source: PaintSource, showGrid: boolean) {
    const show = (point: Point) => toScreen(instancePoint(instance, source, point));
    editor.strokeStyle = "#dab17a";
    const corners = [{ x: 0, y: 0 }, { x: source.width, y: 0 }, { x: source.width, y: source.height }, { x: 0, y: source.height }].map(show);
    editor.beginPath();
    editor.moveTo(corners[0].x, corners[0].y);
    for (const p of corners.slice(1)) editor.lineTo(p.x, p.y);
    editor.closePath();
    editor.stroke();
    cross(toScreen(instance), "#e6bd86");
    const grid = instance.grid;
    if (!showGrid || !grid) return;
    const stride = grid.columns;
    const points = grid.points.map(show);
    editor.strokeStyle = "#a1dce9b0";
    for (let index = 0; index < points.length; index++) {
      const p = points[index];
      editor.beginPath();
      const right = index % stride < stride - 1 ? points[index + 1] : undefined;
      const down = points[index + stride];
      if (right) { editor.moveTo(p.x, p.y); editor.lineTo(right.x, right.y); }
      if (down) { editor.moveTo(p.x, p.y); editor.lineTo(down.x, down.y); }
      editor.stroke();
      editor.fillStyle = grid.points[index].fixed ? "#e3b97d" : "#b4e8f3";
      editor.fillRect(p.x - 2, p.y - 2, 4, 4);
    }
  }

  function editable(item: PaintInstance): boolean {
    const doc = control.document();
    let layer = doc.layers.find(value => value.id === item.layerId);
    while (layer) {
      if (!gated(layer)) return false;
      layer = layer.groupId ? doc.layers.find(value => value.id === layer?.groupId) : undefined;
    }
    return item.visible !== false && !item.locked;
  }

  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0 && event.button !== 1 && event.button !== 2) return;
    const pointer = screenPoint(event);
    const point = screenToDocument(pointer);
    const tool = control.tool();
    const paper = control.document();
    const selected = control.selected();
    const picked = pickInstance(paper, point);
    if (temporaryPan || tool === "pan" || event.button !== 0) gesture = { kind: "pan", start: pointer, origin };
    else if (tool === "stamp") {
      const source = control.brush();
      if (!source || !control.lookup(source.id)) { control.status("从素材库选择 PNG 画笔", true); return; }
      let layer = control.activeLayer();
      if (layer?.kind === "image" && !gated(layer)) { control.status("请先解锁并显示图层", true); return; }
      control.begin();
      if (!layer || layer.kind !== "image") {
        layer = { id: createId(), name: "素材", kind: "image", visible: true, locked: false, opacity: 1 };
        paper.layers.push(layer);
      }
      const at = snapped(point, selected, event.altKey);
      const instance = { id: createId(), sourceId: source.id, layerId: layer.id, ...at, scaleX: 1, scaleY: 1, rotation: 0 };
      paper.instances.push(instance);
      control.layerSelected(layer.id);
      control.select([instance.id]);
      control.commit();
    } else if (tool === "select") {
      const next = event.shiftKey ? new Set(selected) : new Set<string>();
      if (picked) {
        if (event.shiftKey && next.has(picked.id)) next.delete(picked.id);
        else if (!event.shiftKey && selected.has(picked.id)) for (const item of selected) next.add(item);
        else next.add(picked.id);
      }
      control.select([...next]);
      if (picked && next.has(picked.id)) {
        control.layerSelected(picked.layerId);
        const places = paper.instances.filter(item => next.has(item.id) && editable(item)).map(instance => ({ instance, x: instance.x, y: instance.y }));
        if (places.length) { control.begin(); gesture = { kind: "move", start: point, places }; }
      }
    } else if (tool === "root") {
      const instance = paper.instances.find(item => selected.has(item.id) && editable(item));
      const source = instance && paper.sources.find(item => item.id === instance.sourceId);
      control.begin();
      if (instance && source && !event.shiftKey) {
        const local = instancePoint(instance, source, point, true);
        instance.root = { x: Math.max(0, Math.min(source.width, local.x)), y: Math.max(0, Math.min(source.height, local.y)) };
        const translated = instancePoint({ ...instance, root: undefined, x: 0, y: 0 }, { ...source, root: { x: 0, y: 0 } }, { x: instance.root.x - local.x, y: instance.root.y - local.y });
        instance.x = point.x + translated.x;
        instance.y = point.y + translated.y;
      } else paper.root = { x: Math.round(point.x), y: Math.round(point.y) };
      control.commit();
    } else if (tool === "grid") {
      const instance = paper.instances.find(item => selected.has(item.id) && editable(item));
      const source = instance && paper.sources.find(item => item.id === instance.sourceId);
      if (!instance?.grid || !source) { control.status("选择实例，在属性面板创建变形网格", true); return; }
      const index = instance.grid.points.findIndex(local => dist2(pointer, toScreen(instancePoint(instance, source, local))) <= 64);
      if (index < 0) return;
      if (event.shiftKey) {
        control.begin();
        instance.grid.points[index].fixed = !instance.grid.points[index].fixed;
        control.commit();
      } else if (!instance.grid.points[index].fixed) { control.begin(); gesture = { kind: "grid", instance, source, index }; }
    } else if (tool === "brush" || tool === "erase") {
      let layer = control.activeLayer();
      if (layer?.kind === "paint" && !gated(layer)) { control.status("请先解锁并显示补画层", true); return; }
      control.begin();
      if (layer?.kind !== "paint") {
        layer = { id: createId(), name: "补画", kind: "paint", visible: true, locked: false, opacity: 1, strokes: [] };
        paper.layers.push(layer);
        control.layerSelected(layer.id);
      }
      const stroke = { ...control.paint(), points: [point], erase: tool === "erase" };
      (layer.strokes ??= []).push(stroke);
      gesture = { kind: "paint", stroke };
    } else if (tool === "marquee") {
      if (!event.shiftKey) control.select([]);
      control.range({ ...point, width: 0, height: 0 });
      gesture = { kind: "marquee", start: point };
    } else if (tool === "eyedropper" && point.x >= 0 && point.x < paper.width && point.y >= 0 && point.y < paper.height) {
      const { data } = renderer.getImageData(Math.floor(point.x), Math.floor(point.y), 1, 1);
      if (data[3]) control.color(`#${Array.from(data.slice(0, 3), item => item.toString(16).padStart(2, "0")).join("")}`);
    }
    if (gesture) canvas.setPointerCapture(event.pointerId);
    schedule();
  });

  canvas.addEventListener("pointermove", event => {
    const pointer = screenPoint(event);
    const point = screenToDocument(pointer);
    hover = point;
    control.position(point);
    let changed = false;
    if (gesture?.kind === "pan") origin = { x: pointer.x - gesture.start.x + gesture.origin.x, y: pointer.y - gesture.start.y + gesture.origin.y };
    if (gesture?.kind === "move") {
      const first = gesture.places[0];
      const at = snapped({ x: first.x + point.x - gesture.start.x, y: first.y + point.y - gesture.start.y }, control.selected(), event.altKey);
      for (const { instance, x, y } of gesture.places) { instance.x = x + at.x - first.x; instance.y = y + at.y - first.y; }
      changed = true;
    }
    if (gesture?.kind === "paint") {
      const { stroke } = gesture;
      if (dist2(stroke.points.at(-1)!, point) >= .16) stroke.points.push(point);
      changed = true;
    }
    if (gesture?.kind === "marquee") {
      const start = gesture.start;
      control.range({ x: Math.min(start.x, point.x), y: Math.min(start.y, point.y), width: Math.abs(point.x - start.x), height: Math.abs(point.y - start.y) });
    }
    if (gesture?.kind === "grid") {
      const { instance, source, index } = gesture;
      const local = instancePoint(instance, source, point, true);
      Object.assign(instance.grid!.points[index], local);
      changed = true;
    }
    schedule(changed);
  });

  function finish(cancelled = false) {
    if (!gesture) return false;
    const action = gesture.kind;
    gesture = null;
    if (action === "move" || action === "paint" || action === "grid") {
      if (cancelled) control.cancel();
      else control.commit();
    }
    if (action === "marquee" && cancelled) control.range(null);
    schedule();
    return true;
  }

  canvas.addEventListener("pointerup", () => finish());
  canvas.addEventListener("pointercancel", () => finish(true));
  canvas.addEventListener("pointerleave", () => { hover = null; schedule(false); });
  canvas.addEventListener("contextmenu", event => event.preventDefault());
  canvas.addEventListener("wheel", event => { event.preventDefault(); zoomAt(Math.exp(-event.deltaY * .0013), screenPoint(event)); }, { passive: false });
  new ResizeObserver(() => { if (fitOnResize) fit(); else schedule(false); }).observe(canvas);

  return { fit, zoomAt, schedule, cancel: () => finish(true), pan(value: boolean) { temporaryPan = value; schedule(false); } };
}
