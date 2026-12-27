import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

/**
 * The only arguments passed to Hermes. CodePet uses the supported one-shot CLI
 * query mode, disables custom rules, and passes an intentionally empty toolset
 * sentinel. Hermes may explain a proposed command in its response, but it is
 * never given a tool that can execute it.
 */
export const HERMES_ARGV = Object.freeze([
  'chat', '--query-file', '-', '--oneshot', '-Q', '--ignore-rules',
  '--no-restore-cwd', '--max-turns', '1', '--toolsets', 'none',
] as const);

export const HERMES_LIMITS = Object.freeze({
  maxPromptChars: 32_000,
  maxResponseTextChars: 64_000,
  maxToolCalls: 16,
  maxToolArgs: 8,
  maxToolArgChars: 256,
  defaultTimeoutMs: 30_000,
  maxTimeoutMs: 120_000,
  defaultMaxStdoutBytes: 256 * 1024,
  defaultMaxStderrBytes: 64 * 1024,
  maxOutputBytes: 4 * 1024 * 1024,
});

export type HermesErrorCode =
  | 'invalid-config'
  | 'invalid-request'
  | 'cwd-not-approved'
  | 'cancelled'
  | 'timeout'
  | 'output-limit'
  | 'process-error'
  | 'invalid-response'
  | 'tool-not-allowed';

const ERROR_MESSAGES: Record<HermesErrorCode, string> = {
  'invalid-config': 'Hermes is not configured with a safe executable and directory boundary.',
  'invalid-request': 'The Hermes request is invalid.',
  'cwd-not-approved': 'The Hermes working directory is not approved.',
  cancelled: 'The Hermes request was cancelled.',
  timeout: 'Hermes took too long and was stopped.',
  'output-limit': 'Hermes returned too much data and was stopped.',
  'process-error': 'Hermes could not complete the request.',
  'invalid-response': 'Hermes returned an unreadable response.',
  'tool-not-allowed': 'Hermes requested a command that is not allowed.',
};

/** Errors have stable, safe-to-display codes and never include child output. */
export class HermesError extends Error {
  constructor(readonly code: HermesErrorCode) {
    super(ERROR_MESSAGES[code]);
    this.name = 'HermesError';
  }
}

export interface HermesRequest {
  readonly prompt: string;
  /** The caller supplies this path; the runner checks it against approvedDirectories. */
  readonly cwd: string;
}

export interface HermesToolCall {
  readonly command: string;
  readonly args: readonly string[];
}

export interface HermesResponse {
  readonly text: string;
  /** Pending proposals only. This module never executes these commands. */
  readonly toolCalls: readonly HermesToolCall[];
}

export interface HermesRunOptions {
  readonly signal?: AbortSignal;
}

export interface HermesRunnerOptions {
  /** A fixed absolute path selected by trusted application configuration. */
  readonly executablePath: string;
  /** Existing project or safe directories in which Hermes may run. */
  readonly approvedDirectories: readonly string[];
  readonly timeoutMs?: number;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  /** Process boundary for tests; never supplied by an IPC payload. */
  readonly spawn?: typeof spawn;
}

/**
 * Exact, read-only proposals that a caller may show for confirmation.
 *
 * The caller remains responsible for asking the user, rechecking the cwd, and
 * spawning a confirmed command. HermesRunner intentionally has no command
 * execution method.
 */
export const HERMES_TOOL_ALLOWLIST = Object.freeze([
  Object.freeze({ command: 'git', args: Object.freeze(['status']) }),
  Object.freeze({ command: 'npm', args: Object.freeze(['test']) }),
  Object.freeze({ command: 'npm', args: Object.freeze(['run', 'build']) }),
  Object.freeze({ command: 'npm', args: Object.freeze(['run', 'lint']) }),
] as const);

type SpawnChild = (
  command: string,
  args: readonly string[],
  options: { cwd: string; shell: false; stdio: 'pipe'; windowsHide: boolean },
) => ChildProcessWithoutNullStreams;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeAbsolutePath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0') && isAbsolute(value);
}

function checkedBound(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= max;
}

function pathWithin(child: string, parent: string): boolean {
  const descendant = relative(parent, child);
  return descendant === '' || (descendant !== '..' && !descendant.startsWith(`..${sep}`) && !isAbsolute(descendant));
}

