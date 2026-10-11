import { StrictMode, useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import {
  DEFAULT_SETTINGS,
  type ApprovedCommandResult,
  type ChatResponse,
  type CodePetAPI,
  type FocusSession,
  type PetEvent,
  type PetState,
  type ProposedToolCall,
  type Settings,
  type Snapshot,
} from '../shared/contracts';
import {
  createCatGesture,
  moveCatGesture,
  endCatGesture,
  type CatGestureBounds,
  type CatGestureEffect,
  type CatGestureEndReason,
  type CatGesturePoint,
  type CatGestureState,
} from './catGestures';
import { SpriteCat, type TillyAction } from './pets/SpriteCat';
import { VoicePanel } from './VoicePanel';
import { playCatTone, type CatSound, type SoundHandle } from './catAudio';
import './styles.css';

declare global {
  interface Window {
    codepet?: CodePetAPI;
  }
}

type Tab = 'appearance' | 'focus' | 'monitor' | 'assistant' | 'chat' | 'voice' | 'data';
type CatAction = TillyAction;
type DragAction = Parameters<CodePetAPI['drag']>[0];
type CommandRunState = { status: 'running' | 'complete' | 'error'; result?: ApprovedCommandResult; error?: string };

const catClickMessages = [
  'Yes, human? I was supervising that window.',
  'One click acknowledged. I have important cat business to resume.',
  'That was my button. I was using it.',
  'I heard you. You may admire me quietly now.',
];

const petMessages = [
  'Prrrrr… that’s the spot.',
  'Five more seconds. Then perhaps five more.',
  'The head scratches are acceptable.',
  'I was not asleep. I was resting my eyes.',
];

const catRoutineMessages = [
  'A dramatic stretch was necessary.',
  'The room is adequately supervised.',
  'I have inspected the perimeter. No treats found.',
  'No bugs spotted. Yet.',
];

const stateCopy: Record<PetState, { label: string; eyebrow: string; messages: string[] }> = {
  IDLE: {
    label: 'Idle', eyebrow: 'A quiet moment', messages: ['A tiny pause can make room for a good idea.', 'I’m here, keeping the calm company.'],
  },
  WORKING: {
    label: 'Working', eyebrow: 'In the flow', messages: ['There it is — nice, steady momentum.', 'I’ll keep watch while you build.'],
  },
  THINKING: {
    label: 'Thinking', eyebrow: 'Turning it over', messages: ['Take the long way around this thought if you need to.', 'The best answer sometimes arrives sideways.'],
  },
  CURIOUS: {
    label: 'Curious', eyebrow: 'A new thread', messages: ['That looks interesting. Want to follow the thread?', 'I have a feeling there’s a neat detail hiding here.'],
  },
  HAPPY: {
    label: 'Happy', eyebrow: 'A small win', messages: ['That landed beautifully.', 'A little gold star for this moment.'],
  },
  SLEEPING: {
    label: 'Sleeping', eyebrow: 'Resting softly', messages: ['I’ll nap here. Wake me when the next thought arrives.', 'Even good code needs a quiet room.'],
  },
  ENCOURAGING: {
    label: 'Encouraging', eyebrow: 'One more gentle nudge', messages: ['You’re closer than it feels.', 'Keep going — the shape is beginning to show.'],
  },
  ERROR: {
    label: 'Needs attention', eyebrow: 'A snag appeared', messages: ['Something went sideways. We can look at it together.', 'No panic — every error leaves a useful clue.'],
  },
};

const initialSnapshot: Snapshot = {
  settings: DEFAULT_SETTINGS,
  timer: { status: 'idle', kind: 'focus', durationMs: 25 * 60_000, remainingMs: 25 * 60_000, endsAt: null, startedAt: null },
  history: [],
  monitor: { folder: null, active: false, error: null },
  storageError: null,
};

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

function formatDate(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(timestamp);
}

const MAX_COMMAND_OUTPUT_CHARS = 4_000;

function formatToolCall(toolCall: ProposedToolCall): string {
  return [toolCall.command, ...toolCall.args].join(' ');
}

function boundedCommandOutput(value: string): { text: string; truncated: boolean } {
  if (value.length <= MAX_COMMAND_OUTPUT_CHARS) return { text: value, truncated: false };
  const suffix = '\n… output truncated for display.';
  return { text: `${value.slice(0, Math.max(0, MAX_COMMAND_OUTPUT_CHARS - suffix.length))}${suffix}`, truncated: true };
}

function isAbsoluteWindowsPath(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\');
}

function catBounds(target: HTMLButtonElement): CatGestureBounds | undefined {
  const stage = target.querySelector<HTMLElement>('.cat-stage');
  if (!stage) return undefined;
  const { left, top, width, height } = stage.getBoundingClientRect();
  return { left, top, width, height };
}

function pointerPoint(event: PointerEvent<HTMLButtonElement>): CatGesturePoint {
  return { pointerId: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp };
}

function NoirCat({ state, reducedMotion, size, action = 'none' }: { state: PetState; reducedMotion: boolean; size: number; action?: CatAction }) {
  return (
    <div className={`cat-stage cat-${state.toLowerCase()} cat-action-${action} ${reducedMotion ? 'motion-reduced' : ''}`} style={{ '--cat-scale': size } as CSSProperties}>
      <div className="cat-aura" aria-hidden="true" />
      <svg className="cat-svg" viewBox="0 0 240 260" role="img" aria-label={`Noir is ${action === 'petting' ? 'purring' : stateCopy[state].label.toLowerCase()}`}>
        <defs>
          <linearGradient id="fur" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#292a31" />
            <stop offset="0.55" stopColor="#111217" />
            <stop offset="1" stopColor="#07080b" />
          </linearGradient>
          <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f7d889" />
            <stop offset="1" stopColor="#b88635" />
          </linearGradient>
          <radialGradient id="eye" cx="38%" cy="30%">
            <stop offset="0" stopColor="#fff7d4" />
            <stop offset="0.5" stopColor="#ebbb60" />
            <stop offset="1" stopColor="#a96f24" />
          </radialGradient>
          <filter id="softGlow" x="-100%" y="-100%" width="300%" height="300%">
            <feGaussianBlur stdDeviation="5" />
          </filter>
        </defs>
        <ellipse className="ground-shadow" cx="120" cy="248" rx="66" ry="8" />
        <path className="tail" d="M177 211c31 9 44-12 31-28-6-8-17-7-20 1 17-3 18 13 4 14-17 2-28 6-32 16" />
        <path className="body" d="M65 157c4-33 31-49 55-49s52 16 56 49l7 70H57l8-70Z" />
        <path className="chest" d="M99 151c8 7 16 11 21 11 7 0 15-4 22-11l9 64H89l10-64Z" />
        <path className="left-ear" d="M65 77 57 17l51 40-9 35Z" />
        <path className="right-ear" d="m175 77 8-60-51 40 9 35Z" />
        <path className="inner-ear left" d="m68 63-4-31 28 24Z" />
        <path className="inner-ear right" d="m172 63 4-31-28 24Z" />
        <path className="head" d="M54 84c0-34 29-57 66-57s66 23 66 57c0 39-28 63-66 63S54 123 54 84Z" />
        <path className="brow left" d="M75 76c10-9 21-9 30-3" />
        <path className="brow right" d="M135 73c10-6 20-5 30 3" />
        <g className="eyes">
          <ellipse className="eye-white" cx="91" cy="91" rx="20" ry="24" />
          <ellipse className="eye-white" cx="149" cy="91" rx="20" ry="24" />
          <ellipse className="iris" cx="93" cy="94" rx="11" ry="16" fill="url(#eye)" />
          <ellipse className="iris" cx="147" cy="94" rx="11" ry="16" fill="url(#eye)" />
          <ellipse className="pupil" cx="94" cy="96" rx="3.2" ry="10" />
          <ellipse className="pupil" cx="146" cy="96" rx="3.2" ry="10" />
          <circle className="eye-shine" cx="89" cy="87" r="3" />
          <circle className="eye-shine" cx="143" cy="87" r="3" />
        </g>
        <path className="relaxed-eyes" d="M76 94q15 12 30 0m28 0q15 12 30 0" aria-hidden="true" />
        <path className="nose" d="m116 111 4-3 4 3-4 5Z" />
        <path className="mouth" d="M120 116c-1 8-8 8-11 4m11-4c1 8 8 8 11 4" />
        <path className="whiskers" d="M78 112 43 107M78 120 41 125M162 112 197 107M162 120 199 125" />
        <path className="left-paw" d="M72 199c-15 5-20 18-10 25 9 6 26 0 31-11" />
        <path className="right-paw" d="M168 199c15 5 20 18 10 25-9 6-26 0-31-11" />
        <path className="collar" d="M83 145c22 15 52 15 74 0" />
        <path className="bell" d="m120 151 7 8-7 8-7-8Z" fill="url(#gold)" />
        <circle className="bell-dot" cx="120" cy="160" r="1.8" />
        <circle className="glint" cx="191" cy="37" r="3" fill="url(#gold)" />
          <path className="thought-bubble" d="M196 72c0-4 3-7 7-7s7 3 7 7-3 7-7 7-7-3-7-7Zm17-13c0-2 2-4 4-4s4 2 4 4-2 4-4 4-4-2-4-4Z" />
          <g className="purr-lines" aria-hidden="true">
            <path d="M37 137c-8 5-11 12-9 20" />
            <path d="M203 137c8 5 11 12 9 20" />
            <path d="M43 145c-6 5-8 10-7 16" />
            <path d="M197 145c6 5 8 10 7 16" />
          </g>
        </svg>
    </div>
  );
}

function Cat(props: { state: PetState; reducedMotion: boolean; size: number; action?: CatAction; character?: Settings['character'] }) {
  return props.character === 'noir' ? <NoirCat {...props} /> : <SpriteCat state={props.state} reducedMotion={props.reducedMotion} action={props.action} />;
}

function ProgressRing({ value }: { value: number }) {
  const radius = 17;
  const circumference = 2 * Math.PI * radius;
  return (
    <svg className="progress-ring" viewBox="0 0 40 40" aria-label={`${Math.round(value * 100)} percent remaining`} role="img">
      <circle className="ring-track" cx="20" cy="20" r={radius} />
      <circle className="ring-value" cx="20" cy="20" r={radius} style={{ strokeDasharray: circumference, strokeDashoffset: circumference * (1 - value) }} />
    </svg>
  );
}

function App() {
  const api = window.codepet;
  const [snapshot, setSnapshot] = useState<Snapshot>(initialSnapshot);
  const [tab, setTab] = useState<Tab>('appearance');
  const [expanded, setExpanded] = useState(false);
  const [petState, setPetState] = useState<PetState>('IDLE');
  const [message, setMessage] = useState(stateCopy.IDLE.messages[0]);
  const [chatText, setChatText] = useState('');
  const [includesLocalContent, setIncludesLocalContent] = useState(false);
  const [chatConsent, setChatConsent] = useState(false);
  const [chatResponse, setChatResponse] = useState<ChatResponse | null>(null);
  const [chatError, setChatError] = useState('');
  const [notice, setNotice] = useState('');
  const [speechVisible, setSpeechVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [reducedMotionOS, setReducedMotionOS] = useState(false);
  const [catAction, setCatAction] = useState<CatAction>('none');
  const petName = snapshot.settings.character === 'tilly' ? 'Tilly' : 'Noir';
  const settingsRef = useRef(snapshot.settings);
  const stateRef = useRef(petState);
  const actionRef = useRef<CatAction>('none');
  const mountedRef = useRef(true);
  const lastSpeech = useRef(-Infinity);
  const speechStartedAt = useRef(Date.now());
  const lastActivity = useRef(Date.now());
  const lastWorking = useRef(0);
  const recentMessages = useRef<string[]>([]);
  const gestureRef = useRef<CatGestureState | null>(null);
  const captureTarget = useRef<HTMLButtonElement | null>(null);
  const dragQueue = useRef<{ commands: DragAction[]; running: boolean }>({ commands: [], running: false });
  const idleTimer = useRef<number | undefined>(undefined);
  const speechTimer = useRef<number | undefined>(undefined);
  const actionTimer = useRef<number | undefined>(undefined);
  const lastPurr = useRef(-Infinity);
  const lastMeow = useRef(-Infinity);
  const soundsRef = useRef(new Set<SoundHandle>());
  const purrRef = useRef<SoundHandle | null>(null);
  const reducedMotion = reducedMotionOS || snapshot.settings.reducedMotion;
  settingsRef.current = snapshot.settings;
  stateRef.current = petState;

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReducedMotionOS(media.matches);
    sync(); media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  const changeState = useCallback((next: PetState, duration = 4500) => {
    if (actionRef.current === 'petting') return;
    stateRef.current = next;
    setPetState(next);
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => {
      if (actionRef.current === 'petting') return;
      stateRef.current = 'IDLE';
      setPetState('IDLE');
    }, duration);
  }, []);

  const runCatAction = useCallback((action: CatAction, duration = 2400) => {
    if (gestureRef.current?.phase === 'petting' && action !== 'petting') return;
    actionRef.current = action;
    setCatAction(action);
    window.clearTimeout(actionTimer.current);
    if (action === 'none' || action === 'petting') return;
    actionTimer.current = window.setTimeout(() => {
      actionRef.current = 'none';
      setCatAction('none');
    }, duration);
  }, []);

  const sayCat = useCallback((candidates: string[], requested = false, duration = 10_000) => {
    const settings = settingsRef.current;
    if (!requested && (document.hidden || settings.quiet || settings.frequency === 'off' || actionRef.current === 'petting')) return;
    const cooldown = requested ? 8_000 : settings.frequency === 'low' ? 900_000 : 300_000;
    const since = requested ? lastSpeech.current : Math.max(lastSpeech.current, speechStartedAt.current);
    if (Date.now() - since < cooldown) return;
    const available = candidates.filter((candidate) => !recentMessages.current.includes(candidate));
    const options = available.length ? available : candidates.filter((candidate) => candidate !== recentMessages.current.at(-1));
    const next = options[Math.floor(Math.random() * options.length)] ?? candidates[0];
    recentMessages.current = [...recentMessages.current.slice(-5), next];
    lastSpeech.current = Date.now();
    setMessage(next);
    setSpeechVisible(true);
    window.clearTimeout(speechTimer.current);
    speechTimer.current = window.setTimeout(() => setSpeechVisible(false), duration);
  }, []);

  const rotateMessage = useCallback((nextState: PetState, requested = false) => {
    const settings = settingsRef.current;
    const personalityCopy = {
      gentle: ['One kind step at a time.', 'There is no hurry. Find your own rhythm.'],
      playful: ['A little curiosity makes a fine debugging tool.', 'Let’s untangle one tiny knot.'],
      focused: ['Choose one next step. Give it your attention.', 'Small scope, clear intent, steady progress.'],
    };
    sayCat([...stateCopy[nextState].messages, ...personalityCopy[settings.personality]], requested, 18_000);
  }, [sayCat]);

  const stopPurr = useCallback(() => {
    purrRef.current?.stop();
    purrRef.current = null;
  }, []);

  const stopSounds = useCallback(() => {
    for (const sound of soundsRef.current) sound.stop();
    soundsRef.current.clear();
    purrRef.current = null;
  }, []);

  const playCatSound = useCallback((kind: CatSound) => {
    const settings = settingsRef.current;
    if (settings.quiet || settings.mute || document.hidden) return;
    const last = kind === 'purr' ? lastPurr : lastMeow;
    if (kind !== 'chime' && Date.now() - last.current < 1800) return;
    last.current = Date.now();
    if (kind === 'purr') stopPurr();
    let sound: SoundHandle | null = null;
    const finished = () => {
      if (!sound) return;
      soundsRef.current.delete(sound);
      if (purrRef.current === sound) purrRef.current = null;
    };
    sound = playCatTone(kind, finished);
    if (sound) {
      soundsRef.current.add(sound);
      if (kind === 'purr') purrRef.current = sound;
    }
  }, [stopPurr]);

  useEffect(() => {
    if (snapshot.settings.quiet || snapshot.settings.mute) stopSounds();
  }, [snapshot.settings.quiet, snapshot.settings.mute, stopSounds]);

  const fail = useCallback((text: string) => { setNotice(text); changeState('ERROR', 6500); }, [changeState]);

  const applySnapshot = useCallback(async (action: () => Promise<Snapshot>, error: string) => {
    try { setSnapshot(await action()); } catch { fail(error); }
  }, [fail]);

  const updateSettings = useCallback(async (patch: Partial<Settings>) => {
    if (!api) return;
    try {
      setSnapshot(await api.updateSettings(patch));
    } catch {
      fail('That setting could not be saved. Please try again.');
    }
  }, [api, fail]);

  useEffect(() => {
    if (!api) {
      setNotice('CodePet is designed for the Electron desktop app. Launch it there to connect your companion.');
      return;
    }
    let mounted = true;
    api.getSnapshot().then((next) => mounted && setSnapshot(next)).catch(() => mounted && fail('CodePet could not read its local settings.'));
    const unsubscribeSnapshot = api.onSnapshot((next) => mounted && setSnapshot(next));
    const unsubscribeEvent = api.onEvent((event: PetEvent) => {
      if (!mounted) return;
      const settings = settingsRef.current;
      if (event.type === 'activity') {
        lastActivity.current = Date.now();
        if (actionRef.current !== 'petting' && Date.now() - lastWorking.current > 700) { lastWorking.current = Date.now(); changeState('WORKING', 2500); }
      }
      if (event.type === 'commit' && settings.celebrateCommits) {
        changeState('HAPPY', 6000); rotateMessage('HAPPY');
        playCatSound('chime');
      }
      if (event.type === 'focus-complete') { changeState('ENCOURAGING', 7000); rotateMessage('ENCOURAGING'); }
      if (event.type === 'break-complete') { changeState('HAPPY', 6000); rotateMessage('HAPPY'); }
      if (event.type === 'open-settings') {
        setExpanded(true); setTab('appearance');
        api.setExpanded(true).catch(() => mounted && fail('The companion window could not resize.'));
      }
      if (event.type === 'cat-sleep') {
        runCatAction('none');
        window.clearTimeout(idleTimer.current);
        stateRef.current = 'SLEEPING'; setPetState('SLEEPING');
      }
      if (event.type === 'cat-wake') {
        lastActivity.current = Date.now(); runCatAction('none'); changeState('CURIOUS', 4000);
      }
      if (event.type === 'cat-meow') {
        lastActivity.current = Date.now(); runCatAction('none'); changeState('HAPPY', 3500); playCatSound('meow');
      }
      if (event.type === 'cat-joke') { runCatAction('none'); changeState('CURIOUS', 4500); }
      if (event.message) sayCat([event.message], true);
    });
    return () => {
      mounted = false; unsubscribeSnapshot(); unsubscribeEvent();
    };
  }, [api, changeState, rotateMessage, fail, playCatSound, runCatAction, sayCat]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), snapshot.timer.status === 'running' ? 500 : 5000);
    return () => window.clearInterval(timer);
  }, [snapshot.timer.status]);

  useEffect(() => {
    const idle = window.setInterval(() => {
      if (document.hidden || gestureRef.current || actionRef.current !== 'none') return;
      if (snapshot.timer.status === 'idle' && stateRef.current === 'IDLE' && Date.now() - lastActivity.current >= 90_000) {
        stateRef.current = 'SLEEPING';
        setPetState('SLEEPING');
      }
    }, 5000);
    return () => window.clearInterval(idle);
  }, [snapshot.timer.status]);

  useEffect(() => {
    const routine = window.setInterval(() => {
      if (document.hidden || gestureRef.current || actionRef.current !== 'none' || busy
          || (stateRef.current !== 'IDLE' && stateRef.current !== 'SLEEPING')) return;
      const roll = Math.random();
      if (stateRef.current === 'SLEEPING' && roll > 0.35) return;
      if (roll < 0.28) {
        runCatAction('stretching', 2_800);
        changeState('CURIOUS', 3_400);
        sayCat(catRoutineMessages);
      } else if (roll < 0.52) {
        runCatAction('tail-flick', 2_200);
        changeState('CURIOUS', 2_800);
        sayCat(['My tail is conducting a very important inspection.', 'I sense a suspiciously empty treat bowl.']);
      } else if (roll < 0.66) {
        runCatAction('pounce', 1_700);
        changeState('HAPPY', 2_400);
        sayCat(['A perfectly calculated little pounce.', 'I meant to do that. Obviously.']);
      } else if (roll < 0.8) {
        runCatAction(roll < 0.73 ? 'walk-left' : 'walk-right', 2200);
        changeState('CURIOUS', 2700);
      } else if (roll < 0.92) {
        runCatAction('grooming', 2500); changeState('CURIOUS', 3000);
      } else {
        changeState('THINKING', 2_800);
        sayCat(['I am thinking about thinking.', 'The next idea is hiding somewhere nearby.']);
      }
    }, 30_000);
    return () => window.clearInterval(routine);
  }, [busy, changeState, runCatAction, sayCat]);

  useEffect(() => {
    if (snapshot.settings.frequency === 'off' || snapshot.settings.quiet) {
      window.clearTimeout(speechTimer.current);
      setSpeechVisible(false);
      return;
    }
    const nudges = window.setInterval(() => {
      if (!document.hidden && !gestureRef.current && stateRef.current !== 'SLEEPING') rotateMessage(snapshot.timer.status === 'running' ? 'ENCOURAGING' : 'CURIOUS');
    }, snapshot.settings.frequency === 'low' ? 15 * 60_000 : 5 * 60_000);
    return () => window.clearInterval(nudges);
  }, [snapshot.settings.frequency, snapshot.settings.quiet, snapshot.timer.status, rotateMessage]);

  const remaining = snapshot.timer.status === 'running' && snapshot.timer.endsAt ? Math.max(0, snapshot.timer.endsAt - now) : snapshot.timer.remainingMs;
  const progress = snapshot.timer.durationMs ? Math.max(0, Math.min(1, remaining / snapshot.timer.durationMs)) : 0;

  const run = async (action: Parameters<CodePetAPI['timer']>[0]) => {
    if (!api) return;
    try {
      setSnapshot(await api.timer(action));
      if (action === 'start-focus' || action === 'resume') changeState('THINKING', 4000);
      if (action === 'start-break') changeState('SLEEPING', 4000);
      if (action === 'stop' && actionRef.current !== 'petting') { stateRef.current = 'IDLE'; setPetState('IDLE'); }
    } catch { fail('The focus timer could not be updated.'); }
  };

  const openExpanded = async (value: boolean) => {
    if (api) {
      try { await api.setExpanded(value); setExpanded(value); }
      catch { fail('The companion window could not resize.'); }
    }
  };

  const petClicked = useCallback(() => {
    if (gestureRef.current) return;
    lastActivity.current = Date.now();
    runCatAction('none');
    const wasSleeping = stateRef.current === 'SLEEPING';
    changeState(wasSleeping ? 'CURIOUS' : (Math.random() < 0.4 ? 'HAPPY' : 'CURIOUS'), 4_000);
    sayCat(wasSleeping ? ['I was not asleep. I was resting my eyes.', 'Oh. You found me.'] : catClickMessages, true);
    playCatSound('meow');
  }, [changeState, runCatAction, sayCat, playCatSound]);

  const playWithCat = () => {
    if (gestureRef.current) return;
    lastActivity.current = Date.now();
    runCatAction('pounce', 1700); changeState('HAPPY', 2200);
    sayCat(['Caught it! It was definitely a real bug.', 'That mouse had it coming.', 'A perfect pounce. Please clap quietly.'], true);
    playCatSound('meow');
  };

  const celebratePet = useCallback(() => {
    lastActivity.current = Date.now();
    window.clearTimeout(idleTimer.current);
    stateRef.current = 'HAPPY';
    setPetState('HAPPY');
    runCatAction('petting');
    sayCat(petMessages, true);
    playCatSound('purr');
  }, [runCatAction, sayCat, playCatSound]);

  const releasePet = useCallback(() => {
    stopPurr();
    if (actionRef.current !== 'petting') return;
    window.clearTimeout(actionTimer.current);
    actionTimer.current = window.setTimeout(() => {
      if (actionRef.current !== 'petting' || gestureRef.current?.phase === 'petting') return;
      actionRef.current = 'none';
      setCatAction('none');
      stateRef.current = 'IDLE';
      setPetState('IDLE');
    }, 450);
  }, [stopPurr]);

  const queueDrag = useCallback((action: DragAction) => {
    if (!api) return;
    const queue = dragQueue.current;
    // Keep only the latest pending move while preserving every start/end boundary.
    if (action === 'move' && queue.commands.at(-1) === 'move') return;
    queue.commands.push(action);
    if (queue.running) return;
    queue.running = true;
    const drain = async () => {
      try {
        while (queue.commands.length) {
          const next = queue.commands.shift()!;
          try { await api.drag(next); }
          catch { if (mountedRef.current) fail('The window could not be moved.'); }
        }
      } finally { queue.running = false; }
    };
    void drain();
  }, [api, fail]);

  const handleGestureEffects = useCallback((effects: readonly CatGestureEffect[]) => {
    for (const effect of effects) {
      if (effect === 'click') petClicked();
      if (effect === 'pet-start') celebratePet();
      if (effect === 'pet-move') {
        lastActivity.current = Date.now();
        runCatAction('petting');
        playCatSound('purr');
      }
      if (effect === 'pet-end') releasePet();
      if (effect === 'drag-start') queueDrag('start');
      if (effect === 'drag-move') queueDrag('move');
      if (effect === 'drag-end') queueDrag('end');
    }
  }, [petClicked, celebratePet, runCatAction, releasePet, queueDrag, playCatSound]);

  const releaseCapture = useCallback((pointerId: number) => {
    const target = captureTarget.current;
    captureTarget.current = null;
    try {
      if (target?.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
    } catch { /* The captured element may already have been detached. */ }
  }, []);

  const finishGesture = useCallback((point: CatGesturePoint | null, reason: CatGestureEndReason, bounds?: CatGestureBounds) => {
    const previous = gestureRef.current;
    const result = endCatGesture(previous, point, reason, bounds);
    gestureRef.current = result.state;
    if (previous && !result.state) releaseCapture(previous.pointerId);
    handleGestureEffects(result.effects);
  }, [releaseCapture, handleGestureEffects]);

  const pointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || gestureRef.current) return;
    const bounds = catBounds(event.currentTarget);
    if (!bounds) return;
    const gesture = createCatGesture(pointerPoint(event), bounds);
    if (!gesture) return;
    gestureRef.current = gesture;
    captureTarget.current = event.currentTarget;
    lastActivity.current = Date.now();
    runCatAction('none');
    if (stateRef.current === 'SLEEPING') changeState('CURIOUS', 4_000);
    try { event.currentTarget.setPointerCapture(event.pointerId); }
    catch { finishGesture(pointerPoint(event), 'cancel', bounds); }
  };
  const pointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const result = moveCatGesture(gestureRef.current, pointerPoint(event), catBounds(event.currentTarget));
    gestureRef.current = result.state;
    handleGestureEffects(result.effects);
  };
  const pointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    const reason = event.type === 'pointercancel' ? 'cancel' : event.type === 'lostpointercapture' ? 'lostcapture' : 'up';
    finishGesture(pointerPoint(event), reason, catBounds(event.currentTarget));
  };

  useEffect(() => {
    mountedRef.current = true;
    const blur = () => finishGesture(null, 'blur');
    const visibility = () => {
      if (document.hidden) { blur(); stopSounds(); }
    };
    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visibility);
      const previous = gestureRef.current;
      const result = endCatGesture(previous, null, 'blur');
      gestureRef.current = result.state;
      if (previous) releaseCapture(previous.pointerId);
      if (result.effects.includes('drag-end')) queueDrag('end');
      dragQueue.current.commands = dragQueue.current.commands.filter((action) => action !== 'move');
      window.clearTimeout(idleTimer.current);
      window.clearTimeout(speechTimer.current);
      window.clearTimeout(actionTimer.current);
      stopSounds();
    };
  }, [finishGesture, queueDrag, releaseCapture, stopSounds]);

  const selectFolder = async () => {
    if (!api) return;
    await applySnapshot(() => api.selectFolder(), 'The folder chooser could not open.');
  };
  const toggleMonitoring = async () => {
    if (!api) return;
    await applySnapshot(() => api.setMonitoring(!snapshot.monitor.active), 'Folder monitoring could not be changed.');
  };
  const sendChat = async () => {
    setChatError('');
    if (!chatText.trim()) { setChatError('Write a question first.'); return; }
    if (!chatConsent) { setChatError('Please give explicit consent before sending.'); return; }
    if (!api) { setChatError('Chat is available in the Electron app.'); return; }
    setBusy(true); changeState('THINKING', 10_000);
    try { setChatResponse(await api.chat({ text: chatText.trim().slice(0, 4000), includesLocalContent, consent: chatConsent })); changeState('CURIOUS', 5000); }
    catch { setChatError(snapshot.settings.hermesEnabled ? 'Hermes could not answer right now. Check the Assistant settings and selected Monitor folder.' : 'The local chat could not answer right now.'); changeState('ERROR', 6500); }
    finally { setBusy(false); setChatConsent(false); }
  };

  if (!api) return <main className="launch-notice"><Cat state="SLEEPING" reducedMotion={reducedMotion} size={1} /><h1>Meet Tilly, on your desktop.</h1><p>CodePet needs its Electron bridge to connect settings, focus sessions, and project activity.</p><code>npm run dev</code><small>Launch this command from the CodePet project folder. This browser page is a launch notice, not a running companion.</small></main>;

  return (
    <main className={`app-shell ${expanded ? 'is-expanded' : 'is-compact'} ${reducedMotion ? 'reduced-motion' : ''}`} style={{ '--pet-opacity': snapshot.settings.opacity } as CSSProperties}>
      <header className="topbar">
        <div className="brand"><span className="brand-mark" aria-hidden="true" /><span>CODEPET</span><span className="status-dot" /></div>
        <div className="top-actions">
          <button className="icon-button" aria-label={snapshot.settings.mute ? 'Enable cat sounds' : 'Mute cat sounds'} title={snapshot.settings.mute ? 'Cat sounds off — click to enable' : 'Cat sounds on — click to mute'} onClick={() => void updateSettings({ mute: !snapshot.settings.mute })}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z" />{snapshot.settings.mute ? <path d="m17 9 5 6m0-6-5 6" /> : <path d="M17 8q5 4 0 8m2-11q8 7 0 14" />}</svg>
          </button>
          <button className="icon-button" aria-label="Voice controls" title="Offline voice controls — microphone stays off until you choose Listen" onClick={() => { setTab('voice'); void openExpanded(true); }}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M6 11v1a6 6 0 0 0 12 0v-1M12 18v3m-4 0h8" /></svg>
          </button>
          <button className="icon-button" aria-label={expanded ? 'Collapse panel' : 'Expand panel'} onClick={() => void openExpanded(!expanded)}>{expanded ? 'v' : '^'}</button>
          <button className="icon-button" aria-label="Hide CodePet" onClick={() => void api?.hide().catch(() => fail('CodePet could not hide its window.'))}>-</button>
          <button className="icon-button danger" aria-label="Quit CodePet" onClick={() => void api?.quit().catch(() => fail('CodePet could not exit.'))}>x</button>
        </div>
      </header>

      {!api && <div className="browser-notice" role="status"><strong>Desktop companion preview</strong><span>{notice}</span></div>}
      {notice && api && <div className="toast" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Dismiss notice">x</button></div>}

      <section className="pet-zone">
        <button className="pet-button" aria-label={`Interact with ${petName}, currently ${catAction === 'petting' ? 'purring' : stateCopy[petState].label}. Hold and stroke the head to pet, drag the body to move, or right-click to play.`} title="Click: greet · stroke head: pet · drag body: move · right-click: play" onContextMenu={(event) => { event.preventDefault(); playWithCat(); }} onClick={(event) => { if (event.detail === 0) petClicked(); }} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp} onLostPointerCapture={pointerUp}>
          <Cat state={petState} reducedMotion={reducedMotion} size={snapshot.settings.size} action={catAction} character={snapshot.settings.character} />
        </button>
        {!expanded && !speechVisible && <div className="interaction-hint" aria-hidden="true">hold + stroke head · drag body · click</div>}
        <div className={`speech-card ${speechVisible ? 'speech-visible' : ''}`} aria-live="polite" aria-hidden={!speechVisible}>
          <span className="speech-eyebrow">{stateCopy[petState].eyebrow}</span>
          <span className="speech-text">{message}</span>
          {speechVisible && <button className="speech-dismiss" aria-label="Dismiss speech" onClick={() => { window.clearTimeout(speechTimer.current); setSpeechVisible(false); }}>×</button>}
        </div>
        <button className="state-chip" onClick={() => { rotateMessage(petState, true); changeState('CURIOUS', 5000); }}><span className="state-pulse" />{catAction === 'petting' ? 'Purring' : stateCopy[petState].label}</button>
      </section>

      {expanded && <section className="control-panel">
        <nav className="tabs" aria-label="CodePet settings" role="tablist">
           {([['appearance', 'Appearance'], ['focus', 'Focus'], ['monitor', 'Monitor'], ['assistant', 'Assistant'], ['chat', 'Local chat'], ['voice', 'Voice'], ['data', 'Data']] as const).map(([value, label]) => <button key={value} id={`tab-${value}`} role="tab" aria-selected={tab === value} aria-controls="settings-content" className={tab === value ? 'active' : ''} onClick={() => setTab(value)}>{label}</button>)}
        </nav>
        <div id="settings-content" className="settings-content" role="tabpanel" aria-labelledby={`tab-${tab}`}>
         {tab === 'appearance' && <Appearance settings={snapshot.settings} updateSettings={updateSettings} />}
         {tab === 'voice' && <VoicePanel api={api} settings={snapshot.settings} updateSettings={updateSettings} onDraft={(text) => { setChatText(text); setChatConsent(false); setChatResponse(null); setTab('chat'); }} />}
         {tab === 'focus' && <FocusPanel snapshot={snapshot} remaining={remaining} progress={progress} formatDate={formatDate} onTimer={run} updateSettings={updateSettings} />}
         {tab === 'monitor' && <MonitorPanel snapshot={snapshot} onSelect={selectFolder} onToggle={toggleMonitoring} onForget={async () => { if (api) await applySnapshot(() => api.forgetProject(), 'The project could not be forgotten.'); }} updateSettings={updateSettings} />}
         {tab === 'assistant' && <AssistantPanel settings={snapshot.settings} monitorFolder={snapshot.monitor.folder} updateSettings={updateSettings} />}
         {tab === 'chat' && <ChatPanel api={api} hermesEnabled={snapshot.settings.hermesEnabled} busy={busy} chatText={chatText} setChatText={(text) => { setChatText(text); setChatConsent(false); }} includesLocalContent={includesLocalContent} setIncludesLocalContent={(value) => { setIncludesLocalContent(value); setChatConsent(false); }} chatConsent={chatConsent} setChatConsent={setChatConsent} response={chatResponse} error={chatError} onSend={sendChat} onError={() => { setChatError('You flagged an error. Take one small debugging step at a time.'); setMessage('A snag, not a setback. Start with the error text you choose to share.'); setSpeechVisible(true); changeState('ERROR', 6500); }} />}
        {tab === 'data' && <DataPanel snapshot={snapshot} onClear={async () => { if (api) { await applySnapshot(() => api.clearData(), 'Stored data could not be cleared.'); setChatResponse(null); setChatText(''); setChatConsent(false); } }} onHide={() => void api?.hide().catch(() => fail('CodePet could not hide its window.'))} onQuit={() => void api?.quit().catch(() => fail('CodePet could not exit.'))} />}
        </div>
      </section>}
    </main>
  );
}

