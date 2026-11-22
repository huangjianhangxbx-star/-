import { control, pngBlob } from "./host-types";
import type { AssetFolder, AssetRecord, WorkshopHost } from "./host-types";
import type { PaintDocument, PaintSource } from "./paint-core";

interface LibraryControls {
  host: WorkshopHost | undefined;
  document(): PaintDocument;
  change(mutation: () => void): void;
  draw(): void;
  arm(source: PaintSource): void;
  trial(source: PaintSource): void;
  status(message: string, error?: boolean): void;
}

export const pathKey = (path: string) => path.replace(/\\/g, "/").toLowerCase();
const leaf = (path: string) => path.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) || path;
const group = (relative: string) => relative.replace(/\\/g, "/").split("/").slice(0, -1).join("/");
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function mountAssetLibrary(binding: LibraryControls) {
  const { host } = binding;
  const folders = new Map<string, AssetFolder>();
  const pixels = new Map<string, ImageBitmap>();
  const loading = new Map<string, Promise<void>>();
  const fingerprints = new Map<string, string>();
  const broken = new Map<string, string>();
  const thumbnailUrls = new Map<string, string>();
  const staleThumbnails = new Set<string>();
  const gallery = control("assets");
  const detail = control("asset-detail");
  const search = control<HTMLInputElement>("asset-search");
  const category = control<HTMLSelectElement>("asset-category");
  const more = control<HTMLButtonElement>("more-assets");
  let revealed = 160, currentRoot = "", selected = "", relinkId = "";
  const roots = () => Array.from(folders.values());
  const records = () => roots().flatMap(folder => folder.records.map(record => ({ folder, record })));
  const recordAt = (path: string) => records().find(({ record }) => pathKey(record.path) === pathKey(path));

  function button(label: string, action: () => void) {
    const result = document.createElement("button");
    result.type = "button"; result.textContent = label; result.onclick = action;
    return result;
  }

  async function decode(source: PaintSource): Promise<void> {
    if (!host) return;
    const path = source.basePath || source.path;
    const key = pathKey(path);
    if (loading.has(key)) return loading.get(key);
    const file = recordAt(path);
    const job = (async () => {
      try {
        const content = file ? await host.readAsset(file.folder.root, file.record.relative) : await host.readExternalPng(path);
        if (fingerprints.get(key) === content.revision && pixels.has(key)) { broken.delete(key); return; }
        const next = await createImageBitmap(pngBlob(content.bytes));
        const old = pixels.get(key);
        if ((source.width !== next.width || source.height !== next.height) && old) {
          next.close();
          throw new Error("外部 PNG 尺寸已变更，保留此前预览。可从工程中重新关联。" );
        }
        fingerprints.set(key, content.revision);
        pixels.set(key, next);
        old?.close();
        broken.delete(key);
        binding.draw();
      } catch (error) { broken.set(key, message(error)); }
      finally { renderDetail(); }
    })().finally(() => loading.delete(key));
    loading.set(key, job);
    return job;
  }

  function lookup(id: string): CanvasImageSource | undefined {
    const source = binding.document().sources.find(item => item.id === id);
    return source ? pixels.get(pathKey(source.basePath || source.path)) : undefined;
  }

  async function use(folder: AssetFolder, record: AssetRecord, mode: "arm" | "trial" | "relink") {
    if (!host) return;
    try {
      const incoming = await host.readAsset(folder.root, record.relative);
      const doc = binding.document();
      let source = doc.sources.find(item => pathKey(item.path) === pathKey(record.path));
      if (mode === "relink") {
        const original = doc.sources.find(item => item.id === relinkId);
        if (!original) throw new Error("原工程素材已移除");
        if (incoming.width !== original.width || incoming.height !== original.height) throw new Error("重新关联的 PNG 需要与原素材尺寸相同");
        binding.change(() => { original.path = record.path; original.name = record.name; original.basePath = undefined; original.fingerprint = incoming.revision; });
        source = original;
        relinkId = "";
      } else if (!source) {
        source = { id: record.id, name: record.name, path: record.path, width: incoming.width, height: incoming.height,
          root: { x: incoming.width / 2, y: incoming.height / 2 }, fingerprint: incoming.revision, category: group(record.relative) };
        const added = source;
        binding.change(() => doc.sources.push(added));
      }
      await decode(source);
      if (!lookup(source.id)) throw new Error(broken.get(pathKey(source.basePath || source.path)) || "无法读取素材");
      if (mode === "arm") binding.arm(source);
      if (mode === "trial") binding.trial(source);
      if (mode === "relink") binding.status(`已重新关联 ${source.name}`);
      renderDetail();
    } catch (error) { binding.status(message(error), true); }
  }

  function renderDetail() {
    detail.replaceChildren();
    const entry = records().find(({ record }) => record.id === selected);
    detail.hidden = !entry;
    if (!entry) return;
    const { record, folder } = entry;
    const title = document.createElement("strong");
    title.textContent = record.name;
    const path = document.createElement("small");
    path.className = "wrap";
    path.title = record.path;
    const source = binding.document().sources.find(item => pathKey(item.path) === pathKey(record.path));
    const availability = broken.get(pathKey(source?.basePath || record.path));
    path.textContent = availability || record.relative;
    if (availability) path.dataset.error = "true";
    const dimensions = document.createElement("small");
    dimensions.textContent = source ? `${source.width} × ${source.height} px${source.basePath ? " · 已固定源版本" : ""}` : "PNG";
    detail.append(title, path, dimensions);
    const actions = document.createElement("div");
    actions.className = "button-row";
    actions.append(button("设为画笔", () => void use(folder, record, "arm")),
      button("放入试摆", () => void use(folder, record, "trial")),
      button("打开源图", () => void host?.openAsset(folder.root, record.relative).catch(error => binding.status(message(error), true))),
      button("查看目录", () => void host?.revealAsset(folder.root, record.relative).catch(error => binding.status(message(error), true))));
    if (relinkId) actions.append(button("关联为替换文件", () => void use(folder, record, "relink")));
    detail.append(actions);
    if (source) {
      const row = document.createElement("div");
      row.className = "field";
      const label = document.createElement("span");
      label.textContent = "母素材根点";
      const pair = document.createElement("div");
      pair.className = "form-pair";
      for (const axis of ["x", "y"] as const) {
        const input = document.createElement("input");
        input.type = "number"; input.min = "0"; input.max = `${axis === "x" ? source.width : source.height}`;
        input.value = `${source.root[axis]}`; input.setAttribute("aria-label", `母素材根点 ${axis.toUpperCase()} px`);
        input.onchange = () => { if (Number.isFinite(input.valueAsNumber)) binding.change(() => { source.root[axis] = Math.min(Number(input.max), Math.max(0, input.valueAsNumber)); }); };
        pair.append(input);
      }
      row.append(label, pair);
      detail.append(row);
    }
  }

  const thumbs = new IntersectionObserver(entries => {
    for (const view of entries) {
      if (!view.isIntersecting) continue;
      thumbs.unobserve(view.target);
      const node = view.target as HTMLElement;
      const entry = records().find(({ record }) => record.id === node.dataset.thumb);
      if (host && entry) {
        const { folder, record } = entry;
        const existing = thumbnailUrls.get(record.id);
        if (existing) {
          placeImage(node, existing);
          if (!staleThumbnails.has(record.id)) continue;
        }
        void host.readAsset(folder.root, record.relative, { thumbnail: true }).then(info => {
          if (!node.isConnected) return;
          const url = URL.createObjectURL(pngBlob(info.bytes));
          if (existing) URL.revokeObjectURL(existing);
          thumbnailUrls.set(record.id, url);
          staleThumbnails.delete(record.id);
          placeImage(node, url);
        }).catch(() => { if (node.isConnected && !existing) { node.textContent = "缺失"; node.classList.add("missing"); } });
      }
    }
  }, { root: gallery, rootMargin: "50px" });

  function placeImage(node: HTMLElement, url: string) {
    const image = document.createElement("img");
    image.alt = "";
    image.src = url;
    node.replaceChildren(image);
  }

  function render() {
    thumbs.disconnect();
    const visible = records().filter(({ folder, record }) => (!currentRoot || folder.root === currentRoot) &&
      (!category.value || group(record.relative) === category.value) &&
      `${record.name}/${record.relative}`.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()));
    gallery.replaceChildren();
    for (const { folder, record } of visible.slice(0, revealed)) {
      const card = button("", () => { selected = record.id; for (const item of gallery.querySelectorAll<HTMLButtonElement>(".asset")) item.setAttribute("aria-pressed", String(item.dataset.id === selected)); renderDetail(); });
      card.className = "asset";
      card.dataset.id = record.id;
      card.title = record.relative;
      card.setAttribute("aria-pressed", String(selected === record.id));
      card.ondblclick = () => void use(folder, record, relinkId ? "relink" : "arm");
      const thumb = document.createElement("span");
      thumb.className = "thumb"; thumb.dataset.thumb = record.id;
      const name = document.createElement("span");
      name.textContent = record.name;
      card.append(thumb, name);
      gallery.append(card);
      thumbs.observe(thumb);
    }
    if (!visible.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = folders.size ? "未找到匹配的 PNG" : "关联本地 PNG 目录后选择素材";
      gallery.append(empty);
    }
    more.hidden = visible.length <= revealed;
    renderDetail();
  }

  function renderFolders() {
    const list = control("folder-list");
    list.replaceChildren();
    const all = button("全部", () => { currentRoot = ""; renderFolders(); });
    all.setAttribute("aria-pressed", String(!currentRoot));
    if (folders.size) list.append(all);
    for (const folder of roots()) {
      const tab = button(leaf(folder.root), () => { currentRoot = folder.root; renderFolders(); });
      tab.setAttribute("aria-pressed", String(currentRoot === folder.root)); tab.title = folder.root;
      list.append(tab);
    }
    const before = category.value;
    category.replaceChildren(new Option("全部目录", ""));
    const groups = new Set(records().filter(({ folder }) => !currentRoot || folder.root === currentRoot).map(({ record }) => group(record.relative)).filter(Boolean));
    for (const label of [...groups].sort()) category.append(new Option(label, label));
    if (groups.has(before)) category.value = before;
    control("unlink-folder").hidden = !currentRoot;
    render();
  }

  async function loadDocument() {
    if (!host) return;
    relinkId = "";
    folders.clear();
    currentRoot = "";
    selected = "";
    for (const url of thumbnailUrls.values()) URL.revokeObjectURL(url);
    thumbnailUrls.clear();
    staleThumbnails.clear();
    const project = binding.document();
    await Promise.allSettled(project.libraryRoots.map(async path => {
      const folder = await host.scanAssetFolder(path);
      if (binding.document() === project) folders.set(pathKey(folder.root), folder);
    }));
    renderFolders();
    await Promise.all(project.sources.map(decode));
    binding.draw();
  }

  control("add-folder").onclick = async () => {
    if (!host) return;
    try {
      const folder = await host.chooseAssetFolder();
      if (!folder) return;
      folders.set(pathKey(folder.root), folder);
      const project = binding.document();
      if (!project.libraryRoots.some(path => pathKey(path) === pathKey(folder.root))) binding.change(() => project.libraryRoots.push(folder.root));
      currentRoot = folder.root;
      renderFolders();
      if (!folder.records.length) binding.status("此目录没有 PNG");
    } catch (error) { binding.status(message(error), true); }
  };
  control("unlink-folder").onclick = () => {
    const remove = pathKey(currentRoot), doc = binding.document();
    if (doc.sources.some(item => pathKey(item.path).startsWith(`${remove}/`))) { binding.status("该目录有工程素材引用。先重新关联相关素材。", true); return; }
    binding.change(() => { doc.libraryRoots = doc.libraryRoots.filter(path => pathKey(path) !== remove); });
    folders.delete(remove); currentRoot = ""; renderFolders();
  };
  search.oninput = category.onchange = () => { revealed = 160; render(); };
  more.onclick = () => { revealed += 160; render(); };
  host?.onAssetChanged(({ root, relative }) => {
    const folder = folders.get(pathKey(root));
    if (!folder) return;
    const changed = folder.records.find(record => pathKey(record.relative) === pathKey(relative));
    if (changed) {
      staleThumbnails.add(changed.id);
      for (const source of binding.document().sources.filter(item => !item.basePath && pathKey(item.path) === pathKey(changed.path))) void decode(source);
      render();
    } else if (host) void host.scanAssetFolder(root).then(current => { folders.set(pathKey(root), current); renderFolders(); }).catch(() => undefined);
  });

  async function freezeSources(path: string) {
    if (!host) return;
    const relative = pathKey(path);
    const inputs = binding.document().sources.filter(source => !source.basePath &&
      (pathKey(source.path) === relative || pathKey(source.path).endsWith(`/${relative}`)));
    for (const source of inputs) {
      const origin = recordAt(source.path);
      if (!origin) throw new Error(`从素材库关联 ${source.name} 的目录以保留编辑基底`);
      const pinned = await host.pinAsset(origin.folder.root, origin.record.relative);
      if (pinned.width !== source.width || pinned.height !== source.height) throw new Error("当前正式素材尺寸已变更，请保留为独立变体");
      binding.change(() => { source.basePath = pinned.path; source.fingerprint = pinned.revision; });
      await decode(source);
      if (!lookup(source.id)) throw new Error("无法读取已固定的编辑基底");
    }
  }

  renderFolders();
  return { lookup, renderDetail, loadDocument, freezeSources, relink(sourceId: string) {
    relinkId = sourceId;
    search.focus();
    renderDetail();
    binding.status("选择正确的 PNG，再点「关联为替换文件」");
  } };
}
