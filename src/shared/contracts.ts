import type { VoiceCapabilities, VoiceListenRequest, VoiceRecognition, VoiceCommandResult } from './voice';

export type PetState = 'IDLE' | 'WORKING' | 'THINKING' | 'CURIOUS' | 'HAPPY' | 'SLEEPING' | 'ENCOURAGING' | 'ERROR';
export interface Settings {
  size: number;
  opacity: number;
  alwaysOnTop: boolean;
  quiet: boolean;
  mute: boolean;
  reducedMotion: boolean;
  personality: 'gentle' | 'playful' | 'focused';
  frequency: 'low' | 'normal' | 'off';
  focusMinutes: number;
  breakMinutes: number;
  notifications: boolean;
  rememberProject: boolean;
  celebrateCommits: boolean;
  character: 'noir' | 'tilly';
  voiceEnabled: boolean;
  spokenReplies: boolean;
  hermesEnabled: boolean;
  hermesExecutablePath: string;
  hermesTimeoutMs: number;
}
export const DEFAULT_SETTINGS: Settings = {
  size: 1, opacity: 1, alwaysOnTop: true, quiet: false, mute: true,
  reducedMotion: false, personality: 'gentle', frequency: 'normal',
  focusMinutes: 25, breakMinutes: 5, notifications: false,
  rememberProject: false, celebrateCommits: false, character: 'tilly',
  voiceEnabled: false, spokenReplies: false,
  hermesEnabled: false, hermesExecutablePath: '', hermesTimeoutMs: 30_000,
};
export interface TimerState {
  status: 'idle' | 'running' | 'paused';
  kind: 'focus' | 'break';
  durationMs: number;
  remainingMs: number;
  endsAt: number | null;
  startedAt: number | null;
}
export interface FocusSession { id: string; completedAt: number; durationMs: number; }
export interface MonitorState { folder: string | null; active: boolean; error: string | null; }
export interface Snapshot {
  settings: Settings;
  timer: TimerState;
  history: FocusSession[];
  monitor: MonitorState;
  storageError: string | null;
}
export type TimerAction = 'start-focus' | 'start-break' | 'pause' | 'resume' | 'stop';
export interface ChatRequest { text: string; includesLocalContent: boolean; consent: boolean; }
export interface ProposedToolCall { command: string; args: string[]; }
export interface ChatResponse { text: string; simulated: boolean; provider: string; toolCalls?: ProposedToolCall[]; }
export interface ApprovedCommandResult {
  command: string;
  args: string[];
  cwd: string;
  stdout: string;
  stderr: string;
  exitCode: number;
}
export type PetEvent = { type: 'activity' | 'commit' | 'focus-complete' | 'break-complete' | 'open-settings' | 'cat-sleep' | 'cat-wake' | 'cat-meow' | 'cat-joke'; message?: string; };
export interface CodePetAPI {
  getSnapshot(): Promise<Snapshot>;
  updateSettings(patch: Partial<Settings>): Promise<Snapshot>;
  selectFolder(): Promise<Snapshot>;
  setMonitoring(enabled: boolean): Promise<Snapshot>;
  forgetProject(): Promise<Snapshot>;
  timer(action: TimerAction): Promise<Snapshot>;
  chat(request: ChatRequest): Promise<ChatResponse>;
  runApprovedCommand(toolCall: ProposedToolCall, confirmed: boolean): Promise<ApprovedCommandResult>;
  clearData(): Promise<Snapshot>;
  setExpanded(expanded: boolean): Promise<void>;
  drag(action: 'start' | 'move' | 'end'): Promise<void>;
  hide(): Promise<void>;
  quit(): Promise<void>;
  voiceCapabilities(): Promise<VoiceCapabilities>;
  voiceListen(request: VoiceListenRequest): Promise<VoiceRecognition>;
  voiceCancel(): Promise<void>;
  voiceExecute(text: string): Promise<VoiceCommandResult>;
  voiceSpeak(text: string): Promise<void>;
  voiceStopSpeaking(): Promise<void>;
  onSnapshot(callback: (snapshot: Snapshot) => void): () => void;
  onEvent(callback: (event: PetEvent) => void): () => void;
}