function Appearance({ settings, updateSettings }: { settings: Settings; updateSettings: (patch: Partial<Settings>) => Promise<void> }) {
  return <div className="panel-scroll"><PanelHeader title="Your companion" detail="Click to greet, right-click to play, stroke the head to pet." />
    <div className="segmented" aria-label="Choose character">{(['tilly', 'noir'] as const).map((character) => <button key={character} className={settings.character === character ? 'selected' : ''} onClick={() => void updateSettings({ character })}>{character === 'tilly' ? 'Tilly · sprite cat' : 'Noir · original'}</button>)}</div>
    <div className="control-card">
      <RangeControl label="Size" value={settings.size} min={0.75} max={1.5} step={0.05} display={`${Math.round(settings.size * 100)}%`} onChange={(value) => void updateSettings({ size: value })} />
      <RangeControl label="Opacity" value={settings.opacity} min={0.55} max={1} step={0.05} display={`${Math.round(settings.opacity * 100)}%`} onChange={(value) => void updateSettings({ opacity: value })} />
      <Toggle label="Always on top" detail="Keep the small window visible." value={settings.alwaysOnTop} onChange={(value) => void updateSettings({ alwaysOnTop: value })} />
      <Toggle label="Quiet mode" detail="No unsolicited speech or sound." value={settings.quiet} onChange={(value) => void updateSettings({ quiet: value })} />
      <Toggle label="Mute" detail="Silence synthesized meows, purrs, and speech." value={settings.mute} onChange={(value) => void updateSettings({ mute: value })} />
      <Toggle label="Reduced motion" detail="Respect a softer, still companion." value={settings.reducedMotion} onChange={(value) => void updateSettings({ reducedMotion: value })} />
    </div>
    <PanelHeader title="Personality" detail="Choose the tone of small nudges." />
    <div className="segmented">{(['gentle', 'playful', 'focused'] as const).map((value) => <button key={value} className={settings.personality === value ? 'selected' : ''} onClick={() => void updateSettings({ personality: value })}>{value}</button>)}</div>
    <div className="segmented frequency">{(['low', 'normal', 'off'] as const).map((value) => <button key={value} className={settings.frequency === value ? 'selected' : ''} onClick={() => void updateSettings({ frequency: value })}>{value === 'off' ? 'Silent' : `${value} frequency`}</button>)}</div>
  </div>;
}

