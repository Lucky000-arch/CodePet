import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { win32 } from 'node:path';
import {
  getCommandPhrases,
  MAX_SPOKEN_TEXT_LENGTH,
  MAX_VOICE_TEXT_LENGTH,
  validateVoiceListenRequest,
  type VoiceCapabilities,
  type VoiceRecognition,
} from '../shared/voice';

const OUTPUT_LIMIT_BYTES = 64 * 1024;
const LISTEN_TIMEOUT_MS = 12_000;
const CAPABILITIES_TIMEOUT_MS = 10_000;
const SPEAK_TIMEOUT_MS = 60_000;

// This source and the command-line arguments are constant. All request data travels
// through JSON on stdin; recognized words are never evaluated or used as arguments.
const WINDOWS_SPEECH_SOURCE = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$recognizer = $null
$synthesizer = $null
$failureCode = 'speech-unavailable'

function Write-Result($value) {
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject $value -Compress -Depth 6))
}

function Get-LocalRecognizer {
  $installed = @([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers())
  foreach ($info in $installed) {
    if ($info.Culture.Name -eq 'en-US') { return $info }
  }
  foreach ($info in $installed) {
    if ($info.Culture.Name -like 'en-*') { return $info }
  }
  foreach ($info in $installed) {
    if ($info.Culture.Name -eq [System.Globalization.CultureInfo]::CurrentUICulture.Name) { return $info }
  }
  if ($installed.Count -gt 0) { return $installed[0] }
  return $null
}

try {
  $raw = [Console]::In.ReadToEnd()
  if ($raw.Length -gt 32768) { $failureCode = 'invalid-request'; throw 'Invalid request' }
  $request = ConvertFrom-Json -InputObject $raw
  Add-Type -AssemblyName System.Speech

  if ($request.operation -ceq 'capabilities') {
    # Enumerating recognizers and voices does not open an audio input device.
    $info = $null
    $voices = @()
    try { $info = Get-LocalRecognizer } catch { }
    try {
      $synthesizer = [System.Speech.Synthesis.SpeechSynthesizer]::new()
      $voices = @($synthesizer.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo.Name })
    } catch { }
    $language = $null
    if ($null -ne $info) { $language = $info.Culture.Name }
    Write-Result @{ ok = $true; value = @{
      recognition = ($null -ne $info); synthesis = ($voices.Count -gt 0)
      language = $language; voices = @($voices); message = $null
    } }
  } elseif ($request.operation -ceq 'listen') {
    $failureCode = 'invalid-request'
    if ($request.consent -isnot [bool] -or $request.consent -ne $true) { throw 'Consent required' }
    if ($request.mode -cne 'commands' -and $request.mode -cne 'dictation') { throw 'Invalid mode' }
    $failureCode = 'no-recognizer'
    $info = Get-LocalRecognizer
    if ($null -eq $info) { throw 'No recognizer' }
    $failureCode = 'recognition-failed'
    $recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::new($info)
    if ($request.mode -ceq 'commands') {
      $failureCode = 'invalid-request'
      if ($request.phrases -isnot [array] -or $request.phrases.Count -lt 1 -or $request.phrases.Count -gt 256) { throw 'Invalid grammar' }
      foreach ($phrase in $request.phrases) {
        if ($phrase -isnot [string] -or $phrase.Length -gt 80 -or $phrase -notmatch '^[a-zA-Z ]+$') { throw 'Invalid phrase' }
      }
      $failureCode = 'recognition-failed'
      $choices = [System.Speech.Recognition.Choices]::new()
      $choices.Add([string[]]$request.phrases)
      $builder = [System.Speech.Recognition.GrammarBuilder]::new()
      $builder.Culture = $info.Culture
      $builder.Append($choices)
      $recognizer.LoadGrammar([System.Speech.Recognition.Grammar]::new($builder))
    } else {
      $recognizer.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    }
    $recognizer.InitialSilenceTimeout = [TimeSpan]::FromSeconds(6)
    $recognizer.BabbleTimeout = [TimeSpan]::FromSeconds(6)
    $recognizer.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(700)
    $recognizer.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromSeconds(1)
    $failureCode = 'input-unavailable'
    # This is the only place in the script where the microphone is opened.
    $recognizer.SetInputToDefaultAudioDevice()
    $failureCode = 'recognition-failed'
    $result = $recognizer.Recognize([TimeSpan]::FromSeconds(6))
    if ($null -eq $result) {
      Write-Result @{ ok = $true; value = @{ status = 'no-speech'; text = ''; confidence = 0; language = $info.Culture.Name } }
    } else {
      $failureCode = 'utterance-too-long'
      if ($result.Text.Length -gt 500) { throw 'Utterance too long' }
      Write-Result @{ ok = $true; value = @{ status = 'recognized'; text = $result.Text; confidence = [double]$result.Confidence; language = $info.Culture.Name } }
    }
  } elseif ($request.operation -ceq 'speak') {
    $failureCode = 'invalid-speech'
    if ($request.text -isnot [string] -or $request.text.Length -gt 600 -or $request.text.Trim().Length -eq 0) { throw 'Invalid text' }
    $failureCode = 'no-voices'
    $synthesizer = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    $enabledVoices = @($synthesizer.GetInstalledVoices() | Where-Object { $_.Enabled })
    if ($enabledVoices.Count -eq 0) { throw 'No voices' }
    $failureCode = 'synthesis-failed'
    $synthesizer.SetOutputToDefaultAudioDevice()
    # Speak is plain text, not SSML or executable PowerShell.
    $synthesizer.Speak([string]$request.text)
    Write-Result @{ ok = $true; value = @{ spoken = $true } }
  } else {
    $failureCode = 'invalid-request'
    throw 'Invalid operation'
  }
} catch {
  # Never return exception details, recognized text, device paths, or input JSON.
  Write-Result @{ ok = $false; code = $failureCode }
} finally {
  if ($null -ne $recognizer) { try { $recognizer.Dispose() } catch { } }
  if ($null -ne $synthesizer) { try { $synthesizer.Dispose() } catch { } }
}
`;

const POWERSHELL_ARGUMENTS = [
  '-NoProfile', '-NonInteractive', '-EncodedCommand',
  Buffer.from(WINDOWS_SPEECH_SOURCE, 'utf16le').toString('base64'),
] as const;

const FAILURE_MESSAGES = {
  'speech-unavailable': 'Offline Windows speech services could not be loaded.',
  'no-recognizer': 'No offline Windows speech recognizer is installed. Check Windows language speech settings.',
  'no-voices': 'No enabled Windows speech voice is installed.',
  'input-unavailable': 'The microphone could not be opened. Check the default input device and Windows microphone privacy settings.',
  'recognition-failed': 'Windows could not recognize that utterance. Check the microphone and try one short phrase.',
  'synthesis-failed': 'Windows speech could not play. Check the default audio output device.',
  'invalid-request': 'Listening requires explicit one-time microphone consent and a valid speech mode.',
  'invalid-speech': 'Read-aloud text must contain between 1 and 600 characters.',
  'utterance-too-long': 'That utterance was too long. Try one short sentence of at most 500 characters.',
  'invalid-output': 'Windows speech returned an unreadable result. Please try again.',
  'output-limit': 'Windows speech returned too much data and was stopped.',
  'timeout': 'Windows speech took too long and was stopped.',
  'cancelled': 'Windows speech was cancelled.',
} as const;

type FailureCode = keyof typeof FAILURE_MESSAGES;
class VoiceFailure extends Error {
  constructor(readonly code: FailureCode) { super(FAILURE_MESSAGES[code]); }
}

interface ChildJob { result: Promise<unknown>; cancel: () => void; }
interface Operation {
  cancelled: boolean;
  job: ChildJob | null;
  closed: Promise<void>;
  finish: () => void;
}

function createOperation(): Operation {
  let finish!: () => void;
  const closed = new Promise<void>((resolve) => { finish = resolve; });
  return { cancelled: false, job: null, closed, finish };
}

function cancelOperation(operation: Operation | null): void {
  if (!operation) return;
  operation.cancelled = true;
  operation.job?.cancel();
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function resultValue(reply: unknown): unknown {
  if (!record(reply)) throw new VoiceFailure('invalid-output');
  if (reply.ok === true) return reply.value;
  if (reply.ok === false && typeof reply.code === 'string' && Object.hasOwn(FAILURE_MESSAGES, reply.code)) {
    throw new VoiceFailure(reply.code as FailureCode);
  }
  throw new VoiceFailure('invalid-output');
}

function languageValue(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(value));
}

function unavailable(message: string): VoiceCapabilities {
  return { recognition: false, synthesis: false, language: null, voices: [], message };
}

export interface WindowsVoiceServiceOptions {
  /** Optional process boundary for tests; never supplied by an IPC payload. */
  spawn?: typeof spawn;
  platform?: NodeJS.Platform;
  systemRoot?: string;
}

export class WindowsVoiceService {
  private readonly spawnChild: typeof spawn;
  private readonly platform: NodeJS.Platform;
  private readonly executable: string | null;
  private readonly jobs = new Set<ChildJob>();
  private listening: Operation | null = null;
  private speaking: Operation | null = null;
  private capabilityCheck: Promise<VoiceCapabilities> | null = null;
  private lastLanguage: string | null = null;
  private disposed = false;

  constructor(options: WindowsVoiceServiceOptions = {}) {
    this.spawnChild = options.spawn ?? spawn;
    this.platform = options.platform ?? process.platform;
    const systemRoot = options.systemRoot ?? process.env.SystemRoot ?? 'C:\\Windows';
    this.executable = win32.isAbsolute(systemRoot)
      ? win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : null;
  }

  capabilities(): Promise<VoiceCapabilities> {
    if (this.disposed) return Promise.resolve(unavailable('Offline speech is stopped while CodePet is closing.'));
    if (this.platform !== 'win32') return Promise.resolve(unavailable('Offline speech is available on Windows only.'));
    if (!this.capabilityCheck) {
      this.capabilityCheck = this.readCapabilities().finally(() => { this.capabilityCheck = null; });
    }
    return this.capabilityCheck;
  }

  async listen(request: unknown): Promise<VoiceRecognition> {
    const valid = validateVoiceListenRequest(request);
    this.ensureAvailable();
    const previous = this.listening;
    if (previous && !previous.cancelled) throw new Error('CodePet is already listening. Cancel before starting again.');
    const operation = createOperation();
    this.listening = operation;
    // Avoid recognizing CodePet's own voice. Wait for output-device cleanup too.
    const previousSpeech = this.speaking;
    this.stopSpeaking();
    try {
      await previous?.closed;
      await previousSpeech?.closed;
      if (operation.cancelled || this.disposed) return this.emptyRecognition('cancelled');
      operation.job = this.startJob({ operation: 'listen', ...valid, phrases: getCommandPhrases() }, LISTEN_TIMEOUT_MS);
      const value = resultValue(await operation.job.result);
      if (operation.cancelled || this.disposed) return this.emptyRecognition('cancelled');
      if (!record(value) || (value.status !== 'recognized' && value.status !== 'no-speech')
        || typeof value.text !== 'string' || value.text.length > MAX_VOICE_TEXT_LENGTH
        || typeof value.confidence !== 'number' || !Number.isFinite(value.confidence)
        || value.confidence < 0 || value.confidence > 1 || !languageValue(value.language)) {
        throw new VoiceFailure('invalid-output');
      }
      this.lastLanguage = value.language;
      // Confidence is preserved for review. Recognition never dispatches an action.
      return value.status === 'recognized'
        ? { status: 'recognized', text: value.text, confidence: value.confidence, language: value.language }
        : this.emptyRecognition('no-speech');
    } catch (error) {
      if (operation.cancelled || this.disposed) return this.emptyRecognition('cancelled');
      if (error instanceof VoiceFailure && error.code === 'timeout') return this.emptyRecognition('no-speech');
      throw error instanceof VoiceFailure ? error : new VoiceFailure('recognition-failed');
    } finally {
      operation.finish();
      if (this.listening === operation) this.listening = null;
    }
  }

  cancel(): void { cancelOperation(this.listening); }

  async speak(text: string): Promise<void> {
    if (typeof text !== 'string' || text.length > MAX_SPOKEN_TEXT_LENGTH || !text.trim() || text.includes('\0')) {
      throw new VoiceFailure('invalid-speech');
    }
    this.ensureAvailable();
    if (this.listening && !this.listening.cancelled) throw new Error('Finish listening before reading a reply aloud.');
    const previousListen = this.listening;
    // Latest explicit request wins. Cancelled requests never form a speech queue.
    const previous = this.speaking;
    cancelOperation(previous);
    const operation = createOperation();
    this.speaking = operation;
    try {
      await previous?.closed;
      await previousListen?.closed;
      if (operation.cancelled || this.disposed) return;
      operation.job = this.startJob({ operation: 'speak', text }, SPEAK_TIMEOUT_MS);
      const value = resultValue(await operation.job.result);
      if (operation.cancelled || this.disposed) return;
      if (!record(value) || value.spoken !== true) throw new VoiceFailure('invalid-output');
    } catch (error) {
      if (operation.cancelled || this.disposed) return;
      throw error instanceof VoiceFailure ? error : new VoiceFailure('synthesis-failed');
    } finally {
      operation.finish();
      if (this.speaking === operation) this.speaking = null;
    }
  }

  stopSpeaking(): void { cancelOperation(this.speaking); }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel();
    this.stopSpeaking();
    for (const job of this.jobs) job.cancel();
  }

  private ensureAvailable(): void {
    if (this.disposed) throw new Error('Offline speech is stopped while CodePet is closing.');
    if (this.platform !== 'win32') throw new Error('Offline speech is available on Windows only.');
    if (!this.executable) throw new VoiceFailure('speech-unavailable');
  }

  private emptyRecognition(status: 'cancelled' | 'no-speech'): VoiceRecognition {
    return { status, text: '', confidence: 0, language: this.lastLanguage };
  }

  private async readCapabilities(): Promise<VoiceCapabilities> {
    try {
      const job = this.startJob({ operation: 'capabilities' }, CAPABILITIES_TIMEOUT_MS);
      const value = resultValue(await job.result);
      if (!record(value) || typeof value.recognition !== 'boolean' || typeof value.synthesis !== 'boolean'
        || !languageValue(value.language) || !Array.isArray(value.voices) || value.voices.length > 100
        || !value.voices.every((voice) => typeof voice === 'string' && voice.length <= 200)) {
        throw new VoiceFailure('invalid-output');
      }
      this.lastLanguage = value.language;
      const message = !value.recognition
        ? FAILURE_MESSAGES['no-recognizer']
        : !value.synthesis ? FAILURE_MESSAGES['no-voices']
          : value.language && !value.language.startsWith('en-')
            ? 'Pet command phrases are English; question dictation uses the installed recognizer language.' : null;
      return { recognition: value.recognition, synthesis: value.synthesis, language: value.language, voices: [...value.voices], message };
    } catch (error) {
      return unavailable(error instanceof VoiceFailure ? error.message : FAILURE_MESSAGES['speech-unavailable']);
    }
  }

  private startJob(payload: Record<string, unknown>, timeoutMs: number): ChildJob {
    this.ensureAvailable();
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawnChild(this.executable!, [...POWERSHELL_ARGUMENTS], { shell: false, windowsHide: true, stdio: 'pipe' });
    } catch { throw new VoiceFailure('speech-unavailable'); }

    let resolve!: (value: unknown) => void;
    let reject!: (reason: VoiceFailure) => void;
    const result = new Promise<unknown>((accept, fail) => { resolve = accept; reject = fail; });
    let failure: FailureCode | null = null;
    let bytes = 0;
    const output: Buffer[] = [];
    const stop = (code: FailureCode) => {
      if (failure) return;
      failure = code;
      try { child.kill(); } catch { /* Hold the operation until the child actually closes. */ }
    };
    const job: ChildJob = { result, cancel: () => stop('cancelled') };
    this.jobs.add(job);
    const timeout = setTimeout(() => stop('timeout'), timeoutMs);
    timeout.unref();
    const collect = (chunk: Buffer | string, keep: boolean) => {
      if (failure) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > OUTPUT_LIMIT_BYTES) { stop('output-limit'); return; }
      if (keep) output.push(buffer);
      // stderr is counted but never retained, logged, or exposed to the caller.
    };
    const onOutput = (chunk: Buffer | string) => collect(chunk, true);
    const onErrorOutput = (chunk: Buffer | string) => collect(chunk, false);
    const onProcessError = () => stop('speech-unavailable');
    const onStreamError = () => stop('speech-unavailable');
    const onClose = (code: number | null) => {
      clearTimeout(timeout);
      child.removeListener('error', onProcessError);
      child.removeListener('close', onClose);
      child.stdout.removeListener('data', onOutput);
      child.stderr.removeListener('data', onErrorOutput);
      child.stdin.removeListener('error', onStreamError);
      child.stdout.removeListener('error', onStreamError);
      child.stderr.removeListener('error', onStreamError);
      this.jobs.delete(job);
      if (failure) { reject(new VoiceFailure(failure)); return; }
      if (code !== 0) { reject(new VoiceFailure('speech-unavailable')); return; }
      try { resolve(JSON.parse(Buffer.concat(output).toString('utf8').replace(/^\uFEFF/, '').trim())); }
      catch { reject(new VoiceFailure('invalid-output')); }
    };
    child.on('error', onProcessError);
    child.once('close', onClose);
    child.stdout.on('data', onOutput);
    child.stderr.on('data', onErrorOutput);
    child.stdin.on('error', onStreamError);
    child.stdout.on('error', onStreamError);
    child.stderr.on('error', onStreamError);
    try { child.stdin.end(JSON.stringify(payload), 'utf8'); }
    catch { stop('speech-unavailable'); }
    return job;
  }
}
