import { createId, History, instancePoint, makeGrid, newDocument, renderDocument, renderExport, validateDocument } from "./paint-core";
import type { PaintDocument, PaintInstance, PaintLayer, PaintSource, Point, TrialItem } from "./paint-core";
import { control } from "./host-types";
import type { Workspace } from "./host-types";
import { mountAssetLibrary } from "./asset-library";
import { createViewport } from "./viewport";
import type { Area, Tool } from "./viewport";
import { mountUnityPanel } from "./unity-panel";

type Page = "library" | "paint" | "trial";
const host = window.workshop;
const savedPreference = (key: string) => localStorage.getItem(`paint-workshop.${key}`) || "";
const storePreference = (key: string, value: string) => localStorage.setItem(`paint-workshop.${key}`, value);
const round = (number: number) => Number(number.toFixed(2)).toString();
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const leaf = (path: string) => path.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) || path;

let doc = newDocument(), activeLayerId = doc.layers.at(-1)?.id || "", armedId = "";
let workspacePath: string | undefined, workspaceRevision: string | undefined;
let savedSnapshot = JSON.stringify(doc), clipboard: PaintInstance[] = [];
let currentPage: Page = "paint", tool: Tool = "select", rangeValue: Area | null = null;
let selected = new Set<string>(), edits = new History(doc);
let color = "#c4a675", brushSize = 12, paintOpacity = 1;
let snap = true, snapSpacing = 1, gridSpacing = 32;
let trialFrame = 0, trialPicked = "";
let trialPpu = Number(savedPreference("trialPpu")) || 100;
let trialHeight = Number(savedPreference("trialHeight")) || 1.6;

function status(value: string, error = false) {
  const line = control("status");
  line.textContent = value;
  line.title = value;
  line.dataset.error = String(error);
}

function begin() { edits.begin(); }

function commit() {
  if (edits.commit()) unityPanel.schedulePreview();
  refresh();
}

function change(mutation: () => void) {
  begin();
  try { mutation(); }
  catch (error) { cancel(); status(errorText(error), true); return; }
  commit();
}

function cancel() {
  doc = edits.cancel();
  refresh();
}

function history(back: boolean) {
  if (viewport.cancel()) return;
  if (!(back ? edits.canUndo : edits.canRedo)) return;
  doc = back ? edits.undo() : edits.redo();
  refresh();
  unityPanel.schedulePreview();
}

function refresh() {
  selected = new Set([...selected].filter(id => doc.instances.some(item => item.id === id)));
  if (!doc.layers.some(layer => layer.id === activeLayerId)) activeLayerId = doc.layers.at(-1)?.id || "";
  control("document-title").textContent = doc.name;
  control("canvas-spec").textContent = `${doc.width} × ${doc.height} px`;
  const dirty = JSON.stringify(doc) !== savedSnapshot;
  control("file-state").textContent = `${workspacePath ? leaf(workspacePath) : "未命名工程文件"}${dirty ? " · 未保存" : ""}`;
  control<HTMLButtonElement>("undo").disabled = !edits.canUndo;
  control<HTMLButtonElement>("redo").disabled = !edits.canRedo;
  library.renderDetail();
  renderInspector();
  updateTool();
  if (currentPage === "library") renderProject();
  viewport.schedule();
  scheduleTrial();
  unityPanel.show();
}

function switchPage(page: Page) {
  currentPage = page;
  control("workbench").dataset.page = page;
  control("project-view").hidden = page !== "library";
  control("paint-view").hidden = page !== "paint";
  control("trial-view").hidden = page !== "trial";
  control("paint-inspector").hidden = page !== "paint";
  control("trial-inspector").hidden = page !== "trial";
  for (const button of document.querySelectorAll<HTMLButtonElement>(".tabs [data-page]")) button.setAttribute("aria-selected", String(button.dataset.page === page));
  if (page === "library") { renderProject(); void renderRecents(); }
  viewport.schedule(false);
  scheduleTrial();
}