function AssistantPanel({ settings, monitorFolder, updateSettings }: { settings: Settings; monitorFolder: string | null; updateSettings: (patch: Partial<Settings>) => Promise<void> }) {
  const [pathDraft, setPathDraft] = useState(settings.hermesExecutablePath);
  const [pathError, setPathError] = useState('');

  useEffect(() => {
    setPathDraft(settings.hermesExecutablePath);
    setPathError('');
  }, [settings.hermesExecutablePath]);

  const commitPath = () => {
    const next = pathDraft.trim();
    if (next && !isAbsoluteWindowsPath(next)) {
      setPathError('Use an absolute Windows path, for example C:\\Users\\you\\hermes.exe.');
      return;
    }
    setPathError('');
    if (next !== settings.hermesExecutablePath) void updateSettings({ hermesExecutablePath: next });
  };

  return <div className="panel-scroll"><PanelHeader title="Hermes assistant" detail="Optional local help. Hermes stays off until you explicitly enable it." />
    <div className={`assistant-status ${settings.hermesEnabled ? 'enabled' : ''}`}><span />{settings.hermesEnabled ? 'Hermes enabled' : 'Hermes disabled by default'}</div>
    <div className="control-card assistant-card">
      <Toggle label="Enable Hermes" detail="Use the configured local Hermes executable for chat." value={settings.hermesEnabled} onChange={(value) => void updateSettings({ hermesEnabled: value })} />
      <div className="assistant-path">
        <label className="field-label" htmlFor="hermes-executable-path">Hermes executable path</label>
        <input id="hermes-executable-path" className="text-input" type="text" value={pathDraft} maxLength={520} autoComplete="off" spellCheck={false} placeholder="C:\\Users\\you\\hermes.exe" onChange={(event) => { setPathDraft(event.target.value); setPathError(''); }} onBlur={commitPath} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }} />
        <small>Absolute path only. Leave blank to configure it later.</small>
        {pathError && <p className="error-copy" role="alert">{pathError}</p>}
      </div>
      <RangeControl label="Hermes timeout" value={settings.hermesTimeoutMs} min={5_000} max={120_000} step={5_000} display={`${Math.round(settings.hermesTimeoutMs / 1000)} sec`} onChange={(value) => void updateSettings({ hermesTimeoutMs: value })} />
    </div>
    <div className="assistant-boundary">
      <span className="overline">Working directory boundary</span>
      <strong>{monitorFolder || 'No Monitor folder selected'}</strong>
      <p>The selected Monitor folder is the only allowed working directory for Hermes. Choose or change it from the Monitor tab.</p>
    </div>
  </div>;
}

