import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { _electron, type ElectronApplication, type Page } from 'playwright';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import type { CodePetAPI, Settings } from '../src/shared/contracts';

// Only the test-owned Electron instance is driven; no external browser/desktop
// sessions or real user settings are read or changed.
const require = createRequire(import.meta.url);
const root = resolve('.');
const artifacts = join(root, '.test-artifacts');
let electronApp: ElectronApplication;
let page: Page;
let profile: string;
const errors: string[] = [];

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function updateSettings(patch: Partial<Settings>) {
  await page.evaluate(async (value) => {
    await (window as unknown as { codepet: CodePetAPI }).codepet.updateSettings(value);
  }, patch);
}

async function strokeHead() {
  const rect = await page.locator('.cat-stage').boundingBox();
  expect(rect).not.toBeNull();
  const { x, y, width, height } = rect!;
  const headY = y + height * (80 / 260);
  const left = x + width * (100 / 240);
  const right = x + width * (130 / 240);
  await page.mouse.move(left, headY);
  await page.mouse.down();
  for (const next of [right, left, right]) {
    await wait(100);
    await page.mouse.move(next, headY, { steps: 6 });
  }
  await page.locator('.cat-action-petting').waitFor({ timeout: 8000 });
}

beforeAll(async () => {
  await mkdir(artifacts, { recursive: true });
  profile = await mkdtemp(join(artifacts, 'profile-'));
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined)) as Record<string, string>;
  electronApp = await _electron.launch({
    executablePath: process.env.CODEPET_SMOKE_EXE || require('electron') as string,
    args: [...(process.env.CODEPET_SMOKE_EXE ? [] : ['.']), `--user-data-dir=${profile}`],
    cwd: root,
    env: { ...env, CODEPET_DEV: '0' },
    timeout: 40_000,
  });
  // Refuse to interact unless isolation succeeded, before calling any bridge API.
  const actualProfile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
  expect(resolve(actualProfile).toLowerCase()).toBe(profile.toLowerCase());
  page = await electronApp.firstWindow();
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('crash', () => errors.push('Test renderer crashed'));
  await page.locator('.app-shell.is-compact .cat-stage').waitFor();
  await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.show());
});

afterAll(async () => {
  if (electronApp) await electronApp.close();
});