function canonicalDirectory(path: string, code: HermesErrorCode): string {
  try {
    const stats = lstatSync(path);
    if (!stats.isDirectory() || stats.isSymbolicLink()) throw new HermesError(code);
    return realpathSync.native(path);
  } catch (error) {
    if (error instanceof HermesError) throw error;
    throw new HermesError(code);
  }
}

/** Canonicalize a requested project directory and keep it inside an approved root. */
export function assertApprovedCwd(requestedCwd: string, approvedDirectories: readonly string[]): string {
  const requested = resolve(requestedCwd);
  let canonicalRequested: string;
  try {
    canonicalRequested = canonicalDirectory(requested, 'cwd-not-approved');
  } catch {
    throw new HermesError('cwd-not-approved');
  }
  for (const directory of approvedDirectories) {
    try {
      const canonicalApproved = canonicalDirectory(directory, 'cwd-not-approved');
      if (pathWithin(canonicalRequested, canonicalApproved)) return canonicalRequested;
    } catch {
      // A removed or replaced approved directory is simply not usable.
    }
  }
  throw new HermesError('cwd-not-approved');
}

function validPrompt(prompt: unknown): prompt is string {
  return typeof prompt === 'string'
    && prompt.length > 0
    && prompt.length <= HERMES_LIMITS.maxPromptChars
    && !prompt.includes('\0');
}

/** Validate the request shape without touching the filesystem. */
export function validateHermesRequest(value: unknown): HermesRequest {
  if (!isRecord(value) || !validPrompt(value.prompt) || !safeAbsolutePath(value.cwd)) {
    throw new HermesError('invalid-request');
  }
  return { prompt: value.prompt, cwd: value.cwd };
}

function sameArguments(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/**
 * Hermes sometimes emits the human-readable command as one string, such as
 * { command: 'npm test', args: [] }. Accept only the four exact compact forms
 * and normalize them to the executable-plus-argv representation used by the
 * confirmation and execution boundaries. No general command parsing occurs.
 */
function canonicalAllowedHermesToolCall(command: string, args: readonly string[]): HermesToolCall | null {
  const exact = HERMES_TOOL_ALLOWLIST.find((allowed) => allowed.command === command && sameArguments(allowed.args, args));
  if (exact) return { command: exact.command, args: [...exact.args] };

  const compact = HERMES_TOOL_ALLOWLIST.find((allowed) => args.length === 0
    && command === [allowed.command, ...allowed.args].join(' '));
  return compact ? { command: compact.command, args: [...compact.args] } : null;
}

/** Return true only for one of the four exact, read-only command proposals. */
export function isAllowedHermesToolCall(value: unknown): value is HermesToolCall {
  if (!isRecord(value) || typeof value.command !== 'string' || !Array.isArray(value.args)
    || !value.args.every((arg): arg is string => typeof arg === 'string')) return false;
  const args = value.args as string[];
  return canonicalAllowedHermesToolCall(value.command, args) !== null;
}

/** Validate and copy one model proposal; it still remains pending for confirmation. */
export function validateHermesToolCall(value: unknown): HermesToolCall {
  if (!isRecord(value) || typeof value.command !== 'string' || !Array.isArray(value.args)
    || value.command.length === 0 || value.command.includes('\0')
    || value.args.length > HERMES_LIMITS.maxToolArgs
    || !value.args.every((arg): arg is string => typeof arg === 'string'
      && arg.length <= HERMES_LIMITS.maxToolArgChars && !arg.includes('\0'))
    || Object.hasOwn(value, 'cwd')) {
    throw new HermesError('invalid-response');
  }
  const canonical = canonicalAllowedHermesToolCall(value.command, value.args as string[]);
  if (!canonical) throw new HermesError('tool-not-allowed');
  return canonical;
}

/** Validate the small JSON protocol returned by Hermes. */
export function validateHermesResponse(value: unknown): HermesResponse {
  if (!isRecord(value) || typeof value.text !== 'string'
    || value.text.length > HERMES_LIMITS.maxResponseTextChars) {
    throw new HermesError('invalid-response');
  }
  const rawToolCalls = value.toolCalls ?? value.tool_calls ?? [];
  if (!Array.isArray(rawToolCalls) || rawToolCalls.length > HERMES_LIMITS.maxToolCalls) {
    throw new HermesError('invalid-response');
  }
  return {
    text: value.text,
    toolCalls: rawToolCalls.map((call) => validateHermesToolCall(call)),
  };
}

function requestBody(request: HermesRequest): string {
  // Keep the protocol deliberately small. The process cwd supplies project context;
  // including it in the payload would duplicate a path the model must not control.
  // Hermes' CLI currently accepts text on --query-file stdin, so ask the model for
  // a strict JSON envelope and validate it again after the process exits.
  return [
    'You are CodePet\'s local coding assistant. Return exactly one JSON object and no markdown.',
    'The JSON schema is {"text": string, "toolCalls": [{"command": string, "args": string[]}]}.',
    'toolCalls are pending proposals only. Use an empty toolCalls array unless the user explicitly asks for one of the approved read-only commands.',
    'The only approved proposals are: git status; npm test; npm run build; npm run lint.',
    'Do not include cwd, shell syntax, or any other command fields.',
    `User request:\n${request.prompt}`,
  ].join('\n\n');
}

function parseHermesOutput(raw: string): unknown {
  const trimmed = raw.replace(/^\uFEFF/, '').trim();
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    // Quiet CLI versions can append a session line after the final answer, and
    // models may pretty-print the object. Only recover the outermost JSON object;
    // schema validation below still rejects every other shape.
    const firstObject = trimmed.indexOf('{');
    const lastObject = trimmed.lastIndexOf('}');
    if (firstObject < 0 || lastObject <= firstObject) throw new HermesError('invalid-response');
    try { return JSON.parse(trimmed.slice(firstObject, lastObject + 1)) as unknown; }
    catch { throw new HermesError('invalid-response'); }
  }
}