function FocusPanel({ snapshot, remaining, progress, formatDate, onTimer, updateSettings }: { snapshot: Snapshot; remaining: number; progress: number; formatDate: (timestamp: number) => string; onTimer: (action: Parameters<CodePetAPI['timer']>[0]) => Promise<void>; updateSettings: (patch: Partial<Settings>) => Promise<void> }) {
  const { timer } = snapshot;
  return <div className="panel-scroll"><PanelHeader title="Focus ritual" detail="A gentle container for deep work." />
    <div className="timer-card"><div className="timer-ring-wrap"><ProgressRing value={progress} /><strong>{formatDuration(remaining)}</strong><span>{timer.kind}</span></div><div className="timer-copy"><span className="overline">{timer.status === 'running' ? 'In progress' : timer.status === 'paused' ? 'Paused' : 'Ready when you are'}</span><h3>{timer.kind === 'focus' ? 'Make a little room' : 'Let the mind wander'}</h3><div className="timer-actions">{timer.status === 'idle' && <><button className="primary small" onClick={() => onTimer('start-focus')}>Start focus</button><button className="ghost small" onClick={() => onTimer('start-break')}>Break</button></>}{timer.status === 'running' && <button className="ghost small" onClick={() => onTimer('pause')}>Pause</button>}{timer.status === 'paused' && <button className="primary small" onClick={() => onTimer('resume')}>Resume</button>}{timer.status !== 'idle' && <button className="text-button" onClick={() => onTimer('stop')}>Stop</button>}</div></div></div>
    <div className="mini-grid"><div><span>Focus</span><strong>{Math.round(snapshot.settings.focusMinutes)} min</strong></div><div><span>Break</span><strong>{Math.round(snapshot.settings.breakMinutes)} min</strong></div></div>
    <div className="control-card compact-card"><RangeControl label="Focus duration" value={snapshot.settings.focusMinutes} min={5} max={90} step={5} display={`${snapshot.settings.focusMinutes} min`} onChange={(value) => void updateSettings({ focusMinutes: value })} /><RangeControl label="Break duration" value={snapshot.settings.breakMinutes} min={1} max={30} step={1} display={`${snapshot.settings.breakMinutes} min`} onChange={(value) => void updateSettings({ breakMinutes: value })} /><Toggle label="Desktop notifications" detail="Only for timer milestones." value={snapshot.settings.notifications} onChange={(value) => void updateSettings({ notifications: value })} /></div>
    <PanelHeader title="Recent sessions" detail="A private, local history." />
    {snapshot.history.length ? <ul className="history-list">{snapshot.history.slice(0, 6).map((session: FocusSession) => <li key={session.id}><span className="history-icon" aria-hidden="true" /><span><strong>{Math.round(session.durationMs / 60_000)} minute focus</strong><small>{formatDate(session.completedAt)}</small></span></li>)}</ul> : <p className="empty-copy">Your completed sessions will settle here.</p>}
  </div>;
}

