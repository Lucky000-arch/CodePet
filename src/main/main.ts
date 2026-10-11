import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  screen,
  Tray,
} from 'electron';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import chokidar from 'chokidar';
import {
  DEFAULT_SETTINGS,
  type FocusSession,
  type PetEvent,
  type Settings,
  type Snapshot,
  type TimerAction,
  type TimerState,
} from '../shared/contracts';
import { HermesProvider, LocalMockProvider, validateChatRequest } from './ai';
import { ApprovedCommandRunner, HermesRunner } from './hermes';
import { WindowsVoiceService } from './voice';
import { parseVoiceCommand, type VoiceCommandResult } from '../shared/voice';
import {
  applyTimerAction,
  createTimerState,
  normalizeTimerState,
  tickTimer,
} from './timer';

const DEV_ORIGIN = 'http://127.0.0.1:5173';
const IPC = {
  getSnapshot: 'codepet:get-snapshot',
  updateSettings: 'codepet:update-settings',
  selectFolder: 'codepet:select-folder',
  setMonitoring: 'codepet:set-monitoring',
  forgetProject: 'codepet:forget-project',
  timer: 'codepet:timer',
  chat: 'codepet:chat',
  runApprovedCommand: 'codepet:run-approved-command',
  clearData: 'codepet:clear-data',
  setExpanded: 'codepet:set-expanded',
  drag: 'codepet:drag',
  hide: 'codepet:hide',
  quit: 'codepet:quit',
  voiceCapabilities: 'codepet:voice-capabilities',
  voiceListen: 'codepet:voice-listen',
  voiceCancel: 'codepet:voice-cancel',
  voiceExecute: 'codepet:voice-execute',
  voiceSpeak: 'codepet:voice-speak',
  voiceStopSpeaking: 'codepet:voice-stop-speaking',
} as const;
const SNAPSHOT_EVENT = 'codepet:snapshot';
const PET_EVENT = 'codepet:event';
const DATA_FILE = 'codepet-state.json';
const BASE_COMPACT = { width: 280, height: 300 };
const BASE_EXPANDED = { width: 390, height: 650 };
const WINDOW_MARGIN = 16;
const HEARTBEAT_MS = 250;

function defaultHermesExecutablePath(): string {
  const localAppData = process.env.LOCALAPPDATA;
  if (process.platform !== 'win32' || !localAppData || !isAbsolute(localAppData)) return '';
  return join(localAppData, 'hermes', 'bin', 'hermes.exe');
}

function validHermesExecutablePath(value: unknown): string | null {
  if (value === '') return '';
  if (typeof value !== 'string' || value.length > 520 || value.includes('\0') || !isAbsolute(value)) return null;
  return value;
}

type ChokidarWatcher = {
  on(event: string, callback: (...args: unknown[]) => void): ChokidarWatcher;
  close(): Promise<void>;
};
interface PersistedData {
  version: number;
  settings: Settings;
  timer: TimerState;
  history: FocusSession[];
  folder: string | null;
  position: { x: number; y: number } | null;
}

