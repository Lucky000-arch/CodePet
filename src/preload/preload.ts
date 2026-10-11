import { contextBridge, ipcRenderer } from 'electron';
import type {
  ApprovedCommandResult,
  ChatRequest,
  ChatResponse,
  CodePetAPI,
  PetEvent,
  ProposedToolCall,
  Settings,
  Snapshot,
  TimerAction,
} from '../shared/contracts';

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

function subscribe<T>(channel: string, callback: (value: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, value: T) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: CodePetAPI = {
  getSnapshot: () => ipcRenderer.invoke(IPC.getSnapshot) as Promise<Snapshot>,
  updateSettings: (patch: Partial<Settings>) => ipcRenderer.invoke(IPC.updateSettings, patch) as Promise<Snapshot>,
  selectFolder: () => ipcRenderer.invoke(IPC.selectFolder) as Promise<Snapshot>,
  setMonitoring: (enabled: boolean) => ipcRenderer.invoke(IPC.setMonitoring, enabled) as Promise<Snapshot>,
  forgetProject: () => ipcRenderer.invoke(IPC.forgetProject) as Promise<Snapshot>,
  timer: (action: TimerAction) => ipcRenderer.invoke(IPC.timer, action) as Promise<Snapshot>,
  chat: (request: ChatRequest) => ipcRenderer.invoke(IPC.chat, request) as Promise<ChatResponse>,
  runApprovedCommand: (toolCall: ProposedToolCall, confirmed: boolean) => ipcRenderer.invoke(IPC.runApprovedCommand, { toolCall, confirmed }) as Promise<ApprovedCommandResult>,
  clearData: () => ipcRenderer.invoke(IPC.clearData) as Promise<Snapshot>,
  setExpanded: (expanded: boolean) => ipcRenderer.invoke(IPC.setExpanded, expanded) as Promise<void>,
  drag: (action: 'start' | 'move' | 'end') => ipcRenderer.invoke(IPC.drag, action) as Promise<void>,
  hide: () => ipcRenderer.invoke(IPC.hide) as Promise<void>,
  quit: () => ipcRenderer.invoke(IPC.quit) as Promise<void>,
  voiceCapabilities: () => ipcRenderer.invoke(IPC.voiceCapabilities),
  voiceListen: (request) => ipcRenderer.invoke(IPC.voiceListen, request),
  voiceCancel: () => ipcRenderer.invoke(IPC.voiceCancel),
  voiceExecute: (text) => ipcRenderer.invoke(IPC.voiceExecute, text),
  voiceSpeak: (text) => ipcRenderer.invoke(IPC.voiceSpeak, text),
  voiceStopSpeaking: () => ipcRenderer.invoke(IPC.voiceStopSpeaking),
  onSnapshot: (callback: (snapshot: Snapshot) => void) => subscribe<Snapshot>(SNAPSHOT_EVENT, callback),
  onEvent: (callback: (event: PetEvent) => void) => subscribe<PetEvent>(PET_EVENT, callback),
};

contextBridge.exposeInMainWorld('codepet', api);