function MonitorPanel({ snapshot, onSelect, onToggle, onForget, updateSettings }: { snapshot: Snapshot; onSelect: () => Promise<void>; onToggle: () => Promise<void>; onForget: () => Promise<void>; updateSettings: (patch: Partial<Settings>) => Promise<void> }) {
  return <div className="panel-scroll"><PanelHeader title="Project watch" detail="Opt in to a folder when you want context." /><div className="control-card monitor-card"><div className="folder-icon" aria-hidden="true">DIR</div><div className="folder-copy"><span className="overline">Monitored folder</span><strong>{snapshot.monitor.folder || 'No folder selected'}</strong><small>{snapshot.monitor.active ? 'Watching local activity' : 'Not currently watching'}</small></div><button className="ghost small" onClick={() => void onSelect()}>Choose folder...</button>{snapshot.monitor.folder && <><button className={snapshot.monitor.active ? 'ghost small active-toggle' : 'primary small'} onClick={() => void onToggle()}>{snapshot.monitor.active ? 'Stop' : 'Start'} watching</button><button className="text-button" onClick={() => void onForget()}>Forget folder</button></>}</div>{snapshot.monitor.error && <p className="error-copy" role="alert">Project monitoring needs attention. Choose the folder again or restart watching.</p>}<Toggle label="Remember this project" detail="Keep the choice for the next launch." value={snapshot.settings.rememberProject} onChange={(value) => void updateSettings({ rememberProject: value })} /><Toggle label="Celebrate commits" detail="Show a small happy moment after a commit." value={snapshot.settings.celebrateCommits} onChange={(value) => void updateSettings({ celebrateCommits: value })} /><p className="storage-note">Monitoring is opt-in. Only the folder you select is watched, and activity stays local.</p></div>;
}