interface DragState {
  active: boolean;
  offsetX: number;
  offsetY: number;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function validSettings(input: unknown): Settings {
  const source = (input && typeof input === 'object' ? input : {}) as Partial<Settings>;
  const value: Settings = { ...DEFAULT_SETTINGS };
  if (typeof source.size === 'number' && Number.isFinite(source.size)) value.size = clampNumber(source.size, 0.5, 1.5);
  if (typeof source.opacity === 'number' && Number.isFinite(source.opacity)) value.opacity = clampNumber(source.opacity, 0.25, 1);
  if (typeof source.alwaysOnTop === 'boolean') value.alwaysOnTop = source.alwaysOnTop;
  if (typeof source.quiet === 'boolean') value.quiet = source.quiet;
  if (typeof source.mute === 'boolean') value.mute = source.mute;
  if (typeof source.reducedMotion === 'boolean') value.reducedMotion = source.reducedMotion;
  if (source.personality === 'gentle' || source.personality === 'playful' || source.personality === 'focused') value.personality = source.personality;
  if (source.frequency === 'low' || source.frequency === 'normal' || source.frequency === 'off') value.frequency = source.frequency;
  if (typeof source.focusMinutes === 'number' && Number.isFinite(source.focusMinutes)) value.focusMinutes = clampNumber(Math.round(source.focusMinutes), 1, 180);
  if (typeof source.breakMinutes === 'number' && Number.isFinite(source.breakMinutes)) value.breakMinutes = clampNumber(Math.round(source.breakMinutes), 1, 120);
  if (typeof source.notifications === 'boolean') value.notifications = source.notifications;
  if (typeof source.rememberProject === 'boolean') value.rememberProject = source.rememberProject;
  if (typeof source.celebrateCommits === 'boolean') value.celebrateCommits = source.celebrateCommits;
  if (source.character === 'noir' || source.character === 'tilly') value.character = source.character;
  if (typeof source.voiceEnabled === 'boolean') value.voiceEnabled = source.voiceEnabled;
  if (typeof source.spokenReplies === 'boolean') value.spokenReplies = source.spokenReplies;
  if (typeof source.hermesEnabled === 'boolean') value.hermesEnabled = source.hermesEnabled;
  const hermesPath = validHermesExecutablePath(source.hermesExecutablePath);
  if (hermesPath !== null) value.hermesExecutablePath = hermesPath;
  if (typeof source.hermesTimeoutMs === 'number' && Number.isFinite(source.hermesTimeoutMs)) {
    value.hermesTimeoutMs = clampNumber(Math.round(source.hermesTimeoutMs), 5_000, 120_000);
  }
  return value;
}

function validateSettingsPatch(input: unknown): Partial<Settings> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Settings patch must be an object');
  const patch = input as Record<string, unknown>;
  const allowed = new Set(Object.keys(DEFAULT_SETTINGS));
  for (const key of Object.keys(patch)) if (!allowed.has(key)) throw new Error(`Unknown setting: ${key}`);
  const numberInRange = (key: string, min: number, max: number, integer = false) => {
    const value = patch[key];
    if (value === undefined) return;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      throw new Error(`Invalid setting: ${key}`);
    }
  };
  numberInRange('size', 0.5, 1.5);
  numberInRange('opacity', 0.25, 1);
  numberInRange('focusMinutes', 1, 180, true);
  numberInRange('breakMinutes', 1, 120, true);
  numberInRange('hermesTimeoutMs', 5_000, 120_000, true);
  for (const key of ['alwaysOnTop', 'quiet', 'mute', 'reducedMotion', 'notifications', 'rememberProject', 'celebrateCommits', 'voiceEnabled', 'spokenReplies']) {
    if (patch[key] !== undefined && typeof patch[key] !== 'boolean') throw new Error(`Invalid setting: ${key}`);
  }
  if (patch.hermesEnabled !== undefined && typeof patch.hermesEnabled !== 'boolean') throw new Error('Invalid setting: hermesEnabled');
  if (patch.hermesExecutablePath !== undefined && validHermesExecutablePath(patch.hermesExecutablePath) === null) {
    throw new Error('Invalid setting: hermesExecutablePath');
  }
  if (patch.personality !== undefined && !['gentle', 'playful', 'focused'].includes(String(patch.personality))) throw new Error('Invalid setting: personality');
  if (patch.frequency !== undefined && !['low', 'normal', 'off'].includes(String(patch.frequency))) throw new Error('Invalid setting: frequency');
  if (patch.character !== undefined && patch.character !== 'noir' && patch.character !== 'tilly') throw new Error('Invalid setting: character');
  return patch as Partial<Settings>;
}

function validHistory(input: unknown): FocusSession[] {
  if (!Array.isArray(input)) return [];
  return input.filter((item): item is FocusSession => {
    if (!item || typeof item !== 'object') return false;
    const candidate = item as Partial<FocusSession>;
    return typeof candidate.id === 'string' && candidate.id.length > 0
      && typeof candidate.completedAt === 'number' && Number.isFinite(candidate.completedAt)
      && typeof candidate.durationMs === 'number' && Number.isFinite(candidate.durationMs) && candidate.durationMs > 0;
  }).slice(-100);
}

function validFolder(input: unknown): string | null {
  if (typeof input !== 'string' || input.length === 0) return null;
  const folder = resolve(normalize(input));
  try {
    return lstatSync(folder).isDirectory() && !lstatSync(folder).isSymbolicLink() ? folder : null;
  } catch {
    return null;
  }
}

function validPosition(input: unknown): { x: number; y: number } | null {
  if (!input || typeof input !== 'object') return null;
  const position = input as { x?: unknown; y?: unknown };
  return typeof position.x === 'number' && Number.isFinite(position.x)
    && typeof position.y === 'number' && Number.isFinite(position.y)
    ? { x: Math.round(position.x), y: Math.round(position.y) }
    : null;
}

