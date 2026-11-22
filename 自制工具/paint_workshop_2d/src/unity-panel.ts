import { renderExport } from "./paint-core";
import type { PaintDocument } from "./paint-core";
import { control, pngBlob } from "./host-types";
import type { UnityCandidate, UnityState, UnityTarget, WorkshopHost } from "./host-types";

interface Connection {
  host: WorkshopHost | undefined;
  document(): PaintDocument;
  lookup(id: string): CanvasImageSource | undefined;
  isTrial(): boolean;
  dependencies(): string[];
  freezeSources(path: string): Promise<void>;
  confirmSources(): void;
  linked(target: UnityTarget, projectPath: string): void;
  status(message: string, error?: boolean): void;
}

function errorMessage(error: unknown) { return error instanceof Error ? error.message : String(error); }

export function mountUnityPanel(binding: Connection) {
  const unity = binding.host?.unity;
  const targetInput = control<HTMLSelectElement>("unity-target");
  const auto = control<HTMLInputElement>("auto-preview");
  const image = control<HTMLImageElement>("game-image");
  const empty = control("game-empty");
  const frameLabel = control("game-frame-status");
  const frameWidth = control<HTMLSelectElement>("frame-width");
  const frameRate = control<HTMLSelectElement>("frame-rate");
  let state: UnityState | null = null;
  let projectPath = "", targetId = "", linked = false, frozen = false, busy = false;
  let targets: UnityTarget[] = [];
  let frameId = 0, frameAt = 0, frameSize = "", frameSource = "", url: string | undefined;
  let receivedAt = 0, lastFailure = "", nextStateAt = 0, polling = false, runningPreview = false;
  let oldSession = "", lastVersion = 0, previewPending = false, previewTimer = 0, stagedTarget = "";
  let explicitNextFrame = false;
  const selected = () => targets.find(target => target.target === targetId);

  function show() {
    const target = selected();
    const ready = Boolean(state?.play && state.session && !state.paused);
    const applying = busy || runningPreview;
    const buttons = {
      "connect-unity": !unity || busy || linked,
      "disconnect-unity": !linked || applying,
      "refresh-unity-targets": !ready || applying,
      "apply-preview": !ready || !target || Boolean(target?.readOnly) || applying,
      "cancel-preview": !stagedTarget || !ready || applying,
      "commit-png": !ready || !target || Boolean(target?.readOnly) || applying,
      "pause-frames": !linked,
      "single-frame": !ready,
    };
    for (const [id, disabled] of Object.entries(buttons)) control<HTMLButtonElement>(id).disabled = disabled;
    auto.disabled = buttons["apply-preview"];
    targetInput.disabled = applying || targets.length === 0;
    control("pause-frames").textContent = frozen ? "继续显示" : "暂停显示";
    control("unity-target-detail").textContent = !target ? "" : `${target.path}\n${target.width} × ${target.height} px · ${target.uses} 处引用`;
    control("commit-target").textContent = target ? `目标 ${target.path}` : "选择当前场景正在使用的 PNG";
    const responsive = Date.now() - receivedAt < 1500;
    const liveDisplay = ready && responsive;
    const label = control("unity-state");
    label.textContent = !linked ? "未连接" : lastFailure || (!responsive ? "等待 Unity 响应" : state?.status ?? "等待 Play");
    label.dataset.state = lastFailure ? "error" : liveDisplay ? "live" : "idle";
    control("unity-scene").textContent = state?.scene || "";

    let frameText = "无实况画面";
    if (url) {
      const old = !liveDisplay || Date.now() - frameAt > 1500 || (state?.frame?.ageMs ?? 0) > 1500;
      const source = /camera/i.test(frameSource) ? "相机回传" : "Game 视图回传";
      frameText = `${frozen ? "已暂停显示" : old ? "上次画面" : "实时"} · ${source} · ${frameSize}`;
      if (state?.frame?.ageMs != null && !old && !frozen) frameText += ` · ${Math.round(state.frame.ageMs)} ms`;
    }
    frameLabel.textContent = frameText;
  }

  function replaceTargets(values: UnityTarget[]) {
    const old = targetId || binding.document().unity?.guid;
    targets = values;
    targetId = targets.some(item => item.target === old) ? old! : "";
    targetInput.replaceChildren(new Option(values.length ? "选择场景素材" : "当前场景没有可用素材", ""));
    for (const item of targets) targetInput.append(new Option(item.name, item.target));
    targetInput.value = targetId;
    show();
  }

  function syncState(next: UnityState) {
    state = next;
    projectPath = next.projectPath || next.project || projectPath;
    receivedAt = Date.now();
    if (oldSession === next.session) return false;
    oldSession = next.session;
    stagedTarget = "";
    previewPending = false;
    frameId = 0;
    frameAt = 0;
    return true;
  }

  async function poll() {
    if (!unity || !linked || polling) return;
    polling = true;
    try {
      const now = Date.now();
      if (now > nextStateAt) {
        const next = await unity.state();
        if (!linked) return;
        lastFailure = "";
        const changed = syncState(next);
        nextStateAt = now + 650;
        if (changed) replaceTargets(next.play && next.session ? (await unity.targets()).targets : []);
      }
      if (state?.play && state.session && !state.paused && (explicitNextFrame || binding.isTrial() && !frozen)) {
        const next = await unity.frame({ after: frameId, width: Number(frameWidth.value), fps: Number(frameRate.value) });
        if (next && linked) {
          frameId = next.id || next.frame;
          frameAt = Date.now();
          frameSize = `${next.width} × ${next.height}`;
          frameSource = next.source || "";
          explicitNextFrame = false;
          const previous = url;
          url = URL.createObjectURL(pngBlob(next.bytes));
          image.src = url;
          image.hidden = false;
          empty.hidden = true;
          if (previous) URL.revokeObjectURL(previous);
        }
      }
    } catch (error) {
      lastFailure = errorMessage(error);
      nextStateAt = Date.now() + 900;
      frameAt = 0;
    } finally { polling = false; show(); }
  }

  function message(target: string) {
    if (!state?.sceneId || !state.session) throw new Error("请重新连接当前 Unity Play 场景");
    lastVersion = Math.max(lastVersion + 1, Date.now());
    return { sceneId: state.sceneId, session: state.session, target, version: lastVersion };
  }

  async function makeCandidate(target: UnityTarget): Promise<UnityCandidate> {
    const scope = message(target.target);
    const doc = binding.document();
    if (doc.output.crop) throw new Error("当前工程启用了透明边裁切。取消裁切后可应用到此固定尺寸游戏素材。");
    binding.confirmSources();
    const exported = renderExport(doc, binding.lookup, false);
    const { width, height } = exported;
    if (width !== target.width || height !== target.height) {
      throw new Error(`当前画布为 ${width} × ${height} px，目标为 ${target.width} × ${target.height} px。调整画布或改选目标后重试。`);
    }
    const rootX = exported.root.x / width;
    const rootY = exported.root.y / height;
    if (Math.abs(rootX - (target.rootX ?? .5)) > .0001 || Math.abs(rootY - (target.rootY ?? .5)) > .0001) {
      throw new Error("当前导出根点与游戏目标不一致。请按目标根点对齐后重试。");
    }
    const blob = await new Promise<Blob>((resolve, reject) => exported.canvas.toBlob(value => value ? resolve(value) : reject(new Error("PNG 编码失败")), "image/png"));
    if (state?.session !== scope.session || state?.sceneId !== scope.sceneId) throw new Error("Unity 场景已变更，请重新选择目标");
    return { ...scope, width, height, rootX, rootY, expectedSha256: target.sha256,
      sourcePaths: binding.dependencies(), bytes: new Uint8Array(await blob.arrayBuffer()) };
  }

  async function preview() {
    if (!unity || runningPreview || busy) return;
    const target = selected();
    if (!target || target.readOnly) return;
    runningPreview = true;
    previewPending = false;
    show();
    try {
      const candidate = await makeCandidate(target);
      const receipt = await unity.preview(candidate);
      if (state?.session !== candidate.session || targetId !== candidate.target) return;
      stagedTarget = target.target;
      binding.linked(target, projectPath);
      binding.status(receipt.status || `临时预览已应用到 ${target.uses} 处`);
    } catch (error) { binding.status(errorMessage(error), true); }
    finally { runningPreview = false; show(); if (previewPending) schedulePreview(); }
  }

  function schedulePreview() {
    if (!auto.checked || !state?.play || !selected()) return;
    previewPending = true;
    window.clearTimeout(previewTimer);
    previewTimer = window.setTimeout(() => void preview(), 260);
  }

  async function cancel() {
    window.clearTimeout(previewTimer);
    previewPending = false;
    if (!unity || !stagedTarget || !state?.play) return;
    await unity.cancel(message(stagedTarget));
    stagedTarget = "";
    show();
  }

  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    show();
    try { await action(); }
    catch (error) { binding.status(errorMessage(error), true); }
    finally { busy = false; show(); }
  }

  control("connect-unity").onclick = () => void run(async () => {
    if (!unity) return;
    const next = await unity.connect();
    if (!next) return;
    linked = true;
    lastFailure = "";
    syncState(next);
    if (next.play && next.session) replaceTargets((await unity.targets()).targets);
    binding.status("已连接 Unity");
  });
  control("refresh-unity-targets").onclick = () => void run(async () => { if (unity) replaceTargets((await unity.targets()).targets); });
  control("disconnect-unity").onclick = () => void run(async () => {
    if (!unity) return;
    window.clearTimeout(previewTimer);
    previewPending = false;
    await unity.disconnect();
    linked = false;
    state = null;
    oldSession = "";
    frameAt = 0;
    frameId = 0;
    replaceTargets([]);
    binding.status("已断开 Unity");
  });
  targetInput.onchange = () => {
    const next = targetInput.value;
    void run(async () => { await cancel(); targetId = next; targetInput.value = next; });
  };
  control("apply-preview").onclick = () => void preview();
  control("cancel-preview").onclick = () => void run(async () => { await cancel(); binding.status("已恢复游戏中的正式素材"); });
  control("commit-png").onclick = () => void run(async () => {
    const target = selected();
    if (!unity || !target || target.readOnly || !window.confirm(`正式应用到 ${target.path}？`)) return;
    await binding.freezeSources(target.path);
    const receipt = await unity.commit(await makeCandidate(target));
    stagedTarget = "";
    binding.linked({ ...target, sha256: receipt.sha256 || target.sha256 }, projectPath);
    binding.status(receipt.status || "已应用到游戏 PNG");
    replaceTargets((await unity.targets()).targets);
  });
  control("pause-frames").onclick = () => { frozen = !frozen; show(); };
  control("single-frame").onclick = () => { explicitNextFrame = true; frameId = 0; void poll(); };
  frameWidth.onchange = frameRate.onchange = () => { frameId = 0; explicitNextFrame = true; void poll(); };
  setInterval(() => { if (linked) void poll(); }, 120);
  window.addEventListener("beforeunload", () => { if (linked) void unity?.disconnect().catch(() => undefined); });
  show();
  return { schedulePreview, show };
}