function ChatPanel({ api, hermesEnabled, busy, chatText, setChatText, includesLocalContent, setIncludesLocalContent, chatConsent, setChatConsent, response, error, onSend, onError }: { api: CodePetAPI; hermesEnabled: boolean; busy: boolean; chatText: string; setChatText: (value: string) => void; includesLocalContent: boolean; setIncludesLocalContent: (value: boolean) => void; chatConsent: boolean; setChatConsent: (value: boolean) => void; response: ChatResponse | null; error: string; onSend: () => Promise<void>; onError: () => void }) {
  const [commandStates, setCommandStates] = useState<Record<number, CommandRunState>>({});
  const approvingCommands = useRef(new Set<number>());
  const proposedCalls = response?.toolCalls ?? [];
  const responseMode = response ? (response.simulated ? 'LOCAL MOCK' : 'HERMES') : (hermesEnabled ? 'HERMES' : 'LOCAL MOCK');

  useEffect(() => {
    setCommandStates({});
    approvingCommands.current.clear();
  }, [response]);

  const approveToolCall = async (index: number, toolCall: ProposedToolCall) => {
    if (approvingCommands.current.has(index)) return;
    approvingCommands.current.add(index);
    setCommandStates((current) => ({ ...current, [index]: { status: 'running' } }));
    try {
      const result = await api.runApprovedCommand(toolCall, true);
      setCommandStates((current) => ({ ...current, [index]: { status: 'complete', result } }));
    } catch (runError) {
      const detail = runError instanceof Error ? runError.message : 'The command could not be run.';
      setCommandStates((current) => ({ ...current, [index]: { status: 'error', error: detail.slice(0, 240) } }));
    } finally {
      approvingCommands.current.delete(index);
    }
  };

  return <div className="panel-scroll"><PanelHeader title="Ask Noir" detail={hermesEnabled ? 'Hermes can propose read-only commands; every command needs your confirmation.' : 'A little perspective for a stuck thought.'} /><div className={`simulated-badge ${responseMode === 'HERMES' ? 'hermes-mode' : ''}`}><span /> {responseMode === 'HERMES' ? 'HERMES · LOCAL' : 'LOCAL MOCK · SIMULATED'}</div><label className="field-label" htmlFor="chat-question">What are you working through?</label><textarea id="chat-question" disabled={busy} value={chatText} maxLength={4000} onChange={(event) => setChatText(event.target.value)} placeholder="Ask for a nudge, a reframing, or a tiny next step…" /><div className="field-meta"><span>{chatText.length}/4000</span><button className="text-button" onClick={onError}>Report error</button></div><Toggle label="My text includes local content" detail="Only text you explicitly type is used. No files are attached." value={includesLocalContent} onChange={setIncludesLocalContent} /><Toggle label="I explicitly consent to this request" detail="Consent resets after sending or editing." value={chatConsent} onChange={setChatConsent} /><button disabled={busy} className="primary wide" onClick={() => void onSend()}>{busy ? (hermesEnabled ? 'Asking Hermes…' : 'Thinking locally…') : (hermesEnabled ? 'Send to Hermes' : 'Send to local chat')}</button>{error && <p className="error-copy" role="alert">{error}</p>}{response && <div className="chat-response" role="status"><span className="overline">{response.simulated ? 'LOCAL MOCK' : 'HERMES'} · {response.simulated ? 'simulated' : 'connected'}</span><p>{response.text}</p>{proposedCalls.length > 0 && <section className="tool-proposals" aria-label="Pending Hermes command proposals"><div className="tool-proposals-header"><strong>Pending proposals</strong><small>Nothing runs until you confirm each command.</small></div><ul className="tool-proposal-list">{proposedCalls.map((toolCall, index) => { const state = commandStates[index]; const command = formatToolCall(toolCall); return <li className="tool-proposal" key={`${index}-${command}`}><code className="tool-command">{command}</code><small className="tool-boundary">Working directory: selected Monitor folder only.</small><button className="primary small" disabled={busy || state?.status === 'running' || state?.status === 'complete'} aria-label={`Confirm and run ${command}`} onClick={() => void approveToolCall(index, toolCall)}>{state?.status === 'running' ? 'Running…' : state?.status === 'complete' ? 'Completed' : state?.status === 'error' ? 'Try again' : 'Confirm & run'}</button>{state?.error && <p className="command-error" role="alert">{state.error}</p>}{state?.result && <CommandResult result={state.result} />}</li>; })}</ul></section>}</div>}</div>;
}