const tools: Array<{ id: Tool; label: string; key: string; svg: string; hint: string }> = [
  { id: "select", label: "选择与移动", key: "V", svg: "M4 3l14 8-6 1.4L9 19z", hint: "拖动实例 · Shift 多选 · Alt 临时关闭吸附" },
  { id: "stamp", label: "资产画笔", key: "B", svg: "M6 15h12v5H6zm4 0V9a2 2 0 114 0v6M4 20h16", hint: "单击点放当前 PNG · Alt 临时关闭吸附" },
  { id: "pan", label: "平移视图", key: "H", svg: "M4 11v4l4 5h8l4-6V9a1.5 1.5 0 00-3 0V5a1.5 1.5 0 00-3 0v4-5a1.5 1.5 0 00-3 0v5-3a1.5 1.5 0 00-3 0v7l-1-2a1.8 1.8 0 00-3 0z", hint: "拖动画布 · 滚轮缩放视图" },
  { id: "root", label: "根点", key: "P", svg: "M12 2v6m0 8v6M2 12h6m8 0h6M12 8a4 4 0 100 8 4 4 0 000-8z", hint: "单击设置实例根 · Shift 单击设置成品根" },
  { id: "grid", label: "网格变形", key: "W", svg: "M4 4h16v16H4zm5 0v16m6-16v16M4 9h16m-16 6h16", hint: "先创建网格 · 拖动控制点 · Shift 单击固定或解锁" },
  { id: "brush", label: "补画", key: "N", svg: "M5 18c4-1 1-6 6-7l7-7 2 2-7 7c-1 4-4 4-8 5z", hint: "在补画图层画一笔" },
  { id: "erase", label: "橡皮", key: "E", svg: "M3 14l9-10 8 7-8 9H8zm6-5 8 7m-5 4h8", hint: "擦除当前补画图层" },
  { id: "eyedropper", label: "取色", key: "I", svg: "M5 18l1-5 9-9 4 4-9 9zm8-12 5 5", hint: "从当前合成拾取颜色" },
  { id: "marquee", label: "矩形选区", key: "M", svg: "M4 8V4h4m3 0h2m3 0h4v4m0 3v2m0 3v4h-4m-3 0h-2m-3 0H4v-4m0-3v-2", hint: "拖出矩形 · 属性面板可应用为图层遮罩" },
];

function chooseTool(value: Tool) { tool = value; updateTool(); viewport.schedule(false); }
function updateTool() {
  const current = tools.find(item => item.id === tool)!;
  for (const button of control("tools").querySelectorAll<HTMLButtonElement>("[data-tool]")) button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
  const armed = doc.sources.find(item => item.id === armedId);
  control("mode-hint").textContent = tool === "stamp" && armed ? `画笔 ${armed.name} · ${current.hint}` : current.hint;
}

const library = mountAssetLibrary({ host, document: () => doc, change, status,
  draw: () => { viewport.schedule(); scheduleTrial(); },
  arm(source) { armedId = source.id; switchPage("paint"); chooseTool("stamp"); status(`当前画笔 ${source.name}`); },
  trial(source) { addTrial(source.id); switchPage("trial"); },
});

const viewport = createViewport({
  canvas: control<HTMLCanvasElement>("art-canvas"), document: () => doc, tool: () => tool, lookup: library.lookup,
  brush: () => doc.sources.find(source => source.id === armedId), selected: () => selected,
  select(ids) { selected = new Set(ids); renderInspector(); },
  activeLayer: () => doc.layers.find(layer => layer.id === activeLayerId),
  layerSelected(id) { activeLayerId = id; renderInspector(); },
  position(point) { control("pointer-status").textContent = `${Math.round(point.x)}, ${Math.round(point.y)} px`; },
  zoom(value) { control("zoom-value").textContent = `${Math.round(value * 100)}%`; },
  range(bounds) { rangeValue = bounds; renderMaskButtons(); }, rangeValue: () => rangeValue,
  color(value) { color = value; renderInspector(); status(`取色 ${color}`); },
  paint: () => ({ color, opacity: paintOpacity, size: brushSize }), snap: () => ({ enabled: snap, step: snapSpacing }),
  begin, commit, cancel, status,
});

const unityPanel = mountUnityPanel({ host, document: () => doc, lookup: library.lookup, isTrial: () => currentPage === "trial", status,
  dependencies: () => doc.sources.map(source => source.basePath || source.path), freezeSources: library.freezeSources,
  confirmSources,
  linked(target, projectPath) {
    const next = { projectPath, guid: target.target, assetPath: target.path, width: target.width, height: target.height };
    if (JSON.stringify(doc.unity) !== JSON.stringify(next)) change(() => { doc.unity = next; });
  },
});

function button(text: string, action: () => void, disabled = false): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button"; element.textContent = text; element.onclick = action; element.disabled = disabled;
  return element;
}