export class HermesRunner {
  private readonly spawnChild: SpawnChild;
  private readonly executablePath: string;
  private readonly approvedDirectories: readonly string[];
  private readonly timeoutMs: number;
  private readonly maxStdoutBytes: number;
  private readonly maxStderrBytes: number;

  constructor(options: HermesRunnerOptions) {
    if (!safeAbsolutePath(options?.executablePath) || !Array.isArray(options?.approvedDirectories)
      || options.approvedDirectories.length === 0
      || !options.approvedDirectories.every((directory) => safeAbsolutePath(directory))) {
      throw new HermesError('invalid-config');
    }
    const timeoutMs = options.timeoutMs ?? HERMES_LIMITS.defaultTimeoutMs;
    const maxStdoutBytes = options.maxStdoutBytes ?? HERMES_LIMITS.defaultMaxStdoutBytes;
    const maxStderrBytes = options.maxStderrBytes ?? HERMES_LIMITS.defaultMaxStderrBytes;
    if (!checkedBound(timeoutMs, HERMES_LIMITS.maxTimeoutMs)
      || !checkedBound(maxStdoutBytes, HERMES_LIMITS.maxOutputBytes)
      || !checkedBound(maxStderrBytes, HERMES_LIMITS.maxOutputBytes)) {
      throw new HermesError('invalid-config');
    }
    this.executablePath = resolve(options.executablePath);
    this.approvedDirectories = options.approvedDirectories.map((directory) => resolve(directory));
    this.timeoutMs = timeoutMs;
    this.maxStdoutBytes = maxStdoutBytes;
    this.maxStderrBytes = maxStderrBytes;
    this.spawnChild = (options.spawn ?? spawn) as SpawnChild;
  }

  /**
   * Ask Hermes for a response. Any toolCalls in the result are proposals for a
   * confirmation UI; this method never launches git, npm, or another tool.
   */
  async run(request: HermesRequest, options: HermesRunOptions = {}): Promise<HermesResponse> {
    const validRequest = validateHermesRequest(request);
    const cwd = this.approvedCwd(validRequest.cwd);
    const signal = options.signal;
    if (signal?.aborted) throw new HermesError('cancelled');

    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawnChild(this.executablePath, [...HERMES_ARGV], {
        cwd,
        shell: false,
        stdio: 'pipe',
        windowsHide: true,
      });
    } catch {
      throw new HermesError('process-error');
    }