function syncIdleTimerDuration(timer: TimerState, settings: Settings): TimerState {
  if (timer.status !== 'idle') return timer;
  const durationMs = timer.kind === 'focus' ? settings.focusMinutes * 60_000 : settings.breakMinutes * 60_000;
  return { ...timer, durationMs, remainingMs: durationMs, endsAt: null, startedAt: null };
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, checksum]);
}

function makeTrayIcon() {
  const width = 16;
  const height = 16;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const pixel = row + 1 + x * 4;
      const ear = (x < 5 && y < 5) || (x > 10 && y < 5);
      const face = x >= 3 && x <= 12 && y >= 3 && y <= 13;
      if (ear || face) {
        raw[pixel] = 31;
        raw[pixel + 1] = 35;
        raw[pixel + 2] = 45;
        raw[pixel + 3] = 255;
      } else {
        raw[pixel + 3] = 0;
      }
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return nativeImage.createFromBuffer(Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]));
}

function isIgnoredPath(filePath: string, root?: string): boolean {
  const ignored = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.next', 'out']);
  const candidate = root ? relative(root, filePath) : filePath;
  return candidate.replace(/[\\/]+/g, sep).split(sep).some((part) => ignored.has(part));
}

const execFilePromise = promisify(execFile);

class CodePetRuntime {
  private window: BrowserWindow | null = null;
  private tray: Tray | null = null;
  private expanded = false;
  private drag: DragState = { active: false, offsetX: 0, offsetY: 0 };
  private position: { x: number; y: number } | null = null;
  private dataPath = '';
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private storageError: string | null = null;
  private watcher: ChokidarWatcher | null = null;
  private watcherOperation = Promise.resolve();
  private changeDebounce: ReturnType<typeof setTimeout> | null = null;
  private gitPoll: ReturnType<typeof setInterval> | null = null;
  private gitBusy = false;
  private lastCommit: string | null = null;
  private state: Omit<Snapshot, 'storageError'> = {
    settings: { ...DEFAULT_SETTINGS, hermesExecutablePath: defaultHermesExecutablePath() },
    timer: createTimerState(),
    history: [],
    monitor: { folder: null, active: false, error: null },
  };
  private readonly localProvider = new LocalMockProvider();
  private readonly voice = new WindowsVoiceService();

  initialize(): void {
    this.dataPath = join(app.getPath('userData'), DATA_FILE);
    this.load();
    this.registerIpc();
    this.createWindow();
    this.createTray();
    this.startHeartbeat();
    screen.on('display-added', this.repositionForDisplayChange);
    screen.on('display-removed', this.repositionForDisplayChange);
    screen.on('display-metrics-changed', this.repositionForDisplayChange);
  }

  private load(): void {
    try {
      const raw = JSON.parse(readFileSync(this.dataPath, 'utf8')) as Partial<PersistedData>;
      this.state.settings = validSettings({
        hermesExecutablePath: defaultHermesExecutablePath(),
        ...(raw.settings && typeof raw.settings === 'object' ? raw.settings : {}),
      });
      // The requested artwork upgrade changes only the old default pet. Keep all
      // other preferences/history; later explicit character choices are retained.
      if (raw.version !== 2) this.state.settings.character = 'tilly';
      this.state.timer = syncIdleTimerDuration(normalizeTimerState(raw.timer, this.state.settings.focusMinutes * 60_000, this.state.settings.breakMinutes * 60_000), this.state.settings);
      this.state.history = validHistory(raw.history);
      this.state.monitor.folder = this.state.settings.rememberProject ? validFolder(raw.folder) : null;
      this.state.monitor.active = false;
      this.state.monitor.error = null;
      this.position = validPosition(raw.position);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.storageError = `Could not load saved data: ${String(error)}`;
    }
  }

  private persist(): void {
    if (!this.dataPath) return;
    const data: PersistedData = {
      version: 2,
      settings: clone(this.state.settings),
      timer: clone(this.state.timer),
      history: clone(this.state.history),
      folder: this.state.settings.rememberProject ? this.state.monitor.folder : null,
      position: this.position,
    };
    try {
      mkdirSync(dirname(this.dataPath), { recursive: true });
      const tempPath = `${this.dataPath}.${process.pid}.tmp`;
      writeFileSync(tempPath, JSON.stringify(data), 'utf8');
      try {
        renameSync(tempPath, this.dataPath);
      } catch {
        rmSync(this.dataPath, { force: true });
        renameSync(tempPath, this.dataPath);
      }
      this.storageError = null;
    } catch (error) {
      this.storageError = `Could not save data: ${String(error)}`;
    }
  }

  private snapshot(): Snapshot {
    return {
      settings: clone(this.state.settings),
      timer: clone(this.state.timer),
      history: clone(this.state.history),
      monitor: clone(this.state.monitor),
      storageError: this.storageError,
    };
  }