const svgNamespace = "http://www.w3.org/2000/svg";
for (const item of tools) {
  const element = button("", () => chooseTool(item.id));
  element.dataset.tool = item.id;
  element.title = `${item.label} (${item.key})`;
  element.setAttribute("aria-label", item.label);
  const svg = document.createElementNS(svgNamespace, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  const path = document.createElementNS(svgNamespace, "path");
  path.setAttribute("d", item.svg);
  svg.append(path); element.append(svg); control("tools").append(element);
}

function block(root: HTMLElement, title: string) {
  const section = document.createElement("section"); section.className = "block";
  const heading = document.createElement("h3"); heading.textContent = title;
  section.append(heading); root.append(section); return section;
}
function field(root: HTMLElement, label: string, input: HTMLElement) {
  const row = document.createElement("label"); row.className = "field";
  const name = document.createElement("span"); name.textContent = label;
  row.append(name, input); root.append(row);
}
function numeric(value: number, update: (value: number) => void, min = -16384, max = 16384, step = 1) {
  const input = document.createElement("input"); input.type = "number"; input.value = round(value);
  input.min = String(min); input.max = String(max); input.step = String(step);
  input.onchange = () => { if (Number.isFinite(input.valueAsNumber)) update(Math.min(max, Math.max(min, input.valueAsNumber))); };
  return input;
}
function valuePair(a: HTMLElement, b: HTMLElement) { const pair = document.createElement("span"); pair.className = "form-pair"; pair.append(a, b); return pair; }
function check(value: boolean, update: (value: boolean) => void) { const input = document.createElement("input"); input.type = "checkbox"; input.checked = value; input.onchange = () => update(input.checked); return input; }
function text(value: string, update: (value: string) => void) { const input = document.createElement("input"); input.value = value; input.maxLength = 110; input.onchange = () => { if (input.value.trim()) update(input.value.trim()); }; return input; }
function actions(section: HTMLElement, ...buttons: HTMLButtonElement[]) { const row = document.createElement("div"); row.className = "property-buttons"; row.append(...buttons); section.append(row); }
function note(section: HTMLElement, value: string) { const line = document.createElement("p"); line.className = "muted"; line.textContent = value; section.append(line); }

function renderMaskButtons() {
  for (const id of ["use-selection-as-mask", "use-selection-as-instance-mask"]) {
    const mask = document.getElementById(id) as HTMLButtonElement | null;
    if (mask) mask.disabled = !rangeValue || rangeValue.width < 1 || rangeValue.height < 1;
  }
}

function renderInspector() {
  const layers = control("layer-list"); layers.replaceChildren();
  for (const layer of [...doc.layers].reverse()) {
    const row = document.createElement("div"); row.className = `layer-row${layer.id === activeLayerId ? " selected" : ""}`;
    const switcher = button(layer.visible ? "◉" : "○", () => change(() => { layer.visible = !layer.visible; }));
    switcher.title = layer.visible ? "隐藏图层" : "显示图层";
    switcher.className = "row-icon";
    const name = button(`${layer.kind === "group" ? "▸ " : layer.kind === "paint" ? "✎ " : ""}${layer.name}`, () => { activeLayerId = layer.id; selected = new Set(); renderInspector(); viewport.schedule(false); });
    name.className = `row-name${layer.groupId ? " indent" : ""}`;
    const lock = button(layer.locked ? "锁" : "·", () => change(() => { layer.locked = !layer.locked; }));
    lock.title = layer.locked ? "解除图层锁定" : "锁定图层";
    lock.className = "row-icon";
    row.append(switcher, name, lock); layers.append(row);
  }
  const sheet = control("property-sheet"); sheet.replaceChildren();
  const layer = doc.layers.find(item => item.id === activeLayerId);
  const instance = doc.instances.find(item => selected.has(item.id));
  if (layer) {
    const panel = block(sheet, `图层 · ${layer.name}`);
    field(panel, "名称", text(layer.name, value => change(() => { layer.name = value; })));
    field(panel, "不透明度 %", numeric(layer.opacity * 100, value => change(() => { layer.opacity = value / 100; }), 0, 100));
    if (layer.kind !== "group") {
      const group = document.createElement("select"); group.append(new Option("顶层", ""));
      for (const choice of doc.layers.filter(item => item.kind === "group")) group.append(new Option(choice.name, choice.id));
      group.value = layer.groupId || "";
      group.onchange = () => change(() => { layer.groupId = group.value || undefined; });
      field(panel, "所属组", group);
    }
    const mask = button("套用选区遮罩", () => { if (rangeValue) change(() => { layer.mask = { ...rangeValue! }; }); });
    mask.id = "use-selection-as-mask";
    actions(panel, mask, button("移除遮罩", () => change(() => { layer.mask = undefined; }), !layer.mask));
    for (const item of doc.instances.filter(part => part.layerId === layer.id).reverse()) {
      const source = doc.sources.find(source => source.id === item.sourceId);
      const row = document.createElement("div"); row.className = "layer-row";
      const vis = button(item.visible !== false ? "◉" : "○", () => change(() => { item.visible = item.visible === false; }));
      vis.title = "切换实例显隐";
      const name = button(source?.name || "未知素材", () => { selected = new Set([item.id]); renderInspector(); viewport.schedule(false); });
      name.className = "row-name"; name.setAttribute("aria-pressed", String(selected.has(item.id)));
      const lock = button(item.locked ? "锁" : "·", () => change(() => { item.locked = !item.locked; })); lock.title = "切换实例锁定";
      row.append(vis, name, lock); panel.append(row);
    }
  }
  if (instance) {
    const panel = block(sheet, selected.size > 1 ? `${selected.size} 个实例已选` : "当前实例");
    const source = doc.sources.find(item => item.id === instance.sourceId);
    note(panel, source ? `${source.name} · ${source.width} × ${source.height} px` : "素材缺失");
    const adjust = (mutation: () => void) => editableInstances().includes(instance)
      ? change(mutation) : status("解除锁定并显示此实例后即可编辑");
    field(panel, "位置 X / Y", valuePair(numeric(instance.x, value => adjust(() => { instance.x = value; })), numeric(instance.y, value => adjust(() => { instance.y = value; }))));
    field(panel, "缩放 X / Y", valuePair(numeric(Math.abs(instance.scaleX), value => adjust(() => { instance.scaleX = value * Math.sign(instance.scaleX || 1); }), .01, 100, .05), numeric(Math.abs(instance.scaleY), value => adjust(() => { instance.scaleY = value * Math.sign(instance.scaleY || 1); }), .01, 100, .05)));
    field(panel, "旋转 °", numeric(instance.rotation, value => adjust(() => { instance.rotation = value; }), -3600, 3600));
    actions(panel, button("水平翻转", () => change(() => editableInstances().forEach(item => { item.scaleX *= -1; }))), button("垂直翻转", () => change(() => editableInstances().forEach(item => { item.scaleY *= -1; }))), button("置前", () => orderInstance(1)), button("置后", () => orderInstance(-1)), button("复制", duplicateSelection), button("删除", deleteSelection));
    if (source) {
      field(panel, "实例根 X / Y", valuePair(numeric(instance.root?.x ?? source.root.x, value => adjust(() => { instance.root = { ...(instance.root || source.root), x: value }; }), 0, source.width), numeric(instance.root?.y ?? source.root.y, value => adjust(() => { instance.root = { ...(instance.root || source.root), y: value }; }), 0, source.height)));
      actions(panel, button("使用母素材根", () => adjust(() => { instance.root = undefined; }), !instance.root));
      const addMask = button("套用选区为实例遮罩", () => {
        if (!rangeValue) return;
        const { x, y, width, height } = rangeValue;
        const points = [{ x, y }, { x: x + width, y }, { x, y: y + height }, { x: x + width, y: y + height }]
          .map(point => instancePoint(instance, source, point, true));
        const xs = points.map(point => point.x), ys = points.map(point => point.y);
        const left = Math.min(...xs), top = Math.min(...ys);
        adjust(() => { instance.mask = { x: left, y: top, width: Math.max(...xs) - left, height: Math.max(...ys) - top }; });
      }, !rangeValue);
      addMask.id = "use-selection-as-instance-mask";
      actions(panel, addMask, button("移除实例遮罩", () => adjust(() => { instance.mask = undefined; }), !instance.mask));
      const gridPanel = block(sheet, "网格变形");
      field(gridPanel, "点间距 px", numeric(instance.grid?.spacing ?? gridSpacing, value => { gridSpacing = value; }, 4, 1024));
      if (instance.grid) note(gridPanel, `${instance.grid.points.length} 个点 · ${instance.grid.points.filter(item => item.fixed).length} 个固定`);
      actions(gridPanel, button(instance.grid ? "按间距重建" : "创建网格", () => {
        adjust(() => { instance.grid = makeGrid(source.width, source.height, gridSpacing, instance.root || source.root); });
        chooseTool("grid");
      }), button("恢复原形", () => adjust(() => { if (instance.grid) for (const item of instance.grid.points) { item.x = item.u; item.y = item.v; } }), !instance.grid),
      button("移除网格", () => adjust(() => { instance.grid = undefined; }), !instance.grid));
    }
  }
  const pen = block(sheet, "补画与吸附");
  const swatch = document.createElement("input"); swatch.type = "color"; swatch.value = color; swatch.onchange = () => { color = swatch.value; };
  field(pen, "颜色", swatch);
  field(pen, "笔尖 px", numeric(brushSize, value => { brushSize = value; viewport.schedule(false); }, 1, 250));
  field(pen, "笔迹透明度 %", numeric(paintOpacity * 100, value => { paintOpacity = value / 100; }, 1, 100));
  field(pen, "启用吸附", check(snap, value => { snap = value; }));
  field(pen, "网格间距 px", numeric(snapSpacing, value => { snapSpacing = value; }, 1, 256));
  const canvas = block(sheet, "成品画布");
  field(canvas, "名称", text(doc.name, value => change(() => { doc.name = value; })));
  field(canvas, "宽 / 高 px", valuePair(numeric(doc.width, value => resizeCanvas(value, doc.height), 1, 8192), numeric(doc.height, value => resizeCanvas(doc.width, value), 1, 8192)));
  field(canvas, "成品根 X / Y", valuePair(numeric(doc.root.x, value => change(() => { doc.root.x = value; }), 0, doc.width), numeric(doc.root.y, value => change(() => { doc.root.y = value; }), 0, doc.height)));
  field(canvas, "PNG 裁去透明边", check(doc.output.crop, value => change(() => { doc.output.crop = value; })));
  renderMaskButtons();
}

function resizeCanvas(width: number, height: number) {
  change(() => {
    width = Math.round(width);
    height = Math.round(height);
    if (width * height > 32_000_000) throw new RangeError("画布总像素数不能超过 3200 万。");
    doc.width = width;
    doc.height = height;
    doc.root = { x: Math.min(doc.root.x, width), y: Math.min(doc.root.y, height) };
  });
  viewport.fit();
}

function addLayer(kind: PaintLayer["kind"]) {
  const layer: PaintLayer = { id: createId(), name: kind === "group" ? "图层组" : kind === "paint" ? "补画" : "素材", kind, visible: true, locked: false, opacity: 1 };
  change(() => { doc.layers.push(layer); activeLayerId = layer.id; selected = new Set(); });
}
function moveLayer(offset: number) {
  const index = doc.layers.findIndex(layer => layer.id === activeLayerId);
  if (index < 0 || index + offset < 0 || index + offset >= doc.layers.length) return;
  change(() => { const [layer] = doc.layers.splice(index, 1); doc.layers.splice(index + offset, 0, layer); });
}
function deleteLayer() {
  const layer = doc.layers.find(item => item.id === activeLayerId);
  if (layer == null || layer.locked) return;
  change(() => {
    doc.layers = doc.layers.filter(item => item !== layer);
    doc.instances = doc.instances.filter(item => item.layerId !== layer.id);
    for (const child of doc.layers) if (child.groupId === layer.id) child.groupId = undefined;
  });
}
function editableInstances() {
  return doc.instances.filter(item => {
    if (!selected.has(item.id) || item.locked || item.visible === false) return false;
    const layer = doc.layers.find(layer => layer.id === item.layerId);
    const group = doc.layers.find(layerGroup => layerGroup.id === layer?.groupId);
    return Boolean(layer?.visible && !layer.locked && (!group || group.visible && !group.locked));
  });
}
function deleteSelection() {
  const remove = new Set(editableInstances().map(item => item.id));
  if (remove.size) change(() => { doc.instances = doc.instances.filter(item => !remove.has(item.id)); });
}
function pasteSelection(items: PaintInstance[]) {
  if (!items.length) return;
  change(() => {
    const newIds: string[] = [];
    for (const item of items) {
      const id = createId();
      doc.instances.push({ ...copy(item), id, x: item.x + 12, y: item.y + 12, locked: false });
      newIds.push(id);
    }
    selected = new Set(newIds);
  });
}
function duplicateSelection() { pasteSelection(editableInstances()); }
function orderInstance(direction: number) {
  const picked = new Set(editableInstances());
  if (!picked.size) return;
  change(() => {
    const other = doc.instances.filter(item => !picked.has(item)), instances = [...picked];
    doc.instances = direction > 0 ? other.concat(instances) : instances.concat(other);
  });
}

function renderProject() {
  const current = control("project-summary"); current.replaceChildren();
  note(current, `${doc.name} · ${doc.width} × ${doc.height} px`);
  if (workspacePath) note(current, workspacePath);
  const sources = control("document-sources"); sources.replaceChildren();
  for (const source of doc.sources) {
    const row = document.createElement("div"); row.className = "project-row";
    const label = document.createElement("div"); const title = document.createElement("strong");
    title.textContent = source.name; const info = document.createElement("small"); info.textContent = source.path;
    label.append(title, info); row.append(label, button("重新关联", () => library.relink(source.id))); sources.append(row);
  }
  if (!doc.sources.length) note(sources, "从左侧目录选择素材，设为画笔后收录到当前工程。");
}

async function renderRecents() {
  const recent = control("recent-documents"); recent.replaceChildren();
  if (!host) return;
  try {
    const workspaces = await host.recentWorkspaces();
    for (const item of workspaces) {
      const row = document.createElement("div"); row.className = "project-row";
      const name = document.createElement("div"); name.textContent = item.title || leaf(item.path); name.title = item.path;
      row.append(name, button("打开", () => { if (canLeave()) void run(async () => load(await host.readWorkspace(item.path))); })); recent.append(row);
    }
    if (!workspaces.length) note(recent, "暂无已保存工程");
  } catch (error) { status(errorText(error), true); }
}

function canLeave() { return savedSnapshot === JSON.stringify(doc) || window.confirm("当前工程有未保存的编辑。继续打开其他工程？"); }
function load(next: Workspace | null, fresh?: PaintDocument) {
  if (!next && !fresh) return;
  doc = next ? validateDocument(next.document) : fresh!;
  workspacePath = next?.path || undefined; workspaceRevision = workspacePath ? next?.revision : undefined;
  savedSnapshot = JSON.stringify(doc);
  edits = new History(doc); selected = new Set(); rangeValue = null; armedId = "";
  activeLayerId = doc.layers.at(-1)?.id || "";
  void library.loadDocument();
  switchPage("paint"); viewport.fit(); refresh(); status(next ? `已打开 ${doc.name}` : "工程已新建");
}
async function run(action: () => Promise<void>) { try { await action(); } catch (error) { status(errorText(error), true); } }
function confirmSources() {
  const missing = doc.instances.find(instance => {
    if (instance.visible === false || library.lookup(instance.sourceId)) return false;
    const layer = doc.layers.find(item => item.id === instance.layerId);
    const group = doc.layers.find(item => item.id === layer?.groupId);
    return Boolean(layer?.visible && layer.opacity > 0 && (!group || group.visible && group.opacity > 0));
  });
  if (missing) throw new Error(`请在「项目与素材」中重新关联 ${doc.sources.find(item => item.id === missing.sourceId)?.name || "缺失的素材"}后再输出。`);
}
const openProject = () => { if (host && canLeave()) void run(async () => load(await host.openWorkspace())); };
const saveProject = () => {
  if (!host) return;
  void run(async () => {
    const snapshot = copy(doc);
    const saved = await host.saveWorkspace({ path: workspacePath, document: snapshot, expectedRevision: workspaceRevision, suggestedName: doc.name });
    if (saved) { workspacePath = saved.path; workspaceRevision = saved.revision; savedSnapshot = JSON.stringify(snapshot); refresh(); status(`已保存 ${leaf(saved.path)}`); }
  });
};

function exportDialog() {
  if (!host) return;
  const dialog = control<HTMLDialogElement>("export-dialog");
  const crop = control<HTMLInputElement>("export-crop");
  crop.checked = doc.output.crop;
  function showSpec() {
    try {
      const preview = renderExport(doc, library.lookup, crop.checked);
      control("export-spec").textContent = `${preview.width} × ${preview.height} px · 根 ${round(preview.root.x)}, ${round(preview.root.y)} px`;
    } catch (error) { control("export-spec").textContent = errorText(error); }
  }
  crop.onchange = showSpec; showSpec();
  dialog.onclose = () => {
    if (dialog.returnValue !== "export") return;
    void run(async () => {
      confirmSources();
      const result = renderExport(doc, library.lookup, crop.checked);
      const payload = await new Promise<Blob>((resolve, reject) => result.canvas.toBlob(value => value ? resolve(value) : reject(new Error("PNG 编码失败")), "image/png"));
      const saved = await host!.exportPng({ bytes: new Uint8Array(await payload.arrayBuffer()), sourcePaths: doc.sources.map(source => source.basePath || source.path), suggestedName: doc.name });
      if (saved) { change(() => { doc.output = { crop: crop.checked, path: saved.path, fingerprint: saved.revision }; }); status(`已导出透明 PNG · ${leaf(saved.path)}`); }
    });
  };
  dialog.showModal();
}

function addTrial(sourceId = "composition") {
  change(() => { doc.trial.push({ id: createId(), sourceId, x: doc.width / 2 + doc.trial.length * 30, y: doc.height * .68 + doc.trial.length * 15, scale: 1 }); });
}

const trial = control<HTMLCanvasElement>("trial-canvas");
const trialContext = trial.getContext("2d");
const trialComposite = document.createElement("canvas");
const trialCompositeContext = trialComposite.getContext("2d");
let trialPan: Point = { x: 0, y: 0 };
let trialDrag: { item?: TrialItem; point: Point; origin: Point } | undefined;
let trialScale = 1, trialOrigin: Point = { x: 0, y: 0 };
function scheduleTrial() { if (trialFrame === 0) trialFrame = requestAnimationFrame(drawTrial); }
function drawTrial() {
  trialFrame = 0;
  if (!trialContext || !trialCompositeContext || !trial.clientWidth || !trial.clientHeight) return;
  const ctx = trialContext, dpr = window.devicePixelRatio || 1;
  const width = trial.clientWidth, height = trial.clientHeight;
  if (trial.width !== Math.round(width * dpr) || trial.height !== Math.round(height * dpr)) { trial.width = Math.round(width * dpr); trial.height = Math.round(height * dpr); }
  if (trialComposite.width !== doc.width || trialComposite.height !== doc.height) { trialComposite.width = doc.width; trialComposite.height = doc.height; }
  trialCompositeContext.clearRect(0, 0, doc.width, doc.height); renderDocument(trialCompositeContext, doc, library.lookup);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, width, height);
  trialScale = Math.min(.9, width / (doc.width + 180), height / (doc.height + 80));
  trialOrigin = { x: (width - doc.width * trialScale) / 2 + trialPan.x, y: (height - doc.height * trialScale) / 2 + trialPan.y };
  const floor = trialOrigin.y + doc.height * .68 * trialScale;
  ctx.strokeStyle = "#485564"; ctx.beginPath(); ctx.moveTo(0, floor); ctx.lineTo(width, floor); ctx.stroke();
  if (control<HTMLInputElement>("trial-reference").checked) {
    const tall = trialHeight * trialPpu * trialScale, x = width * .23, head = floor - tall;
    ctx.strokeStyle = "#9fd2d7"; ctx.fillStyle = "#6599a155";
    ctx.beginPath(); ctx.roundRect(x - tall * .12, head, tall * .24, tall, tall * .1); ctx.fill(); ctx.stroke();
    ctx.font = "11px sans-serif"; ctx.fillStyle = "#b8c9d4"; ctx.fillText(`${trialHeight.toFixed(1)} 单位`, x + tall * .18, head + 13);
  }
  for (const item of (doc.trial.length ? doc.trial : [{ id: "", sourceId: "composition", x: doc.root.x, y: doc.height * .68, scale: 1 }])) {
    const source = doc.sources.find(asset => asset.id === item.sourceId), zoom = trialScale * item.scale;
    const picture = item.sourceId === "composition" ? trialComposite : source && library.lookup(source.id);
    if (!picture) continue;
    const root = source?.root ?? doc.root;
    const x = trialOrigin.x + item.x * trialScale - root.x * zoom;
    const y = trialOrigin.y + item.y * trialScale - root.y * zoom;
    const w = (source?.width ?? doc.width) * zoom, h = (source?.height ?? doc.height) * zoom;
    ctx.drawImage(picture, x, y, w, h);
    if (item.id && trialPicked === item.id) { ctx.strokeStyle = "#e3b97d"; ctx.strokeRect(x, y, w, h); }
  }
  control("trial-units").textContent = `成品大小 ${round(doc.width / trialPpu)} × ${round(doc.height / trialPpu)} 单位`;
}
function trialPoint(event: PointerEvent | WheelEvent) {
  const rect = trial.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}