    return new Promise<HermesResponse>((resolveResult, rejectResult) => {
      let settled = false;
      let stdoutBytes = 0;
      let stderrBytes = 0;
      const stdout: Buffer[] = [];
      let timeout: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        if (timeout) clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
        child.removeListener('error', onChildError);
        child.removeListener('close', onClose);
        child.stdin.removeListener('error', onStreamError);
        child.stdout.removeListener('data', onStdout);
        child.stdout.removeListener('error', onStreamError);
        child.stderr.removeListener('data', onStderr);
        child.stderr.removeListener('error', onStreamError);
      };

      const finish = (error?: HermesError, result?: HermesResponse) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) rejectResult(error);
        else resolveResult(result!);
      };

      const stop = (code: HermesErrorCode) => {
        if (settled) return;
        finish(new HermesError(code));
        try { child.kill(); } catch { /* The child is already gone. */ }
      };

      const onAbort = () => stop('cancelled');
      const onChildError = () => stop('process-error');
      const onStreamError = () => stop('process-error');
      const onStdout = (chunk: Buffer | string) => {
        if (settled) return;
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        stdoutBytes += buffer.length;
        if (stdoutBytes > this.maxStdoutBytes) { stop('output-limit'); return; }
        stdout.push(buffer);
      };
      const onStderr = (chunk: Buffer | string) => {
        if (settled) return;
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        stderrBytes += buffer.length;
        if (stderrBytes > this.maxStderrBytes) stop('output-limit');
        // stderr is counted but never retained, logged, or exposed to callers.
      };
      const onClose = (code: number | null) => {
        if (settled) return;
        if (code !== 0) { stop('process-error'); return; }
        try {
           const raw = Buffer.concat(stdout).toString('utf8');
           finish(undefined, validateHermesResponse(parseHermesOutput(raw)));
        } catch (error) {
          finish(error instanceof HermesError ? error : new HermesError('invalid-response'));
        }
      };

      child.once('error', onChildError);
      child.once('close', onClose);
      child.stdin.on('error', onStreamError);
      child.stdout.on('data', onStdout);
      child.stdout.on('error', onStreamError);
      child.stderr.on('data', onStderr);
      child.stderr.on('error', onStreamError);
      signal?.addEventListener('abort', onAbort, { once: true });
      timeout = setTimeout(() => stop('timeout'), this.timeoutMs);
      timeout.unref?.();

      if (signal?.aborted) { onAbort(); return; }
      try { child.stdin.end(requestBody(validRequest), 'utf8'); }
      catch { stop('process-error'); }
    });
  }

  private approvedCwd(requestedCwd: string): string {
    return assertApprovedCwd(requestedCwd, this.approvedDirectories);
  }
}

export interface ApprovedCommandResult {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export interface ApprovedCommandRunnerOptions {
  readonly approvedDirectories: readonly string[];
  readonly timeoutMs?: number;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  /** Process boundary for tests; never supplied by an IPC payload. */
  readonly spawn?: typeof spawn;
}

function windowsCommandInterpreter(): string {
  const configured = process.env.ComSpec;
  if (configured && isAbsolute(configured)) return configured;
  const systemRoot = process.env.SystemRoot;
  if (systemRoot && isAbsolute(systemRoot)) return resolve(systemRoot, 'System32', 'cmd.exe');
  return 'C:\\Windows\\System32\\cmd.exe';
}

function approvedCommandLaunch(toolCall: HermesToolCall): { executable: string; args: readonly string[] } {
  if (process.platform === 'win32' && toolCall.command === 'npm') {
    // npm is installed as a .cmd shim on Windows. Invoke that fixed shim through
    // the fixed system command interpreter, while keeping Node's shell option
    // disabled and passing every token as a separate argv entry.
    return {
      executable: windowsCommandInterpreter(),
      args: ['/d', '/s', '/c', 'npm.cmd', ...toolCall.args],
    };
  }
  return {
    executable: process.platform === 'win32' ? `${toolCall.command}.exe` : toolCall.command,
    args: [...toolCall.args],
  };
}

/**
 * Executes only a previously validated exact allowlist entry. The caller must
 * enforce its explicit confirmation boundary; model output alone is never
 * enough to reach this method.
 */
export class ApprovedCommandRunner {
  private readonly spawnChild: SpawnChild;
  private readonly approvedDirectories: readonly string[];
  private readonly timeoutMs: number;
  private readonly maxStdoutBytes: number;
  private readonly maxStderrBytes: number;

