import type { PaintDocument } from "./paint-core";

export interface AssetRecord { id: string; relative: string; name: string; path: string }
export interface AssetFolder { root: string; records: AssetRecord[] }
export interface AssetPixels { bytes: Uint8Array; revision: string; width: number; height: number }
export interface Workspace { path: string; document: PaintDocument; revision: string }
export interface UnityTarget {
  target: string;
  path: string;
  name: string;
  width: number;
  height: number;
  rootX?: number;
  rootY?: number;
  sha256: string;
  uses: number;
  cellSize?: number;
  layout?: string;
  readOnly?: boolean;
}

export interface UnityState {
  ok: boolean;
  protocol: number;
  session: string;
  sceneId: string;
  scene: string;
  play: boolean;
  paused: boolean;
  status: string;
  projectPath?: string;
  project?: string;
  frame?: { id: number; width: number; height: number; capturedAt: number | string; ageMs: number; source: string };
}

export interface UnityFrame { bytes: Uint8Array; id: number; frame: number; width: number; height: number; capturedAt: number | string; source: string }
export interface UnityMessage { sceneId: string; session: string; target: string; version: number }
export interface UnityCandidate extends UnityMessage {
  bytes: Uint8Array;
  width: number;
  height: number;
  rootX?: number;
  rootY?: number;
  expectedSha256?: string;
  sourcePaths?: string[];
}

export interface WorkshopHost {
  chooseAssetFolder(): Promise<AssetFolder | null>;
  scanAssetFolder(root: string): Promise<AssetFolder>;
  readAsset(root: string, relative: string, options?: { thumbnail?: boolean }): Promise<AssetPixels>;
  readExternalPng(path: string): Promise<AssetPixels>;
  pinAsset(root: string, relative: string): Promise<Omit<AssetPixels, "bytes"> & { path: string }>;
  openAsset(root: string, relative: string): Promise<void>;
  revealAsset(root: string, relative: string): Promise<void>;
  onAssetChanged(callback: (event: { root: string; relative: string }) => void): () => void;
  openWorkspace(): Promise<Workspace | null>;
  openExample(): Promise<Workspace>;
  saveWorkspace(input: { path?: string; document: PaintDocument; expectedRevision?: string; suggestedName?: string }): Promise<Workspace | null>;
  readWorkspace(path: string): Promise<Workspace>;
  recentWorkspaces(): Promise<Array<{ path: string; title: string }>>;
  exportPng(input: { path?: string; bytes: Uint8Array; expectedRevision?: string; sourcePaths: string[]; suggestedName?: string }): Promise<{ path: string; revision: string } | null>;
  unity: {
    connect(input?: { projectPath?: string }): Promise<UnityState | (UnityState & { projectPath: string }) | null>;
    state(): Promise<UnityState>;
    targets(): Promise<{ targets: UnityTarget[] }>;
    frame(after?: number | { after?: number; width: number; fps: number }): Promise<UnityFrame | null>;
    preview(input: UnityCandidate): Promise<{ status?: string; uses?: number }>;
    cancel(input: UnityMessage): Promise<{ status?: string }>;
    commit(input: UnityCandidate): Promise<{ status?: string; sha256?: string }>;
    disconnect(): Promise<void>;
  };
}

declare global { interface Window { workshop?: WorkshopHost } }

export function control<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`找不到界面控件 ${id}`);
  return element as T;
}

export function pngBlob(bytes: Uint8Array): Blob {
  return new Blob([new Uint8Array(bytes).buffer], { type: "image/png" });
}