function trialHit(screen: Point) {
  return [...doc.trial].reverse().find(item => {
    const src = doc.sources.find(source => source.id === item.sourceId);
    if (item.sourceId !== "composition" && (!src || !library.lookup(src.id))) return false;
    const root = src?.root ?? doc.root, zoom = trialScale * item.scale;
    const left = trialOrigin.x + item.x * trialScale - root.x * zoom;
    const top = trialOrigin.y + item.y * trialScale - root.y * zoom;
    return screen.x >= left && screen.x <= left + (src?.width ?? doc.width) * zoom && screen.y >= top && screen.y <= top + (src?.height ?? doc.height) * zoom;
  });
}
trial.addEventListener("pointerdown", event => {
  const point = trialPoint(event), item = event.button === 0 ? trialHit(point) : undefined;
  trialPicked = item?.id || "";
  trialDrag = { item, point, origin: item ? { x: item.x, y: item.y } : { ...trialPan } };
  if (item) begin();
  trial.setPointerCapture(event.pointerId); scheduleTrial();
});
trial.addEventListener("pointermove", event => {
  if (!trialDrag) return;
  const point = trialPoint(event), delta = { x: point.x - trialDrag.point.x, y: point.y - trialDrag.point.y };
  if (trialDrag.item) { trialDrag.item.x = trialDrag.origin.x + delta.x / trialScale; trialDrag.item.y = trialDrag.origin.y + delta.y / trialScale; }
  else trialPan = { x: trialDrag.origin.x + delta.x, y: trialDrag.origin.y + delta.y };
  scheduleTrial();
});
trial.addEventListener("pointerup", () => { if (trialDrag?.item) commit(); trialDrag = undefined; });
trial.addEventListener("pointercancel", () => { if (trialDrag?.item) cancel(); trialDrag = undefined; });
trial.addEventListener("wheel", event => { const item = trialHit(trialPoint(event)); if (!item) return; event.preventDefault(); change(() => { item.scale = Math.min(8, Math.max(.05, item.scale * Math.exp(-event.deltaY * .0015))); }); }, { passive: false });
new ResizeObserver(scheduleTrial).observe(trial);