describe('real desktop cat interactions', () => {
  it('loads the secure bridge and reacts to clicks without opening settings', async () => {
    expect(await page.evaluate(() => typeof (window as unknown as { require?: unknown }).require)).toBe('undefined');
    expect(await page.evaluate(() => typeof (window as unknown as { process?: unknown }).process)).toBe('undefined');
    expect(await page.locator('.tilly-stage').count()).toBe(1);
    expect(await page.locator('.tilly-sprite').evaluate(async (element) => {
      const url = getComputedStyle(element).backgroundImage.slice(5, -2);
      const image = new Image(); image.src = url;
      await image.decode();
      return { width: image.naturalWidth, height: image.naturalHeight };
    })).toEqual({ width: 1536, height: 1872 });
    await page.locator('.pet-button').click({ position: { x: 80, y: 55 } });
    await page.locator('.speech-visible').waitFor();
    expect(await page.locator('.app-shell.is-compact').count()).toBe(1);
    expect(await page.locator('.control-panel').count()).toBe(0);
    await page.getByRole('button', { name: 'Dismiss speech' }).click();
  });

  it.each([0.75, 1, 1.5])('pets the visible head at size %s without moving the window', async (size) => {
    await updateSettings({ size });
    await wait(250);
    const geometry = await page.locator('.cat-stage').evaluate((stage) => {
      const r = stage.getBoundingClientRect();
      const hit = stage.parentElement!.getBoundingClientRect();
      return { x: r.x, y: r.y, bottom: r.bottom, right: r.right, width: r.width, hitWidth: hit.width, w: innerWidth, h: innerHeight };
    });
    expect(geometry.width).toBeGreaterThan(90);
    expect(Math.abs(geometry.width - geometry.hitWidth)).toBeLessThan(1);
    expect(geometry.x).toBeGreaterThanOrEqual(0);
    expect(geometry.y).toBeGreaterThanOrEqual(0);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.h);
    expect(geometry.right).toBeLessThanOrEqual(geometry.w);
    const before = await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
    await strokeHead();
    expect(await page.locator('.state-chip').textContent()).toContain('Purring');
    const after = await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
    expect(after).toEqual(before);
    if (size === 1) await page.screenshot({ path: join(artifacts, 'tilly-petting.png'), omitBackground: true });
    await page.mouse.up();
    await page.locator('.cat-action-petting').waitFor({ state: 'hidden' });
    // Keyboard interaction must not stay suppressed after petting.
    await page.locator('.pet-button').focus();
    await page.keyboard.press('Enter');
    expect(await page.locator('.cat-curious, .cat-happy').count()).toBe(1);
  });

  it('drags from the body, ends on release, and still responds to the keyboard', async () => {
    await updateSettings({ size: 1, reducedMotion: true });
    await wait(200);
    // Playwright pointer events stay in Chromium; emulate only the OS cursor
    // boundary so the real preload/main drag path is tested deterministically.
    const before = await electronApp.evaluate(({ BrowserWindow, screen }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const work = screen.getPrimaryDisplay().workArea;
      win.setPosition(work.x + 40, work.y + 40);
      const bounds = win.getBounds();
      screen.getCursorScreenPoint = () => ({ x: bounds.x + 100, y: bounds.y + 180 });
      return bounds;
    });
    const rect = (await page.locator('.cat-stage').boundingBox())!;
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height * 0.75;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 10, y);
    await wait(150);
    await electronApp.evaluate(({ screen }, start) => {
      screen.getCursorScreenPoint = () => ({ x: start.x + 140, y: start.y + 205 });
    }, before);
    await page.mouse.move(x + 24, y + 8);
    await wait(150);
    await page.mouse.up();
    const moved = await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
    expect(moved.x).toBe(before.x + 40);
    expect(moved.y).toBe(before.y + 25);
    expect(await page.locator('.cat-action-petting').count()).toBe(0);
    await page.mouse.move(x + 35, y + 15);
    expect(await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())).toEqual(moved);
    await page.locator('.pet-button').focus();
    await page.keyboard.press('Space');
    expect(await page.locator('.cat-curious, .cat-happy').count()).toBe(1);
  });

  it('keeps settings usable and petting accessible with app reduced-motion enabled', async () => {
    await updateSettings({ size: 1, reducedMotion: true, quiet: true, mute: true });
    await page.getByRole('button', { name: 'Expand panel', exact: true }).click();
    await page.getByRole('tab', { name: 'Appearance', exact: true }).waitFor();
    await strokeHead();
    const styles = await page.locator('.cat-stage').evaluate((stage) => ({
      animations: [stage, ...stage.querySelectorAll('*')].map((node) => getComputedStyle(node).animationName),
      animation: stage.getAttribute('data-animation'),
      frame: stage.getAttribute('data-frame'),
    }));
    expect(styles.animations.every((name) => name === 'none')).toBe(true);
    expect(styles.animation).toBe('petting');
    expect(styles.frame).toBe('3');
    await page.mouse.up();
    await page.locator('.cat-action-petting').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Collapse panel', exact: true }).click();
    await wait(400);
    const resized = {
      renderer: await page.evaluate(() => ({ width: innerWidth, height: innerHeight, compact: Boolean(document.querySelector('.is-compact')) })),
      native: await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize()),
    };
    expect(resized.renderer.compact).toBe(true);
    // Win32 rounds physical pixels back into DIPs at fractional display scales.
    expect(Math.abs(resized.native[0] - 280)).toBeLessThanOrEqual(2);
    expect(Math.abs(resized.native[1] - 300)).toBeLessThanOrEqual(2);
    expect(Math.abs(resized.renderer.width - 280)).toBeLessThanOrEqual(2);
    expect(Math.abs(resized.renderer.height - 300)).toBeLessThanOrEqual(2);
    await page.screenshot({ path: join(artifacts, 'tilly-compact.png'), omitBackground: true });
    expect(errors).toEqual([]);
  });

  it('preserves the purr cue with OS reduced motion and cancels on lost capture', async () => {
    await updateSettings({ reducedMotion: false });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await strokeHead();
    expect(await page.locator('.tilly-sprite').evaluate((sprite) => getComputedStyle(sprite).animationName)).toBe('none');
    // Losing capture must end petting; a later pointerup must not become a click.
    await page.locator('.pet-button').dispatchEvent('lostpointercapture', { pointerId: 1, pointerType: 'mouse' });
    await page.mouse.up();
    await page.locator('.cat-action-petting').waitFor({ state: 'hidden' });
    expect(errors).toEqual([]);
  });

  it('plays authored frames and keeps the original Noir character available', async () => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await updateSettings({ character: 'noir', quiet: false, mute: true, reducedMotion: false });
    await page.locator('.cat-svg').waitFor();
    await updateSettings({ character: 'tilly' });
    await page.locator('.tilly-stage').waitFor();
    await page.locator('.pet-button').click({ button: 'right' });
    await page.locator('.tilly-stage[data-animation="jump"]').waitFor();
    const first = await page.locator('.tilly-stage').getAttribute('data-frame');
    await wait(220);
    expect(await page.locator('.tilly-stage').getAttribute('data-frame')).not.toBe(first);
    await wait(2000);
  });

  it('enforces microphone consent and voice/speech settings in the real main process', async () => {
    await updateSettings({ voiceEnabled: false, spokenReplies: false, quiet: false, mute: true });
    const guards = await page.evaluate(async () => {
      const api = (window as unknown as { codepet: CodePetAPI }).codepet;
      const rejected = async (fn: () => Promise<unknown>) => { try { await fn(); return false; } catch { return true; } };
      return {
        listening: await rejected(() => api.voiceListen({ consent: true, mode: 'commands' })),
        speaking: await rejected(() => api.voiceSpeak('A local test line')),
        command: await rejected(() => api.voiceExecute('start focus')),
      };
    });
    expect(guards).toEqual({ listening: true, speaking: true, command: true });
    await updateSettings({ voiceEnabled: true });
    expect(await page.evaluate(async () => {
      try { await (window as unknown as { codepet: CodePetAPI }).codepet.voiceListen({ consent: false, mode: 'commands' }); return false; }
      catch { return true; }
    })).toBe(true);
    const capabilities = await page.evaluate(() => (window as unknown as { codepet: CodePetAPI }).codepet.voiceCapabilities());
    expect(typeof capabilities.recognition).toBe('boolean');
    expect(Array.isArray(capabilities.voices)).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { codepet: CodePetAPI }).codepet.voiceExecute('start focus; unsupported-action')))
      .toMatchObject({ handled: false });
    await updateSettings({ voiceEnabled: false });
  });

  it('requires review before a voice command runs and never listens just by enabling voice', async () => {
    // Replace only the physical microphone/output boundary in this test-owned app.
    // The real renderer, bridge, parser, main timer and preference gates still run.
    await electronApp.evaluate(({ ipcMain }) => {
      const state = globalThis as typeof globalThis & { testListenCount: number; testSpeechCount: number };
      state.testListenCount = 0; state.testSpeechCount = 0;
      ipcMain.removeHandler('codepet:voice-listen');
      ipcMain.handle('codepet:voice-listen', () => {
        state.testListenCount++;
        return { status: 'recognized', text: 'start focus', confidence: 0.9, language: 'en-US' };
      });
      ipcMain.removeHandler('codepet:voice-speak');
      ipcMain.handle('codepet:voice-speak', () => { state.testSpeechCount++; });
    });
    await page.getByRole('button', { name: 'Voice controls', exact: true }).click();
    const enable = page.getByRole('checkbox', { name: 'Enable offline voice' });
    await enable.check();
    await page.waitForFunction(() => !Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent === 'Listen once')?.disabled);
    expect(await electronApp.evaluate(() => (globalThis as typeof globalThis & { testListenCount: number }).testListenCount)).toBe(0);
    await page.getByRole('button', { name: 'Listen once', exact: true }).click();
    await page.getByRole('textbox', { name: 'Review or edit what you said' }).waitFor();
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('.voice-panel textarea')?.value === 'start focus');
    expect(await page.evaluate(async () => (await (window as unknown as { codepet: CodePetAPI }).codepet.getSnapshot()).timer.status)).toBe('idle');
    await page.getByRole('button', { name: 'Run this command', exact: true }).click();
    await page.locator('.voice-reply').waitFor();
    expect(await page.evaluate(async () => (await (window as unknown as { codepet: CodePetAPI }).codepet.getSnapshot()).timer.status)).toBe('running');
    await updateSettings({ spokenReplies: true, mute: false });
    // Regression: settings changes previously restored (and paused) live timers.
    expect(await page.evaluate(async () => (await (window as unknown as { codepet: CodePetAPI }).codepet.getSnapshot()).timer.status)).toBe('running');
    await page.getByRole('button', { name: 'Read reply aloud', exact: true }).click();
    expect(await electronApp.evaluate(() => (globalThis as typeof globalThis & { testSpeechCount: number }).testSpeechCount)).toBe(1);
    await page.evaluate(() => (window as unknown as { codepet: CodePetAPI }).codepet.timer('stop'));
    await updateSettings({ spokenReplies: false, mute: true, voiceEnabled: false });
    await page.getByRole('button', { name: 'Collapse panel', exact: true }).click();
  });

  it('naps when left alone, stays quiet, and wakes when clicked', async () => {
    await updateSettings({ quiet: true, frequency: 'off', reducedMotion: true });
    // Control only random idle choices and the renderer clock. Real bridge,
    // component effects, native window and preferences remain in use.
    await page.addInitScript(() => { Math.random = () => 0.99; });
    await page.clock.install();
    await page.reload();
    await page.locator('.app-shell.is-compact').waitFor();
    await page.clock.runFor(100_000);
    expect(await page.locator('.cat-sleeping').count()).toBe(1);
    await page.clock.runFor(16 * 60_000);
    expect(await page.locator('.speech-visible').count()).toBe(0);
    await page.locator('.pet-button').click({ position: { x: 80, y: 55 } });
    expect(await page.locator('.cat-sleeping').count()).toBe(0);
    expect(await page.locator('.cat-curious, .cat-happy').count()).toBe(1);
    expect(await page.locator('.app-shell.is-compact').count()).toBe(1);
    expect(errors).toEqual([]);
  });
});
