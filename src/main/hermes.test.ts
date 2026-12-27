import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApprovedCommandRunner,
  HERMES_ARGV,
  HermesError,
  HermesRunner,
  isAllowedHermesToolCall,
  validateHermesRequest,
} from './hermes';

class FakeProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  input = '';
  killed = false;

  constructor() {
    super();
    this.stdin.on('data', (chunk) => { this.input += String(chunk); });
  }

  kill(): boolean {
    this.killed = true;
    queueMicrotask(() => this.emit('close', 1));
    return true;
  }

  reply(value: unknown): void {
    this.replyRaw(JSON.stringify(value));
  }

  replyRaw(value: string, code = 0): void {
    this.stdout.write(value);
    queueMicrotask(() => this.emit('close', code));
  }
}

function fixture(overrides: Partial<ConstructorParameters<typeof HermesRunner>[0]> = {}) {
  const project = mkdtempSync(join(tmpdir(), 'codepet-hermes-'));
  const children: FakeProcess[] = [];
  const launch = vi.fn(() => {
    const child = new FakeProcess();
    children.push(child);
    return child;
  });
  const runner = new HermesRunner({
    executablePath: join(project, 'hermes.exe'),
    approvedDirectories: [project],
    spawn: launch as unknown as typeof spawn,
    ...overrides,
  });
  return { project, children, launch, runner };
}

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const cleanupDirectories: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const directory of cleanupDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('Hermes process safety boundary', () => {
  it('validates fixed absolute executable and request paths', () => {
    const project = mkdtempSync(join(tmpdir(), 'codepet-hermes-'));
    cleanupDirectories.push(project);

    expect(() => new HermesRunner({ executablePath: 'hermes.exe', approvedDirectories: [project] })).toThrow(HermesError);
    expect(() => new HermesRunner({ executablePath: join(project, 'hermes.exe'), approvedDirectories: ['project'] })).toThrow(HermesError);
    expect(() => validateHermesRequest({ prompt: '', cwd: project })).toThrow(HermesError);
    expect(() => validateHermesRequest({ prompt: 'hello', cwd: 'project' })).toThrow(HermesError);
  });

  it('constrains cwd and launches with shell:false and a fixed argv array', async () => {
    const { project, children, launch, runner } = fixture();
    cleanupDirectories.push(project);
    const prompt = 'Read this literal source: $(do-not-run); secret=do-not-log';
    const request = runner.run({ prompt, cwd: project });
    await flush();

    const [executable, argv, options] = launch.mock.calls[0] as unknown as [string, string[], { cwd: string; shell: boolean; stdio: string }];
    expect(executable).toBe(join(project, 'hermes.exe'));
    expect(Array.isArray(argv)).toBe(true);
    expect(argv).toEqual([...HERMES_ARGV]);
    expect(argv.join(' ')).not.toContain(prompt);
    expect(options).toMatchObject({ cwd: resolve(project), shell: false, stdio: 'pipe' });
    expect(children[0].input).toContain('Return exactly one JSON object and no markdown.');
    expect(children[0].input).toContain(prompt);

    children[0].reply({ text: 'Ready', toolCalls: [] });
    await expect(request).resolves.toEqual({ text: 'Ready', toolCalls: [] });

    const outside = mkdtempSync(join(tmpdir(), 'codepet-hermes-outside-'));
    cleanupDirectories.push(outside);
    await expect(runner.run({ prompt: 'no', cwd: outside })).rejects.toMatchObject({ code: 'cwd-not-approved' });
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('stops a child at the bounded timeout and cleans listeners', async () => {
    vi.useFakeTimers();
    const { project, children, runner } = fixture({ timeoutMs: 25 });
    cleanupDirectories.push(project);
    const request = runner.run({ prompt: 'wait', cwd: project });
    const result = expect(request).rejects.toMatchObject({ code: 'timeout' });
    await flush();
    await vi.advanceTimersByTimeAsync(26);

    await result;
    expect(children[0].killed).toBe(true);
    expect(children[0].listenerCount('close')).toBe(0);
    expect(children[0].stdout.listenerCount('data')).toBe(0);
    expect(children[0].stderr.listenerCount('data')).toBe(0);
  });

  it('bounds stdout and stderr without exposing their contents', async () => {
    const { project, children, runner } = fixture({ maxStdoutBytes: 8, maxStderrBytes: 8 });
    cleanupDirectories.push(project);
    const stdoutRequest = runner.run({ prompt: 'stdout', cwd: project });
    await flush();
    children[0].stdout.write('private-output');
    await expect(stdoutRequest).rejects.toMatchObject({ code: 'output-limit' });
    expect(children[0].killed).toBe(true);

    const stderrRequest = runner.run({ prompt: 'stderr', cwd: project });
    await flush();
    children[1].stderr.write('private-error');
    const stderrError = await stderrRequest.catch((error: unknown) => error);
    expect(stderrError).toMatchObject({ code: 'output-limit' });
    expect(stderrError).not.toHaveProperty('message', expect.stringContaining('private-error'));
    expect(children[1].killed).toBe(true);
  });

  it('cancels cleanly through AbortSignal and does not spawn after pre-cancellation', async () => {
    const first = fixture();
    cleanupDirectories.push(first.project);
    const controller = new AbortController();
    const request = first.runner.run({ prompt: 'cancel me', cwd: first.project }, { signal: controller.signal });
    await flush();
    controller.abort();
    await expect(request).rejects.toMatchObject({ code: 'cancelled' });
    expect(first.children[0].killed).toBe(true);
    expect(first.children[0].listenerCount('close')).toBe(0);

    const second = fixture();
    cleanupDirectories.push(second.project);
    const alreadyCancelled = new AbortController();
    alreadyCancelled.abort();
    await expect(second.runner.run({ prompt: 'do not start', cwd: second.project }, { signal: alreadyCancelled.signal }))
      .rejects.toMatchObject({ code: 'cancelled' });
    expect(second.launch).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON and invalid response shapes', async () => {
    const malformed = fixture();
    cleanupDirectories.push(malformed.project);
    const malformedRequest = malformed.runner.run({ prompt: 'malformed', cwd: malformed.project });
    await flush();
    malformed.children[0].replyRaw('{not-json');
    await expect(malformedRequest).rejects.toMatchObject({ code: 'invalid-response' });

    const invalidShape = fixture();
    cleanupDirectories.push(invalidShape.project);
    const invalidRequest = invalidShape.runner.run({ prompt: 'shape', cwd: invalidShape.project });
    await flush();
    invalidShape.children[0].reply({ ok: true });
    await expect(invalidRequest).rejects.toMatchObject({ code: 'invalid-response' });
  });

  it('returns exact allowlisted tool proposals without executing them', async () => {
    const { project, children, launch, runner } = fixture();
    cleanupDirectories.push(project);
    const request = runner.run({ prompt: 'check the project', cwd: project });
    await flush();
    children[0].reply({ text: 'I can check status.', toolCalls: [{ command: 'git', args: ['status'] }] });

    await expect(request).resolves.toEqual({
      text: 'I can check status.',
      toolCalls: [{ command: 'git', args: ['status'] }],
    });
    expect(isAllowedHermesToolCall({ command: 'git', args: ['status'] })).toBe(true);
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('canonicalizes Hermes compact command proposals into executable and argv entries', async () => {
    const { project, children, runner } = fixture();
    cleanupDirectories.push(project);
    const request = runner.run({ prompt: 'run the tests', cwd: project });
    await flush();
    children[0].reply({ text: 'Running tests.', toolCalls: [{ command: 'npm test', args: [] }] });

    await expect(request).resolves.toEqual({
      text: 'Running tests.',
      toolCalls: [{ command: 'npm', args: ['test'] }],
    });
    expect(isAllowedHermesToolCall({ command: 'npm test', args: [] })).toBe(true);
    expect(isAllowedHermesToolCall({ command: 'npm run test', args: [] })).toBe(false);
  });

  it('rejects model tool calls outside the explicit read-only allowlist', async () => {
    const { project, children, runner } = fixture();
    cleanupDirectories.push(project);
    const request = runner.run({ prompt: 'change files', cwd: project });
    await flush();
    children[0].reply({ text: 'No.', toolCalls: [{ command: 'rm', args: ['-rf', '.'] }] });

    await expect(request).rejects.toMatchObject({ code: 'tool-not-allowed' });
    expect(isAllowedHermesToolCall({ command: 'npm', args: ['run', 'test'] })).toBe(false);
    expect(isAllowedHermesToolCall({ command: 'git', args: ['status', '--short'] })).toBe(false);
  });

  it('runs only an exact approved command with shell disabled and bounded project cwd', async () => {
    const { project, children, launch } = fixture();
    cleanupDirectories.push(project);
    const runner = new ApprovedCommandRunner({
      approvedDirectories: [project],
      spawn: launch as unknown as typeof spawn,
    });
    const request = runner.run({ command: 'npm', args: ['test'] }, project);
    await flush();

    const [executable, argv, options] = launch.mock.calls[0] as unknown as [string, string[], { cwd: string; shell: boolean }];
    if (process.platform === 'win32') {
      const expectedComSpec = process.env.ComSpec
        ?? `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\cmd.exe`;
      expect(executable.toLowerCase()).toBe(expectedComSpec.toLowerCase());
      expect(argv).toEqual(['/d', '/s', '/c', 'npm.cmd', 'test']);
    } else {
      expect(executable).toBe('npm');
      expect(argv).toEqual(['test']);
    }
    expect(options).toMatchObject({ cwd: resolve(project), shell: false });
    children[0].replyRaw('passed\n');
    await expect(request).resolves.toMatchObject({
      command: 'npm', args: ['test'], cwd: resolve(project), stdout: 'passed\n', exitCode: 0,
    });

    await expect(runner.run({ command: 'npm', args: ['run', 'test'] }, project)).rejects.toMatchObject({ code: 'tool-not-allowed' });
    expect(launch).toHaveBeenCalledTimes(1);
  });
});