  constructor(options: ApprovedCommandRunnerOptions) {
    if (!Array.isArray(options?.approvedDirectories) || options.approvedDirectories.length === 0
      || !options.approvedDirectories.every((directory) => safeAbsolutePath(directory))) {
      throw new HermesError('invalid-config');
    }
    const timeoutMs = options.timeoutMs ?? HERMES_LIMITS.defaultTimeoutMs;
    const maxStdoutBytes = options.maxStdoutBytes ?? HERMES_LIMITS.defaultMaxStdoutBytes;
    const maxStderrBytes = options.maxStderrBytes ?? HERMES_LIMITS.defaultMaxStderrBytes;
    if (!checkedBound(timeoutMs, HERMES_LIMITS.maxTimeoutMs)
      || !checkedBound(maxStdoutBytes, HERMES_LIMITS.maxOutputBytes)
      || !checkedBound(maxStderrBytes, HERMES_LIMITS.maxOutputBytes)) {
      throw new HermesError('invalid-config');
    }
    this.approvedDirectories = options.approvedDirectories.map((directory) => resolve(directory));
    this.timeoutMs = timeoutMs;
    this.maxStdoutBytes = maxStdoutBytes;
    this.maxStderrBytes = maxStderrBytes;
    this.spawnChild = (options.spawn ?? spawn) as SpawnChild;
  }

  async run(value: unknown, cwd: string, options: HermesRunOptions = {}): Promise<ApprovedCommandResult> {
    const toolCall = validateHermesToolCall(value);
    const approvedCwd = assertApprovedCwd(cwd, this.approvedDirectories);
    const signal = options.signal;
    if (signal?.aborted) throw new HermesError('cancelled');

    const launch = approvedCommandLaunch(toolCall);
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawnChild(launch.executable, launch.args, {
        cwd: approvedCwd,
        shell: false,
        stdio: 'pipe',
        windowsHide: true,
      });
    } catch {
      throw new HermesError('process-error');
    }

    return new Promise<ApprovedCommandResult>((resolveResult, rejectResult) => {
      let settled = false;
      let stdoutBytes = 0;
      let stderrBytes = 0;
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let timeout: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        if (timeout) clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
        child.removeListener('error', onChildError);
        child.removeListener('close', onClose);
        child.stdout.removeListener('data', onStdout);
        child.stdout.removeListener('error', onStreamError);
        child.stderr.removeListener('data', onStderr);
        child.stderr.removeListener('error', onStreamError);
      };
      const finish = (error?: HermesError, result?: ApprovedCommandResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) rejectResult(error);
        else resolveResult(result!);
      };
      const stop = (code: HermesErrorCode) => {
        if (settled) return;
        finish(new HermesError(code));
        try { child.kill(); } catch { /* The child is already gone. */ }
      };
      const onAbort = () => stop('cancelled');
      const onChildError = () => stop('process-error');
      const onStreamError = () => stop('process-error');
      const onStdout = (chunk: Buffer | string) => {
        if (settled) return;
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        stdoutBytes += buffer.length;
        if (stdoutBytes > this.maxStdoutBytes) { stop('output-limit'); return; }
        stdout.push(buffer);
      };
      const onStderr = (chunk: Buffer | string) => {
        if (settled) return;
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        stderrBytes += buffer.length;
        if (stderrBytes > this.maxStderrBytes) { stop('output-limit'); return; }
        stderr.push(buffer);
      };
      const onClose = (code: number | null) => {
        if (settled) return;
        finish(undefined, {
          command: toolCall.command,
          args: [...toolCall.args],
          cwd: approvedCwd,
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
          exitCode: typeof code === 'number' ? code : -1,
        });
      };

      child.once('error', onChildError);
      child.once('close', onClose);
      child.stdout.on('data', onStdout);
      child.stdout.on('error', onStreamError);
      child.stderr.on('data', onStderr);
      child.stderr.on('error', onStreamError);
      signal?.addEventListener('abort', onAbort, { once: true });
      timeout = setTimeout(() => stop('timeout'), this.timeoutMs);
      timeout.unref?.();
      if (signal?.aborted) { onAbort(); return; }
      try { child.stdin.end(); } catch { stop('process-error'); }
    });
  }
}