for (const item of document.querySelectorAll<HTMLButtonElement>(".tabs [data-page]")) item.onclick = () => switchPage(item.dataset.page as Page);
control("add-image-layer").onclick = () => addLayer("image");
control("add-group").onclick = () => addLayer("group");
control("remove-layer").onclick = deleteLayer;
control("layer-up").onclick = () => moveLayer(1);
control("layer-down").onclick = () => moveLayer(-1);
control("add-trial-composition").onclick = () => addTrial();
control("clear-trial").onclick = () => change(() => { doc.trial = []; });
control("trial-reference").onchange = scheduleTrial;
const ppuInput = control<HTMLInputElement>("trial-ppu"); ppuInput.value = `${trialPpu}`;
ppuInput.onchange = () => { trialPpu = Math.max(1, ppuInput.valueAsNumber || 100); storePreference("trialPpu", `${trialPpu}`); scheduleTrial(); };
const heightInput = control<HTMLInputElement>("trial-height"); heightInput.value = `${trialHeight}`;
heightInput.onchange = () => { trialHeight = Math.max(.1, heightInput.valueAsNumber || 1.6); storePreference("trialHeight", `${trialHeight}`); scheduleTrial(); };
control("open-document").onclick = openProject;
control("open-example").onclick = () => { if (host && canLeave()) void run(async () => load(await host.openExample())); };
control("save-document").onclick = saveProject;
control("export-document").onclick = exportDialog;
control("undo").onclick = () => history(true);
control("redo").onclick = () => history(false);
control("fit-view").onclick = viewport.fit;
control("zoom-in").onclick = () => viewport.zoomAt(1.25);
control("zoom-out").onclick = () => viewport.zoomAt(.8);

