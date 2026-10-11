import { useEffect, useId, useRef, useState } from 'react';
import type { CodePetAPI, Settings } from '../shared/contracts';
import {
  MAX_SPOKEN_TEXT_LENGTH,
  MAX_VOICE_TEXT_LENGTH,
  parseVoiceCommand,
  type VoiceCapabilities,
  type VoiceCommandResult,
  type VoiceListenRequest,
  type VoiceRecognition,
} from '../shared/voice';
import './voice.css';

export interface VoicePanelProps {
  api: CodePetAPI;
  settings: Settings;
  updateSettings: (patch: Partial<Settings>) => Promise<void>;
  onDraft: (text: string) => void;
}

interface PendingAction { lifetime: number; cancelled: boolean; }
type AudioPhase = 'idle' | 'starting' | 'cancelling';
const TEST_REPLY = "Hello, I'm CodePet. Offline voice is ready when you are.";
const EXAMPLE_COMMANDS = [
  'start focus', 'pause timer', 'resume timer', 'stop timer', 'take a break',
  'open settings', 'go to sleep', 'wake up', 'meow', 'tell me a joke',
  'what can you do', 'stop watching', 'quiet mode on', 'quiet mode off', 'mute', 'unmute',
];

export function VoicePanel({ api, settings, updateSettings, onDraft }: VoicePanelProps) {
  const id = useId();
  const [capabilities, setCapabilities] = useState<VoiceCapabilities | null>(null);
  const [mode, setMode] = useState<VoiceListenRequest['mode']>('commands');
  const [listenPhase, setListenPhase] = useState<AudioPhase>('idle');
  const [speechPhase, setSpeechPhase] = useState<AudioPhase>('idle');
  const [executing, setExecuting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [text, setText] = useState('');
  const [recognition, setRecognition] = useState<VoiceRecognition | null>(null);
  const [reply, setReply] = useState<VoiceCommandResult | null>(null);
  const [status, setStatus] = useState('Checking installed Windows speech. The microphone is off.');
  const mounted = useRef(false);
  const lifetime = useRef(0);
  const settingsRef = useRef(settings);
  const capabilitiesRef = useRef<VoiceCapabilities | null>(null);
  const optOut = useRef(false);
  const spokenOptOut = useRef(false);
  const savingRef = useRef(false);
  const listening = useRef<PendingAction | null>(null);
  const speaking = useRef<PendingAction | null>(null);
  const command = useRef<PendingAction | null>(null);
  settingsRef.current = settings;

  const isCurrent = (action: PendingAction) => mounted.current && lifetime.current === action.lifetime;
  const canUseVoice = () => mounted.current && !document.hidden && !optOut.current
    && !savingRef.current && settingsRef.current.voiceEnabled;

  useEffect(() => {
    mounted.current = true;
    const currentLifetime = ++lifetime.current;
    let stale = false;
    capabilitiesRef.current = null;
    setCapabilities(null);
    listening.current = null;
    speaking.current = null;
    command.current = null;
    setListenPhase('idle');
    setSpeechPhase('idle');
    setExecuting(false);
    // Availability checks enumerate installed speech resources; they never listen.
    api.voiceCapabilities().then((next) => {
      if (stale || lifetime.current !== currentLifetime) return;
      capabilitiesRef.current = next;
      setCapabilities(next);
      setStatus(next.message ?? (!settingsRef.current.voiceEnabled
        ? 'Offline speech is installed. Voice is off; the microphone is off.'
        : settingsRef.current.quiet ? 'Quiet mode is on. Turn it off before listening or reading aloud.'
          : 'Offline speech is ready. The microphone is off until you press Listen once.'));
    }).catch(() => {
      if (stale || lifetime.current !== currentLifetime) return;
      const unavailable: VoiceCapabilities = {
        recognition: false, synthesis: false, language: null, voices: [],
        message: 'Windows speech availability could not be checked. Reopen this panel to try again.',
      };
      capabilitiesRef.current = unavailable;
      setCapabilities(unavailable);
      setStatus(unavailable.message!);
    });
    const stopAudio = () => {
      if (listening.current) listening.current.cancelled = true;
      if (speaking.current) speaking.current.cancelled = true;
      if (command.current) command.current.cancelled = true;
      void api.voiceCancel().catch(() => undefined);
      void api.voiceStopSpeaking().catch(() => undefined);
    };
    const onVisibility = () => {
      if (!document.hidden) return;
      stopAudio();
      if (listening.current) setListenPhase('cancelling');
      if (speaking.current) setSpeechPhase('cancelling');
      setText(''); setRecognition(null); setReply(null);
      setStatus('Window hidden: listening and speech are stopping. No new microphone session will start.');
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stale = true;
      mounted.current = false;
      ++lifetime.current;
      document.removeEventListener('visibilitychange', onVisibility);
      stopAudio();
    };
  }, [api]);

  useEffect(() => {
    if (!settings.voiceEnabled || settings.quiet) {
      if (listening.current) { listening.current.cancelled = true; setListenPhase('cancelling'); }
      if (!settings.voiceEnabled && command.current) command.current.cancelled = true;
      void api.voiceCancel().catch(() => undefined);
      if (!settings.voiceEnabled) {
        setText(''); setRecognition(null); setReply(null);
        setStatus(listening.current ? 'Voice is off; waiting for microphone cleanup.'
          : 'Voice is off. Enabling it does not turn on the microphone.');
      } else {
        setStatus('Quiet mode is on. Turn it off before listening or reading aloud.');
      }
    }
    if (!settings.voiceEnabled || !settings.spokenReplies || settings.quiet || settings.mute) {
      if (speaking.current) { speaking.current.cancelled = true; setSpeechPhase('cancelling'); }
      void api.voiceStopSpeaking().catch(() => undefined);
    }
  }, [api, settings.voiceEnabled, settings.spokenReplies, settings.quiet, settings.mute]);

  useEffect(() => {
    if (!savingRef.current) optOut.current = false;
  }, [settings.voiceEnabled]);

  useEffect(() => {
    if (!savingRef.current) spokenOptOut.current = false;
  }, [settings.spokenReplies]);

  const cancelListen = async () => {
    const action = listening.current;
    if (!action || action.cancelled) return;
    action.cancelled = true;
    setListenPhase('cancelling');
    setStatus('Cancelling listening; waiting for microphone cleanup…');
    try { await api.voiceCancel(); }
    catch {
      if (isCurrent(action) && listening.current === action) {
        setStatus('Cancellation could not be confirmed. Listening still has a 12-second limit.');
      }
    }
    // Only the original listen promise confirms the child and microphone closed.
  };

  const stopSpeaking = async () => {
    const action = speaking.current;
    if (action) {
      action.cancelled = true;
      setSpeechPhase('cancelling');
      setStatus('Stopping read-aloud…');
    }
    const currentLifetime = lifetime.current;
    try {
      await api.voiceStopSpeaking();
      if (!action && mounted.current && lifetime.current === currentLifetime) setStatus('Read-aloud stopped.');
    } catch {
      if (mounted.current && lifetime.current === currentLifetime) setStatus('Read-aloud could not be stopped. Try closing the panel.');
    }
  };

  const changePreference = async (key: 'voiceEnabled' | 'spokenReplies', enabled: boolean) => {
    if (savingRef.current || !mounted.current) return;
    const currentLifetime = lifetime.current;
    savingRef.current = true;
    setSaving(true);
    if (key === 'voiceEnabled') {
      optOut.current = true;
      if (!enabled) {
        if (command.current) command.current.cancelled = true;
        void cancelListen();
        void stopSpeaking();
        setText(''); setRecognition(null); setReply(null);
        setStatus('Voice is being turned off; microphone and read-aloud are stopping.');
      }
    } else {
      spokenOptOut.current = true;
      if (!enabled) void stopSpeaking();
    }
    try {
      await updateSettings({ [key]: enabled });
      if (!mounted.current || lifetime.current !== currentLifetime) return;
      if (key === 'voiceEnabled') optOut.current = !enabled;
      else spokenOptOut.current = !enabled;
      setStatus(key === 'voiceEnabled'
        ? enabled ? 'Voice enabled. Press Listen once to consent to one utterance.'
          : listening.current ? 'Voice is off; waiting for microphone cleanup.' : 'Voice is off. The microphone is off.'
        : enabled ? 'Read-aloud enabled. Mute and quiet mode must also be off.' : 'Read-aloud is off.');
    } catch {
      if (mounted.current && lifetime.current === currentLifetime) setStatus('That voice preference could not be saved. Please try again.');
    } finally {
      if (mounted.current && lifetime.current === currentLifetime) { savingRef.current = false; setSaving(false); }
    }
  };

  const listenOnce = async () => {
    if (!canUseVoice() || settingsRef.current.quiet || !capabilitiesRef.current?.recognition
      || listening.current || speaking.current || command.current) return;
    const action: PendingAction = { lifetime: lifetime.current, cancelled: false };
    listening.current = action;
    setListenPhase('starting');
    setText(''); setRecognition(null); setReply(null);
    setStatus('Starting / listening for one utterance, up to 12 seconds. Cancel is available now.');
    try {
      // This explicit click is the only microphone-starting path in the panel.
      const next = await api.voiceListen({ consent: true, mode });
      if (!isCurrent(action) || action.cancelled || !canUseVoice() || settingsRef.current.quiet) return;
      setRecognition(next);
      if (next.status === 'recognized') {
        setText(next.text.slice(0, MAX_VOICE_TEXT_LENGTH));
        setStatus(next.confidence < 0.65
          ? 'Uncertain recognition. Review or edit the text; nothing has run or been sent.'
          : 'Microphone off. Review the text; nothing has run or been sent.');
      } else {
        setStatus(next.status === 'cancelled'
          ? 'Listening cancelled. The microphone is off.'
          : 'No speech recognized before listening ended. The microphone is off; try one short phrase.');
      }
    } catch {
      if (isCurrent(action) && !action.cancelled && canUseVoice()) {
        setStatus('Speech could not start or finish. Check Windows microphone access and the default input device.');
      }
    } finally {
      if (isCurrent(action) && listening.current === action) {
        listening.current = null;
        setListenPhase('idle');
        if (action.cancelled) setStatus(settingsRef.current.voiceEnabled
          ? 'Listening cancelled. The microphone is off.' : 'Voice is off. The microphone is off.');
      }
    }
  };

  const runCommand = async () => {
    if (!canUseVoice() || mode !== 'commands' || recognition?.status !== 'recognized'
      || !parseVoiceCommand(text) || listening.current || speaking.current || command.current) return;
    const action: PendingAction = { lifetime: lifetime.current, cancelled: false };
    command.current = action;
    setExecuting(true); setReply(null);
    setStatus('Checking this reviewed pet command…');
    try {
      // Advisory parsing above is repeated and authorized by the main process.
      const next = await api.voiceExecute(text);
      if (!isCurrent(action) || action.cancelled || !canUseVoice()) return;
      setReply(next);
      setStatus(next.handled ? 'Pet command completed. Read-aloud remains an explicit choice.' : 'That command was not run.');
    } catch {
      if (isCurrent(action) && !action.cancelled && canUseVoice()) setStatus('The pet command could not run. Check voice settings and try again.');
    } finally {
      if (isCurrent(action) && command.current === action) { command.current = null; setExecuting(false); }
    }
  };

  const useDraft = () => {
    if (!canUseVoice() || mode !== 'dictation' || recognition?.status !== 'recognized' || !text.trim()
      || listening.current || command.current) return;
    setStatus('Using the reviewed text as an unsent chat draft. Review it again before sending.');
    onDraft(text.trim());
  };

  const readReply = async () => {
    const currentSettings = settingsRef.current;
    if (!canUseVoice() || spokenOptOut.current || !currentSettings.spokenReplies || currentSettings.mute
      || currentSettings.quiet || !capabilitiesRef.current?.synthesis || speaking.current || listening.current || command.current) return;
    const action: PendingAction = { lifetime: lifetime.current, cancelled: false };
    speaking.current = action;
    setSpeechPhase('starting');
    setStatus(reply ? 'Reading the command reply aloud with Windows speech…' : 'Reading a fixed local test line with Windows speech…');
    try {
      await api.voiceSpeak((reply?.message || TEST_REPLY).slice(0, MAX_SPOKEN_TEXT_LENGTH));
      if (isCurrent(action) && !action.cancelled && canUseVoice()) setStatus('Read-aloud finished.');
    } catch {
      if (isCurrent(action) && !action.cancelled && canUseVoice()) setStatus('Read-aloud could not play. Check Windows voices and the default output device.');
    } finally {
      if (isCurrent(action) && speaking.current === action) {
        speaking.current = null;
        setSpeechPhase('idle');
        if (action.cancelled && settingsRef.current.voiceEnabled) setStatus('Read-aloud stopped.');
      }
    }
  };

  const audioBusy = listenPhase !== 'idle' || speechPhase !== 'idle';
  const disabled = !settings.voiceEnabled || saving;
  const parsedCommand = parseVoiceCommand(text);
  const hasTranscript = recognition?.status === 'recognized';
  const readAllowed = !disabled && settings.spokenReplies && !settings.mute && !settings.quiet && capabilities?.synthesis;

  return <section className="voice-panel" aria-labelledby={`${id}-title`}>
    <header className="voice-header">
      <h2 id={`${id}-title`}>Offline voice</h2>
      <p id={`${id}-privacy`}>Offline Windows speech. No recording saved. Not always listening.</p>
    </header>
    <label className="voice-toggle">
      <input type="checkbox" checked={settings.voiceEnabled} disabled={saving}
        onChange={(event) => void changePreference('voiceEnabled', event.target.checked)} />
      <span><strong>Enable offline voice</strong><small>Optional, off by default. Enabling it does not start the microphone.</small></span>
    </label>
    <div className="voice-capabilities">
      <span>Recognition: {capabilities ? capabilities.recognition ? 'installed' : 'unavailable' : 'checking…'}</span>
      <span>Language: {capabilities?.language ?? 'none detected'}</span>
      <span>Read-aloud: {capabilities ? capabilities.synthesis ? `${capabilities.voices.length} Windows voice${capabilities.voices.length === 1 ? '' : 's'}` : 'unavailable' : 'checking…'}</span>
      {capabilities?.message && <p>{capabilities.message}</p>}
    </div>
    <label className="voice-field-label" htmlFor={`${id}-mode`}>Listen for</label>
    <select id={`${id}-mode`} value={mode} disabled={audioBusy || executing || disabled} onChange={(event) => {
      if (listening.current || command.current) return;
      setMode(event.target.value as VoiceListenRequest['mode']);
      setText(''); setRecognition(null); setReply(null);
    }}>
      <option value="commands">Pet commands</option>
      <option value="dictation">Question draft</option>
    </select>
    <p className="voice-note" id={`${id}-consent`}>Each Listen once press gives consent to use your default microphone for one utterance, up to 12 seconds.</p>
    <div className="voice-actions">
      <button type="button" className="voice-primary" disabled={disabled || audioBusy || executing || settings.quiet || !capabilities?.recognition}
        aria-describedby={`${id}-privacy ${id}-consent`} onClick={() => void listenOnce()}>
        {listenPhase === 'idle' ? 'Listen once' : listenPhase === 'cancelling' ? 'Cancelling…' : 'Starting / listening…'}
      </button>
      <button type="button" disabled={listenPhase === 'idle'} onClick={() => void cancelListen()}>Cancel</button>
    </div>
    <p id={`${id}-status`} className="voice-status" role="status" aria-live="polite" aria-atomic="true">{status}</p>
    <label className="voice-field-label" htmlFor={`${id}-review`}>Review or edit what you said</label>
    <textarea id={`${id}-review`} value={text} maxLength={MAX_VOICE_TEXT_LENGTH} disabled={listenPhase !== 'idle' || executing}
      aria-describedby={`${id}-review-hint`} placeholder="Your one-shot transcript will appear here…"
      onChange={(event) => { setText(event.target.value); setReply(null); }} />
    <p className="voice-note" id={`${id}-review-hint`}>
      {text.length}/{MAX_VOICE_TEXT_LENGTH}
      {hasTranscript && ` · Original recognition confidence: ${Math.round(recognition.confidence * 100)}%${recognition.confidence < 0.65 ? ' (uncertain — review carefully)' : ''}`}
      {' · Nothing runs or sends automatically.'}
    </p>
    {mode === 'commands' ? <>
      {text && !parsedCommand && <p className="voice-warning">Use one exact supported pet command. Other requests cannot run.</p>}
      <button type="button" className="voice-primary" disabled={disabled || audioBusy || executing || !hasTranscript || !parsedCommand}
        onClick={() => void runCommand()}>{executing ? 'Checking command…' : 'Run this command'}</button>
    </> : <button type="button" className="voice-primary" disabled={disabled || audioBusy || executing || !hasTranscript || !text.trim()}
      onClick={useDraft}>Use in chat</button>}
    {reply && <div className="voice-reply"><strong>{reply.handled ? 'Pet reply' : 'Command not run'}</strong><p>{reply.message}</p></div>}
    <label className="voice-toggle">
      <input type="checkbox" checked={settings.spokenReplies} disabled={disabled || !capabilities?.synthesis}
        onChange={(event) => void changePreference('spokenReplies', event.target.checked)} />
      <span><strong>Allow spoken replies</strong><small>Optional Windows read-aloud. Mute and quiet mode always win.</small></span>
    </label>
    <div className="voice-actions">
      <button type="button" disabled={!readAllowed || audioBusy || executing} onClick={() => void readReply()}>Read reply aloud</button>
      <button type="button" onClick={() => void stopSpeaking()}>Stop speaking</button>
    </div>
    <p className="voice-note">Reads the pet command reply, or a fixed local test line, up to 600 characters. {settings.mute ? 'CodePet is muted. ' : ''}{settings.quiet ? 'Quiet mode is on.' : ''}</p>
    <details className="voice-help"><summary>Supported pet commands</summary>
      <p>Optional “Tilly” or “CodePet” prefix. One command at a time.</p>
      <ul>{EXAMPLE_COMMANDS.map((phrase) => <li key={phrase}>{phrase}</li>)}</ul>
    </details>
    <p className="voice-limit">Questions become unsent drafts. No AI endpoint is connected. Voice does not read source files or run arbitrary terminal commands.</p>
  </section>;
}

export default VoicePanel;