  private sendSnapshot(): void {
    if (this.window && !this.window.isDestroyed()) this.window.webContents.send(SNAPSHOT_EVENT, this.snapshot());
  }

  private sendEvent(event: PetEvent): void {
    if (this.window && !this.window.isDestroyed()) this.window.webContents.send(PET_EVENT, event);
  }

  private createWindow(): void {
    this.window = new BrowserWindow({
      ...this.metrics(),
      frame: false,
      transparent: true,
      resizable: false,
      show: false,
      skipTaskbar: true,
      alwaysOnTop: this.state.settings.alwaysOnTop,
      hasShadow: true,
      webPreferences: {
        preload: join(__dirname, '../preload/preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    this.window.setOpacity(this.state.settings.opacity);
    this.window.setAlwaysOnTop(this.state.settings.alwaysOnTop, 'floating');
    this.configureSecurity(this.window);
    this.window.on('closed', () => { this.window = null; });
    this.window.on('hide', () => this.stopVoice());
    this.window.webContents.on('render-process-gone', () => this.stopVoice());
    this.window.webContents.on('did-start-loading', () => this.stopVoice());
    this.window.once('ready-to-show', () => this.window?.showInactive());
    this.placeWindow();

    if (process.env.CODEPET_DEV === '1') {
      void this.window.loadURL(DEV_ORIGIN);
    } else {
      void this.window.loadFile(join(app.getAppPath(), 'dist', 'index.html'));
    }
  }

  private configureSecurity(window: BrowserWindow): void {
    const contents = window.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('will-navigate', (event, url) => {
      if (!this.isAllowedRendererURL(url)) event.preventDefault();
    });
    contents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (details, callback) => callback({ cancel: !this.isAllowedRendererURL(details.url) }),
    );
  }

  private isAllowedRendererURL(url: string): boolean {
    if (process.env.CODEPET_DEV !== '1') return url.startsWith('file://');
    try {
      const parsed = new URL(url);
      return (parsed.protocol === 'http:' || parsed.protocol === 'ws:')
        && parsed.hostname === '127.0.0.1' && parsed.port === '5173';
    } catch {
      return false;
    }
  }

  private metrics(): { width: number; height: number } {
    const base = this.expanded ? BASE_EXPANDED : BASE_COMPACT;
    const work = (this.window ? screen.getDisplayMatching(this.window.getBounds()) : screen.getPrimaryDisplay()).workArea;
    return {
      width: Math.min(work.width, Math.round(base.width * this.state.settings.size)),
      height: Math.min(work.height, Math.round(base.height * this.state.settings.size)),
    };
  }

  private placeWindow(): void {
    if (!this.window) return;
    const bounds = this.window.getBounds();
    const display = screen.getDisplayMatching(bounds);
    const work = display.workArea;
    let x = this.position?.x ?? work.x + work.width - bounds.width - WINDOW_MARGIN;
    let y = this.position?.y ?? work.y + work.height - bounds.height - WINDOW_MARGIN;
    x = clampNumber(Math.round(x), work.x, work.x + work.width - bounds.width);
    y = clampNumber(Math.round(y), work.y, work.y + work.height - bounds.height);
    this.position = { x, y };
    this.window.setPosition(x, y, false);
  }

  private repositionForDisplayChange = (): void => { this.placeWindow(); this.persist(); };

  private applyWindowSettings(): void {
    if (!this.window) return;
    const oldBounds = this.window.getBounds();
    const right = oldBounds.x + oldBounds.width;
    const bottom = oldBounds.y + oldBounds.height;
    const metrics = this.metrics();
    // Windows pins min/max bounds when resizable is false. Temporarily release
    // that constraint so collapsing the settings panel can actually shrink it.
    this.window.setResizable(true);
    try { this.window.setSize(metrics.width, metrics.height, false); }
    finally { this.window.setResizable(false); }
    const actual = this.window.getBounds(); // fractional DPI can round by one DIP
    this.position = { x: right - actual.width, y: bottom - actual.height };
    this.window.setOpacity(this.state.settings.opacity);
    this.window.setAlwaysOnTop(this.state.settings.alwaysOnTop, 'floating');
    this.placeWindow();
  }

  private createTray(): void {
    this.tray = new Tray(makeTrayIcon());
    this.tray.setToolTip('CodePet');
    this.updateTrayMenu();
    this.tray.on('click', () => {
      if (this.window?.isVisible()) this.window.hide();
      else this.window?.showInactive();
      this.updateTrayMenu();
    });
  }

  private updateTrayMenu(): void {
    if (!this.tray) return;
    this.tray.setContextMenu(Menu.buildFromTemplate([
      { label: this.window?.isVisible() ? 'Hide' : 'Show', click: () => { if (this.window?.isVisible()) this.window.hide(); else this.window?.showInactive(); this.updateTrayMenu(); } },
      { label: 'Settings', click: () => { this.window?.showInactive(); this.sendEvent({ type: 'open-settings' }); } },
      { type: 'separator' },
      { label: 'Exit', click: () => app.quit() },
    ]));
  }

  private startHeartbeat(): void {
    if (this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      const transition = tickTimer(this.state.timer);
      if (transition.state === this.state.timer) return;
      this.state.timer = transition.state;
      if (transition.completed) this.completeTimer(transition.completed);
      this.persist();
      this.sendSnapshot();
    }, HEARTBEAT_MS);
  }

  private completeTimer(kind: 'focus' | 'break'): void {
    if (kind === 'focus') {
      this.state.history = [...this.state.history, {
        id: randomUUID(),
        completedAt: Date.now(),
        durationMs: this.state.timer.durationMs,
      }].slice(-100);
    }
    this.sendEvent({ type: kind === 'focus' ? 'focus-complete' : 'break-complete' });
    if (this.state.settings.notifications && !this.state.settings.quiet && !this.state.settings.mute) {
      try {
        new Notification({
          title: kind === 'focus' ? 'Focus complete' : 'Break complete',
          body: kind === 'focus' ? 'Nice work. Time for a break.' : 'Break complete. Ready to focus?',
          silent: this.state.settings.mute,
        }).show();
      } catch {
        // Native notifications are optional and unavailable in some environments.
      }
    }
  }

  private senderIsTrusted(event: Electron.IpcMainInvokeEvent): boolean {
    if (!this.window || this.window.isDestroyed() || event.sender.id !== this.window.webContents.id
      || event.senderFrame !== this.window.webContents.mainFrame) return false;
    try {
      const url = event.senderFrame.url;
      return process.env.CODEPET_DEV === '1'
        ? new URL(url).origin === DEV_ORIGIN
        : resolve(fileURLToPath(url)) === resolve(join(app.getAppPath(), 'dist', 'index.html'));
    } catch { return false; }
  }

  private stopVoice(): void { this.voice.cancel(); this.voice.stopSpeaking(); }

  private hermesDirectory(): string {
    if (!this.state.settings.hermesEnabled) throw new Error('Enable Hermes in the Assistant settings first.');
    const folder = this.state.monitor.folder;
    if (!folder) throw new Error('Choose a project folder before using Hermes.');
    if (!this.state.settings.hermesExecutablePath) throw new Error('Set the Hermes executable path first.');
    return folder;
  }

  private hermesRunner(): HermesRunner {
    return new HermesRunner({
      executablePath: this.state.settings.hermesExecutablePath,
      approvedDirectories: [this.hermesDirectory()],
      timeoutMs: this.state.settings.hermesTimeoutMs,
    });
  }

  private async chat(input: unknown) {
    const request = validateChatRequest(input);
    if (!this.state.settings.hermesEnabled) return this.localProvider.chat(request);
    const folder = this.hermesDirectory();
    return new HermesProvider(this.hermesRunner(), folder).chat(request);
  }

  private async runApprovedCommand(input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid approved command request.');
    const candidate = input as { toolCall?: unknown; confirmed?: unknown };
    if (candidate.confirmed !== true) throw new Error('Explicit confirmation is required before running a project command.');
    const folder = this.hermesDirectory();
    return new ApprovedCommandRunner({
      approvedDirectories: [folder],
      timeoutMs: this.state.settings.hermesTimeoutMs,
    }).run(candidate.toolCall, folder);
  }

  private registerIpc(): void {
    const guarded = <T extends unknown[]>(channel: string, handler: (event: Electron.IpcMainInvokeEvent, ...args: T) => unknown) => {
      ipcMain.handle(channel, async (event, ...args) => {
        if (!this.senderIsTrusted(event)) throw new Error('Untrusted IPC sender');
        return handler(event, ...(args as T));
      });
    };
    guarded(IPC.getSnapshot, async () => this.snapshot());
    guarded(IPC.updateSettings, async (_event, patch: unknown) => this.updateSettings(patch));
    guarded(IPC.selectFolder, async () => this.selectFolder());
    guarded(IPC.setMonitoring, async (_event, enabled: unknown) => this.setMonitoring(enabled));
    guarded(IPC.forgetProject, async () => this.forgetProject());
    guarded(IPC.timer, async (_event, action: unknown) => this.timerAction(action));
    guarded(IPC.chat, async (_event, request: unknown) => this.chat(request));
    guarded(IPC.runApprovedCommand, async (_event, request: unknown) => this.runApprovedCommand(request));
    guarded(IPC.clearData, async () => this.clearData());
    guarded(IPC.setExpanded, async (_event, expanded: unknown) => { if (typeof expanded !== 'boolean') throw new Error('Invalid expanded state'); this.setExpanded(expanded); });
    guarded(IPC.drag, async (_event, action: unknown) => this.dragAction(action));
    guarded(IPC.hide, async () => { this.window?.hide(); this.updateTrayMenu(); });
    guarded(IPC.quit, async () => { app.quit(); });
    guarded(IPC.voiceCapabilities, async () => this.voice.capabilities());
    guarded(IPC.voiceListen, async (_event, request: unknown) => {
      if (!this.window?.isVisible() || !this.state.settings.voiceEnabled || this.state.settings.quiet) {
        throw new Error('Enable voice and turn off Quiet mode before explicitly starting the microphone.');
      }
      return this.voice.listen(request);
    });
    guarded(IPC.voiceCancel, async () => this.voice.cancel());
    guarded(IPC.voiceStopSpeaking, async () => this.voice.stopSpeaking());
    guarded(IPC.voiceSpeak, async (_event, text: unknown) => {
      const settings = this.state.settings;
      if (!this.window?.isVisible() || !settings.voiceEnabled || !settings.spokenReplies || settings.quiet || settings.mute) {
        throw new Error('Enable spoken replies and turn off Mute and Quiet mode to hear speech.');
      }
      if (typeof text !== 'string') throw new Error('Speech text must be a string.');
      await this.voice.speak(text);
    });
    guarded(IPC.voiceExecute, async (_event, text: unknown) => this.executeVoiceCommand(text));
  }

  private async updateSettings(input: unknown): Promise<Snapshot> {
    const patch = validateSettingsPatch(input);
    this.state.settings = validSettings({ ...this.state.settings, ...patch });
    // Offline restoration belongs only in load(); a mute/voice/size preference
    // change must not unexpectedly pause an active focus session.
    this.state.timer = syncIdleTimerDuration(this.state.timer, this.state.settings);
    if (!this.state.settings.voiceEnabled || this.state.settings.quiet) this.stopVoice();
    else if (!this.state.settings.spokenReplies || this.state.settings.mute) this.voice.stopSpeaking();
    if (!this.state.settings.rememberProject) {
      // Forgetting the preference removes it from disk while keeping an active
      // in-memory monitor until the user explicitly forgets/stops it.
    }
    if (this.state.monitor.active && Object.prototype.hasOwnProperty.call(patch, 'celebrateCommits')) {
      this.startGitPolling();
    }
    this.applyWindowSettings();
    this.persist();
    this.sendSnapshot();
    return this.snapshot();
  }

  private async selectFolder(): Promise<Snapshot> {
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory'] };
    const result = this.window ? await dialog.showOpenDialog(this.window, options) : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return this.snapshot();
    const folder = validFolder(result.filePaths[0]);
    if (!folder) throw new Error('The selected folder is unavailable or is a symbolic link');
    await this.stopMonitoring();
    this.state.monitor.folder = folder;
    this.state.monitor.error = null;
    this.persist();
    this.sendSnapshot();
    return this.snapshot();
  }

  private async setMonitoring(input: unknown): Promise<Snapshot> {
    if (typeof input !== 'boolean') throw new Error('Monitoring flag is invalid');
    if (input) await this.startMonitoring();
    else await this.stopMonitoring();
    this.persist();
    this.sendSnapshot();
    return this.snapshot();
  }

  private enqueueWatcherOperation(operation: () => Promise<void>): Promise<void> {
    const next = this.watcherOperation.then(operation, operation);
    this.watcherOperation = next.catch(() => undefined);
    return next;
  }

  private async startMonitoring(): Promise<void> {
    const folder = this.state.monitor.folder;
    if (!folder) throw new Error('Select a project folder first');
    await this.enqueueWatcherOperation(async () => {
      if (this.watcher) await this.watcher.close();
      if (this.changeDebounce) clearTimeout(this.changeDebounce);
      try {
        this.watcher = chokidar.watch(folder, {
          ignoreInitial: true,
          persistent: true,
          followSymlinks: false,
           ignored: (filePath: string) => isIgnoredPath(filePath, folder),
         });
         this.watcher.on('all', (_event, changedPath) => {
           if (typeof changedPath !== 'string' || isIgnoredPath(changedPath, folder)) return;
          if (this.changeDebounce) clearTimeout(this.changeDebounce);
          this.changeDebounce = setTimeout(() => this.sendEvent({ type: 'activity' }), 700);
        });
        this.watcher.on('error', (error) => {
          this.state.monitor.active = false;
          this.state.monitor.error = `File monitoring stopped: ${String(error)}`;
          this.persist();
          this.sendSnapshot();
        });
        this.state.monitor.active = true;
        this.state.monitor.error = null;
        this.startGitPolling();
      } catch (error) {
        this.watcher = null;
        this.state.monitor.active = false;
        this.state.monitor.error = `File monitoring could not start: ${String(error)}`;
      }
    });
  }

  private async stopMonitoring(): Promise<void> {
    await this.enqueueWatcherOperation(async () => {
      if (this.changeDebounce) clearTimeout(this.changeDebounce);
      this.changeDebounce = null;
      if (this.watcher) await this.watcher.close();
      this.watcher = null;
      this.stopGitPolling();
      this.state.monitor.active = false;
    });
  }

  private startGitPolling(): void {
    this.stopGitPolling();
    this.lastCommit = null;
    if (!this.state.settings.celebrateCommits) return;
    this.gitPoll = setInterval(() => void this.pollGit(), 10_000);
    void this.pollGit();
  }

  private stopGitPolling(): void {
    if (this.gitPoll) clearInterval(this.gitPoll);
    this.gitPoll = null;
    this.lastCommit = null;
  }

  private async pollGit(): Promise<void> {
    const folder = this.state.monitor.folder;
    if (!folder || !this.state.monitor.active || this.gitBusy) return;
    this.gitBusy = true;
    try {
      const rootResult = await execFilePromise('git', ['rev-parse', '--show-toplevel'], { cwd: folder, timeout: 2_000, windowsHide: true });
      const root = resolve(String(rootResult.stdout).trim());
      if (root !== resolve(folder)) return;
      const headResult = await execFilePromise('git', ['log', '-1', '--format=%H'], { cwd: folder, timeout: 2_000, windowsHide: true });
      const commit = String(headResult.stdout).trim();
      if (!commit || this.lastCommit === null) this.lastCommit = commit;
      else if (commit !== this.lastCommit) {
        this.lastCommit = commit;
        this.sendEvent({ type: 'commit' });
      }
    } catch {
      // A non-Git folder or a missing Git executable is a normal optional state.
    } finally {
      this.gitBusy = false;
    }
  }

  private async forgetProject(): Promise<Snapshot> {
    await this.stopMonitoring();
    this.state.monitor.folder = null;
    this.state.monitor.error = null;
    this.persist();
    this.sendSnapshot();
    return this.snapshot();
  }

  private async timerAction(input: unknown): Promise<Snapshot> {
    const actions: TimerAction[] = ['start-focus', 'start-break', 'pause', 'resume', 'stop'];
    if (typeof input !== 'string' || !actions.includes(input as TimerAction)) throw new Error('Invalid timer action');
    const transition = applyTimerAction(this.state.timer, input as TimerAction, Date.now(), this.state.settings.focusMinutes * 60_000, this.state.settings.breakMinutes * 60_000);
    this.state.timer = transition.state;
    this.persist();
    this.sendSnapshot();
    return this.snapshot();
  }

  private async executeVoiceCommand(text: unknown): Promise<VoiceCommandResult> {
    if (!this.window?.isVisible() || !this.state.settings.voiceEnabled) {
      throw new Error('Enable voice in the visible CodePet panel before reviewing commands.');
    }
    const command = parseVoiceCommand(text);
    if (!command) return { handled: false, message: 'Not a supported pet command. No action was taken. I cannot run shell commands or change your files.' };
    const timerActions: Partial<Record<NonNullable<typeof command>, TimerAction>> = {
      'focus-start': 'start-focus', 'focus-pause': 'pause', 'focus-resume': 'resume',
      'focus-stop': 'stop', 'break-start': 'start-break',
    };
    const timerAction = timerActions[command];
    if (timerAction) {
      const current = this.state.timer.status;
      if (((timerAction === 'start-focus' || timerAction === 'start-break') && current !== 'idle')
        || (timerAction === 'pause' && current !== 'running') || (timerAction === 'resume' && current !== 'paused')) {
        return { handled: false, message: `The timer is ${current}. Stop the current session before starting another, or use the matching pause/resume command.` };
      }
      await this.timerAction(timerAction);
      return { handled: true, message: `Timer ${this.state.timer.status}: ${this.state.timer.kind}. ${timerAction === 'stop' ? 'No session was credited.' : 'One task at a time. I am keeping you company.'}` };
    }
    switch (command) {
      case 'settings-open':
        this.sendEvent({ type: 'open-settings' });
        return { handled: true, message: 'Settings are open.' };
      case 'monitor-stop':
        await this.setMonitoring(false);
        return { handled: true, message: 'Project watching is stopped.' };
      case 'quiet-on': case 'quiet-off':
        await this.updateSettings({ quiet: command === 'quiet-on' });
        return { handled: true, message: command === 'quiet-on' ? 'Quiet mode is on. Microphone and speech are stopped.' : 'Quiet mode is off. The microphone is still off until you press Listen once.' };
      case 'mute-on': case 'mute-off':
        await this.updateSettings({ mute: command === 'mute-on' });
        return { handled: true, message: command === 'mute-on' ? 'Sounds muted.' : 'Cat sounds enabled. Spoken replies still need their separate setting.' };
      case 'cat-sleep': case 'cat-wake': case 'cat-meow': case 'cat-joke': {
        const message = command === 'cat-sleep' ? 'I will rest here. Click me when you need company.'
          : command === 'cat-wake' ? 'Mrrp. Reporting for keyboard supervision.'
            : command === 'cat-meow' ? 'Mrrp! My meow is synthesized; Mute and Quiet mode still apply.'
              : 'Why did the cat sit on the keyboard? To keep an eye on the mouse.';
        this.sendEvent({ type: command, message });
        return { handled: true, message };
      }
      default:
         return { handled: true, message: 'I can keep you company, react to pets, control your focus timer, stop project watching, and use local Windows voice. For coding help, enable Hermes in Assistant and review every proposed command before it runs. I still cannot edit files or control other apps.' };
    }
  }

  private async clearData(): Promise<Snapshot> {
    this.stopVoice();
    await this.stopMonitoring();
    this.state = {
      settings: { ...DEFAULT_SETTINGS, hermesExecutablePath: defaultHermesExecutablePath() },
      timer: createTimerState(),
      history: [],
      monitor: { folder: null, active: false, error: null },
    };
    this.position = null;
    this.storageError = null;
    try { if (this.dataPath) rmSync(this.dataPath, { force: true }); } catch (error) { this.storageError = `Could not clear saved data: ${String(error)}`; }
    this.applyWindowSettings();
    this.placeWindow();
    this.persist();
    this.sendSnapshot();
    return this.snapshot();
  }

  private setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
    this.applyWindowSettings();
  }

  private dragAction(action: unknown): void {
    if (action !== 'start' && action !== 'move' && action !== 'end') throw new Error('Invalid drag action');
    if (!this.window) return;
    if (action === 'start') {
      const point = screen.getCursorScreenPoint();
      const bounds = this.window.getBounds();
      this.drag = { active: true, offsetX: point.x - bounds.x, offsetY: point.y - bounds.y };
    } else if (action === 'move' && this.drag.active) {
      const point = screen.getCursorScreenPoint();
      const bounds = this.window.getBounds();
      const display = screen.getDisplayNearestPoint(point);
      const work = display.workArea;
      const x = clampNumber(point.x - this.drag.offsetX, work.x, work.x + work.width - bounds.width);
      const y = clampNumber(point.y - this.drag.offsetY, work.y, work.y + work.height - bounds.height);
      this.position = { x: Math.round(x), y: Math.round(y) };
      this.window.setPosition(this.position.x, this.position.y, false);
    } else if (action === 'end') {
      this.drag.active = false;
      this.placeWindow();
      this.persist();
    }
  }

  shutdown(): void {
    this.voice.dispose();
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.stopGitPolling();
    if (this.changeDebounce) clearTimeout(this.changeDebounce);
    this.changeDebounce = null;
    if (this.watcher) void this.watcher.close();
    this.watcher = null;
    this.persist();
    this.tray?.destroy();
    this.tray = null;
  }

  showWindow(): void {
    if (this.window?.isMinimized()) this.window.restore();
    this.window?.showInactive();
  }
}

let runtime: CodePetRuntime | null = null;
const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    runtime?.showWindow();
  });
  app.whenReady().then(() => {
    runtime = new CodePetRuntime();
    runtime.initialize();
  });
  app.on('before-quit', () => runtime?.shutdown());
  // Keep the tray resident when the renderer window is hidden or closed.
  app.on('window-all-closed', () => undefined);
}