control("new-document").onclick = () => {
  if (!canLeave()) return;
  const dialog = control<HTMLDialogElement>("new-dialog");
  dialog.onclose = () => {
    if (dialog.returnValue !== "create") return;
    const width = control<HTMLInputElement>("new-width").valueAsNumber, height = control<HTMLInputElement>("new-height").valueAsNumber;
    load(null, newDocument(control<HTMLInputElement>("new-name").value.trim(), width, height));
  };
  dialog.showModal();
};

window.addEventListener("keydown", event => {
  if ((event.target instanceof HTMLElement && (event.target.matches("input,select,textarea") || event.target.isContentEditable)) || document.querySelector("dialog[open]")) return;
  const key = event.key.toLowerCase(), command = event.ctrlKey || event.metaKey;
  if (command && key === "s") { event.preventDefault(); saveProject(); return; }
  if (command && key === "o") { event.preventDefault(); openProject(); return; }
  if (command && key === "z") { event.preventDefault(); history(!event.shiftKey); return; }
  if (command && key === "y") { event.preventDefault(); history(false); return; }
  if (event.key === "Escape") { if (!viewport.cancel()) { selected.clear(); rangeValue = null; chooseTool("select"); refresh(); } return; }
  if (currentPage === "trial" && key === "delete" && trialPicked) { change(() => { doc.trial = doc.trial.filter(item => item.id !== trialPicked); }); return; }
  if (currentPage !== "paint") return;
  if (event.code === "Space") { event.preventDefault(); viewport.pan(true); return; }
  if (command && key === "c") { clipboard = copy(editableInstances()); return; }
  if (command && key === "v") { pasteSelection(clipboard); return; }
  if (command && key === "d") { event.preventDefault(); duplicateSelection(); return; }
  if (key === "delete") { deleteSelection(); return; }
  const mode = tools.find(item => item.key.toLowerCase() === key);
  if (mode && !command) chooseTool(mode.id);
});
window.addEventListener("keyup", event => { if (event.code === "Space") viewport.pan(false); });
window.addEventListener("blur", () => viewport.pan(false));

for (const item of document.querySelectorAll<HTMLElement>(".splitter")) {
  const side = item.dataset.resize as "left" | "right";
  const apply = (part: number) => {
    const value = Math.round(Math.max(172, Math.min(440, window.innerWidth * .44, part)));
    document.documentElement.style.setProperty(`--${side}`, `${value}px`);
    storePreference(`panel-${side}`, `${value}`);
    viewport.schedule(false);
    scheduleTrial();
  };
  const initial = Number(savedPreference(`panel-${side}`)); if (initial) apply(initial);
  item.addEventListener("pointerdown", event => item.setPointerCapture(event.pointerId));
  item.addEventListener("pointermove", event => { if (item.hasPointerCapture(event.pointerId)) apply(side === "left" ? event.clientX : window.innerWidth - event.clientX); });
  item.addEventListener("keydown", event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const before = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--${side}`));
    apply(before + (event.key === "ArrowLeft" ? -12 : 12) * (side === "left" ? 1 : -1));
  });
}

switchPage("paint"); refresh(); viewport.fit();
if (!host) status("请用桌面程序打开本地素材和 Unity 联动", true);