function CommandResult({ result }: { result: ApprovedCommandResult }) {
  const stdout = boundedCommandOutput(result.stdout);
  const stderr = boundedCommandOutput(result.stderr);
  return <div className="command-result"><div className="command-result-header"><strong>Command result</strong><span className={result.exitCode === 0 ? 'command-success' : 'command-failure'}>Exit code {result.exitCode}</span></div><small className="command-cwd">Working directory: {result.cwd}</small><div className="command-output"><span>stdout{stdout.truncated ? ' · display truncated' : ''}</span><pre>{stdout.text || '(empty)'}</pre></div><div className="command-output"><span>stderr{stderr.truncated ? ' · display truncated' : ''}</span><pre>{stderr.text || '(empty)'}</pre></div></div>;
}

function DataPanel({ snapshot, onClear, onHide, onQuit }: { snapshot: Snapshot; onClear: () => Promise<void>; onHide: () => void; onQuit: () => void }) {
  const [confirmClear, setConfirmClear] = useState(false);
  return <div className="panel-scroll"><PanelHeader title="Local data" detail="Your companion keeps its memory close." /><div className="data-summary"><div><strong>{snapshot.history.length}</strong><span>focus sessions</span></div><div><strong>{snapshot.settings.rememberProject && snapshot.monitor.folder ? '1' : '0'}</strong><span>remembered folder</span></div></div><div className="control-card danger-card"><strong>Clear stored data</strong><p>Removes settings, focus history, and remembered project data from this machine.</p>{confirmClear ? <div className="clear-confirm" role="group" aria-label="Confirm clearing stored data"><p>Clear all of this local memory? This cannot be undone.</p><button className="danger-button" onClick={() => { setConfirmClear(false); void onClear(); }}>Yes, clear data</button><button className="text-button" onClick={() => setConfirmClear(false)}>Keep my data</button></div> : <button className="danger-button" onClick={() => setConfirmClear(true)}>Clear data…</button>}</div><PanelHeader title="Window" detail="Leave the companion quietly." /><div className="button-stack"><button className="ghost wide" onClick={onHide}>Hide CodePet</button><button className="ghost wide danger-text" onClick={onQuit}>Hide and exit</button></div><p className="storage-note">{snapshot.storageError ? 'Local storage could not save a change. Please check available disk space and restart CodePet.' : 'Storage is local to this desktop.'}</p></div>;
}

function PanelHeader({ title, detail }: { title: string; detail: string }) { return <div className="panel-header"><h2>{title}</h2><p>{detail}</p></div>; }
function RangeControl({ label, value, min, max, step, display, onChange }: { label: string; value: number; min: number; max: number; step: number; display: string; onChange: (value: number) => void }) { return <label className="range-control"><span><b>{label}</b><em>{display}</em></span><input type="range" min={min} max={max} step={step} value={value} onChange={(event) => onChange(Number(event.target.value))} /></label>; }
function Toggle({ label, detail, value, onChange }: { label: string; detail: string; value: boolean; onChange: (value: boolean) => void }) { return <label className="toggle-row"><span><b>{label}</b><small>{detail}</small></span><input type="checkbox" checked={value} onChange={(event) => onChange(event.target.checked)} /><i aria-hidden="true" /></label>; }

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
