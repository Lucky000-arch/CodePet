import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WindowsVoiceService } from './voice';

class FakeProcess extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  input = '';
  killed = false;
  constructor() { super(); this.stdin.on('data', (chunk) => { this.input += String(chunk); }); }
  kill() { this.killed = true; queueMicrotask(() => this.emit('close', 1)); return true; }
  reply(value: unknown) { this.stdout.write(JSON.stringify({ ok: true, value })); this.emit('close', 0); }
}

function fixture() {
  const children: FakeProcess[] = [];
  const launch = vi.fn(() => { const child = new FakeProcess(); children.push(child); return child; });
  const service = new WindowsVoiceService({ platform: 'win32', systemRoot: 'C:\\Windows', spawn: launch as unknown as typeof spawn });
  return { children, launch, service };
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
afterEach(() => vi.useRealTimers());

describe('offline Windows speech process boundary (no microphone in tests)', () => {
  it('never starts a process for missing consent', async () => {
    const { service, launch } = fixture();
    await expect(service.listen({ consent: false, mode: 'commands' })).rejects.toThrow(/consent/);
    expect(launch).not.toHaveBeenCalled();
    service.dispose();
  });
  it('queries capabilities without opening an input device', async () => {
    const { service, children } = fixture();
    const request = service.capabilities();
    expect(JSON.parse(children[0].input)).toEqual({ operation: 'capabilities' });
    children[0].reply({ recognition: true, synthesis: true, language: 'en-US', voices: ['Local voice'] });
    expect((await request).recognition).toBe(true);
    service.dispose();
  });
  it('passes speech text only as literal JSON on stdin with no shell', async () => {
    const { service, launch, children } = fixture();
    const text = 'Quotes " and $(not-a-command); remain plain spoken text.';
    const request = service.speak(text);
    await flush();
    const args = launch.mock.calls[0] as unknown as [string, string[], { shell: boolean; windowsHide: boolean }];
    expect(args[0]).toMatch(/System32.*powershell\.exe$/);
    expect(args[1]).toContain('-EncodedCommand');
    expect(args[1].join(' ')).not.toContain(text);
    expect(args[2].shell).toBe(false);
    expect(JSON.parse(children[0].input)).toEqual({ operation: 'speak', text });
    children[0].reply({ spoken: true });
    await request;
    service.dispose();
  });
  it('returns low confidence for review rather than dispatching operations', async () => {
    const { service, children } = fixture();
    const request = service.listen({ consent: true, mode: 'commands' });
    await flush();
    expect(JSON.parse(children[0].input).phrases).toContain('Tilly start focus');
    children[0].reply({ status: 'recognized', text: 'start focus', confidence: 0.3, language: 'en-US' });
    expect(await request).toEqual({ status: 'recognized', text: 'start focus', confidence: 0.3, language: 'en-US' });
    expect(children).toHaveLength(1);
    service.dispose();
  });
  it('rejects overlapping captures and waits for cancellation before replacement', async () => {
    const { service, children } = fixture();
    const first = service.listen({ consent: true, mode: 'commands' });
    await flush();
    await expect(service.listen({ consent: true, mode: 'dictation' })).rejects.toThrow(/already listening/);
    service.cancel();
    const second = service.listen({ consent: true, mode: 'dictation' });
    expect(children).toHaveLength(1);
    expect((await first).status).toBe('cancelled');
    await flush();
    expect(children[0].killed).toBe(true);
    children[1].reply({ status: 'no-speech', text: '', confidence: 0, language: 'en-US' });
    expect((await second).status).toBe('no-speech');
    service.dispose();
  });
  it('stops capture at the 12-second watchdog and removes child listeners', async () => {
    vi.useFakeTimers();
    const { service, children } = fixture();
    const request = service.listen({ consent: true, mode: 'commands' });
    await flush();
    await vi.advanceTimersByTimeAsync(12_001);
    expect((await request).status).toBe('no-speech');
    expect(children[0].killed).toBe(true);
    expect(children[0].listenerCount('close')).toBe(0);
    expect(children[0].stdout.listenerCount('data')).toBe(0);
    service.dispose();
  });
  it('caps helper output and exposes no raw stderr or transcript on failure', async () => {
    const { service, children } = fixture();
    const request = service.listen({ consent: true, mode: 'commands' });
    const result = expect(request).rejects.toThrow('too much data');
    await flush();
    children[0].stderr.write('private error'.repeat(6000));
    await result;
    expect(children[0].killed).toBe(true);
    service.dispose();
  });
  it('never starts recognition after disposal, or on unsupported platforms', async () => {
    const { service, launch } = fixture();
    service.dispose();
    await expect(service.listen({ consent: true, mode: 'commands' })).rejects.toThrow(/closing/);
    expect(launch).not.toHaveBeenCalled();
    const nonWindows = new WindowsVoiceService({ platform: 'linux', spawn: launch as unknown as typeof spawn });
    expect((await nonWindows.capabilities()).recognition).toBe(false);
    expect(launch).not.toHaveBeenCalled();
    nonWindows.dispose();
  });
});
