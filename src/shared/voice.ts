export interface VoiceCapabilities {
  recognition: boolean;
  synthesis: boolean;
  language: string | null;
  voices: string[];
  message: string | null;
}

export interface VoiceListenRequest {
  consent: boolean;
  mode: 'commands' | 'dictation';
}

export interface VoiceRecognition {
  status: 'recognized' | 'no-speech' | 'cancelled';
  text: string;
  confidence: number;
  language: string | null;
}

export interface VoiceCommandResult { handled: boolean; message: string; }

export type VoiceCommand =
  | 'focus-start' | 'focus-pause' | 'focus-resume' | 'focus-stop'
  | 'break-start' | 'settings-open'
  | 'cat-sleep' | 'cat-wake' | 'cat-meow' | 'cat-joke' | 'help'
  | 'monitor-stop' | 'quiet-on' | 'quiet-off' | 'mute-on' | 'mute-off';

export const MAX_VOICE_TEXT_LENGTH = 500;
export const MAX_SPOKEN_TEXT_LENGTH = 600;

// Whole phrases only. Neither a transcript nor this parser is a shell command.
const COMMAND_ALIASES: Record<VoiceCommand, readonly string[]> = {
  'focus-start': ['start focus', 'start focus timer', 'start timer'],
  'focus-pause': ['pause timer', 'pause focus', 'pause focus timer'],
  'focus-resume': ['resume timer', 'resume focus', 'resume focus timer'],
  'focus-stop': ['stop timer', 'stop focus', 'stop focus timer'],
  'break-start': ['take a break', 'start break', 'start a break'],
  'settings-open': ['open settings'],
  'cat-sleep': ['go to sleep', 'sleep'],
  'cat-wake': ['wake up'],
  'cat-meow': ['meow'],
  'cat-joke': ['tell me a joke'],
  'help': ['help', 'what can you do'],
  'monitor-stop': ['stop watching', 'stop monitoring'],
  'quiet-on': ['quiet mode on', 'enable quiet mode'],
  'quiet-off': ['quiet mode off', 'disable quiet mode'],
  'mute-on': ['mute', 'mute on'],
  'mute-off': ['unmute', 'mute off'],
};

const PHRASE_COMMANDS = new Map<string, VoiceCommand>();
for (const command of Object.keys(COMMAND_ALIASES) as VoiceCommand[]) {
  for (const phrase of COMMAND_ALIASES[command]) PHRASE_COMMANDS.set(phrase, command);
}

export function parseVoiceCommand(text: unknown): VoiceCommand | null {
  if (typeof text !== 'string' || text.length > MAX_VOICE_TEXT_LENGTH) return null;
  // Do not flatten multiple lines or strip executable punctuation into a command.
  if (/[\u0000-\u0008\u000a-\u001f\u007f]/.test(text)) return null;
  let phrase = text.trim().toLowerCase().replace(/[ \t]+/g, ' ');
  phrase = phrase.replace(/^(?:tilly|codepet)(?:,)? /, '');
  // A recognizer may add a single sentence-ending mark. Everything else must match.
  phrase = phrase.replace(/[.!?]$/, '').trim();
  if (!/^[a-z ]+$/.test(phrase)) return null;
  return PHRASE_COMMANDS.get(phrase) ?? null;
}

/** Fresh grammar phrases, including the two optional anchored pet-name prefixes. */
export function getCommandPhrases(): string[] {
  const phrases = [...PHRASE_COMMANDS.keys()];
  return [...phrases, ...phrases.map((phrase) => `Tilly ${phrase}`), ...phrases.map((phrase) => `CodePet ${phrase}`)];
}

export function isVoiceListenRequest(request: unknown): request is VoiceListenRequest {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return false;
  const candidate = request as Partial<VoiceListenRequest>;
  return candidate.consent === true && (candidate.mode === 'commands' || candidate.mode === 'dictation');
}

export function validateVoiceListenRequest(request: unknown): VoiceListenRequest {
  if (!isVoiceListenRequest(request)) {
    throw new Error('Listening requires explicit one-time microphone consent and a valid speech mode.');
  }
  return { consent: true, mode: request.mode };
}
