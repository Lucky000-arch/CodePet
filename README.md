# CodePet

CodePet is a local-first Windows desktop companion for coding. Tilly, a lively pixel-art calico, lives in a transparent frameless window, stays above other windows when enabled, reacts to your mouse, and keeps the useful surface intentionally compact. The original Noir SVG cat remains available from Appearance as an alternate character.

## Current release

- Electron + React + strict TypeScript + Vite.
- Transparent, frameless, bottom-right anchored pet window with pointer dragging, remembered position, adjustable size and opacity, DPI/multi-monitor clamping, reduced-motion support, and a generated tray icon.
- Tilly uses the supplied Codex Pets atlas (`xigbclutchix-tilly`) with authored pixel-art frames for idle blinking, running, waving, jumping, waiting, review, concern, rest, and grooming. The atlas is bundled locally; it is not loaded from the network at runtime.
- Tilly/Noir states: idle, working, thinking, curious, happy, sleeping, encouraging, and error.
- The cat behaves more like a small companion: click for a reaction/meow, gently rub back-and-forth over the head to pet and trigger a purr, right-click to play a tiny pounce, or drag from the body to move the window. It occasionally stretches, grooms, walks in place, flicks its tail, pounces, naps, and says something cat-like without spamming you.
- The top expand button and tray Settings entry open the compact settings surface. Quiet mode, mute, personality, message frequency, always-on-top, and data reset are included.
- Focus timer with configurable focus/break durations, pause/resume/stop, one heartbeat in the main process, optional native notifications, a progress ring, and local history.
- Project monitoring is opt-in. A selected directory is watched with debouncing while common noisy folders are ignored. CodePet never reads file contents. Optional Git celebration uses read-only `git rev-parse`/`git log` calls without a shell.
- Local chat remains the default deterministic mock provider and is visibly labelled simulated/local-only. The optional Hermes provider is disabled by default, uses a fixed configured executable path, runs with `shell: false` and a fixed argument list, and requires explicit consent when the typed request is marked as local content.
- Hermes is available from the Assistant tab after you choose a project in Monitor. It may return bounded text and exact pending proposals for `git status`, `npm test`, `npm run build`, or `npm run lint`; every proposed command requires a separate **Confirm & run** action and runs only in the selected project folder.
- Offline Windows voice is opt-in and click-to-listen, not always-on: it uses the installed `System.Speech` recognizer and voices through a tightly scoped PowerShell child process. It recognizes a small allowlist of pet/focus commands, lets you review the transcript before running a command, and can turn dictation into an unsent chat draft. It can synthesize short meows, purrs, chimes, and optional spoken replies locally.
- No accounts, telemetry, cloud sync, keystroke capture, screenshots, source uploads, repository writes, staging, commits, or arbitrary terminal commands. CodePet does not write prompts, model responses, API keys, or command output to its own logs; Hermes may retain its own CLI history according to its configured local storage behavior.

## Prerequisites

- Windows 10/11 (the first release is designed for Windows; common display scaling and multiple monitors are handled in DIP coordinates).
- Node.js 20+ and npm. Node 24 is supported by the current dependency set.
- Git is recommended for the project and is required for the optional `git status` Hermes proposal and commit celebration.

## Run from source

From this folder:

```powershell
npm install
npm run dev
```

The dev command starts Vite on `127.0.0.1:5173` and launches Electron with `CODEPET_DEV=1`. The renderer is only allowed to load that local origin in development. Use the tray menu to show/hide Tilly or exit cleanly.

### Interact with Tilly

- **Click** Tilly for a short reaction. Clicking no longer opens settings.
- **Click** Tilly for a short reaction and a synthesized meow when Mute is off.
- **Pet his head:** hold the **left mouse button** over his forehead or cheeks and gently move left–right–left (or up and down) a few times. Slow strokes work too. He closes his eyes, kneads his paws, and shows **Purring**. Keep stroking, then release to let him settle.
- **Sound:** in Appearance, switch Mute off for brief synthesized meow/purr/chime cues. They are optional, stop cleanly, and stay silent in Quiet mode. They are generated tones, not recordings.
- **Drag his body:** press over the lower half and move after the pointer crosses the drag threshold. The window follows the pointer and remembers its position.
- **Right-click** Tilly to play a short pounce and a funny line. This is a local game-like interaction; it does not run a shell command.
- **Wake him:** click or pet him while he is sleeping.
- **Settings:** use the small expand control at the top of the window or the tray's Settings item.
- **Voice:** use the microphone icon or the Voice tab. Enable offline voice, turn Quiet mode off, choose **Listen once**, and explicitly consent to one utterance. The microphone never starts just because the setting is enabled, and it is never always listening.
- **Keyboard:** Tab to Tilly and use Enter or Space for a reaction. The head/body split applies only to pointer gestures.
- **Dismiss speech:** use the small × on the bubble. Clicks always give visual feedback; new text bubbles are limited to once every 8 seconds. Unsolicited messages are limited to 5 minutes (normal) or 15 minutes (low), and disabled by Quiet/Silent settings.

Tilly makes occasional small stretches, tail flicks, in-place walks, grooming motions, and playful pounces. After about 90 seconds without interaction or activity she can nap. These are lightweight local behaviors, not AI-generated actions. Both the app's Reduced motion switch and Windows' reduced-motion preference keep interactions usable without animations.

### What voice can do today

Voice commands are intentionally limited and reviewed before execution. Supported examples include:

```text
start focus       pause timer        resume timer       stop timer
take a break      open settings      go to sleep         wake up
meow              tell me a joke     stop watching       quiet mode on/off
mute              unmute              what can you do
```

You can optionally say `Tilly start focus` or `CodePet start focus`. A command must match one complete allowlisted phrase; CodePet refuses combined requests, shell syntax, file deletion, arbitrary terminal commands, and requests to control other applications. Dictation mode only creates an editable, unsent Local chat draft.

### What “code buddy” means in this release

CodePet provides the companion layer plus an optional safe Hermes coding path. The default chat remains **LOCAL MOCK · SIMULATED**. To try Hermes, open **Assistant**, keep the executable path fixed (the Windows default is usually `C:\Users\<you>\AppData\Local\hermes\bin\hermes.exe`), choose the project folder in **Monitor**, and explicitly enable Hermes.

The Hermes boundary is deliberately narrow: CodePet sends a bounded prompt through Hermes' non-interactive CLI with no terminal, file, browser, or computer-use toolset. The response must be a small JSON envelope. Any command proposal is validated against an exact read-only allowlist and is displayed as **Pending** until you press **Confirm & run**. CodePet then launches the fixed executable for that command with `shell: false`, a bounded timeout, bounded output, cancellation support, and the selected project folder as its only allowed working directory.

This slice does not edit files, stage or commit changes, run arbitrary shell syntax, open browser URLs, capture the screen, or automate another coding agent. Those are separate permissioned features for later milestones.

For a one-click launch, double-click **`Desktop\Start CodePet.bat`**. It starts the packaged app when a build exists, and otherwise installs dependencies once before starting development mode. **`Desktop\Check CodePet.bat`** runs the standard checks: typechecking, unit tests, lint, and production build. The separate desktop interaction suite is described below.

## Checks and production build

```powershell
npm run typecheck
npm test
npm run lint
npm run build
npm run test:desktop
npm run voice:check
```

`npm run build` typechecks, runs the unit tests, builds the Vite renderer to `dist`, and compiles the main/preload processes to `dist-electron`.

`npm run test:desktop` is a separate real-Electron interaction suite; run `npm run build` first. It opens and closes its own test cat, uses an isolated profile under `.test-artifacts/`, and never changes your normal preferences. Leave the test window alone until the command finishes. It checks clicks, petting at three sizes, body drag through the native bridge (with a controlled OS cursor), keyboard interaction, resizing, both reduced-motion settings, cancellation, sleep, and wake-up. No separate browser download is needed; it uses the project's Electron executable. Test screenshots contain only this isolated app, not your desktop.

`npm run voice:check` checks installed Windows recognizers, voices, all 99 allowlisted grammar phrases, and in-memory speech synthesis. It does **not** open the microphone or play through the speakers. To test actual recognition, use Voice > Listen once in the app and grant microphone access when Windows asks.

After source changes, run `npm run package:win` with your normal CodePet exited to refresh the app used by **Start CodePet.bat**. The output uses `release-tilly/` so Windows Defender or an older build cannot lock the standard `release/` folder. A renderer build alone does not replace the older packaged executable.

## Windows installer

```powershell
npm run package:win
```

The unsigned NSIS installer is written to `release-tilly/CodePet-0.1.0-Setup.exe`, and the unpacked one-click launcher is `release-tilly/win-unpacked/CodePet.exe`. Windows SmartScreen may show a warning until a production certificate is configured. The package configuration creates a Start Menu entry and a desktop shortcut.

## Storage and security assumptions

Settings, position, timer state, focus history, and the non-secret Hermes path/timeout preference are stored as an atomic JSON file under Electron's user-data directory. A running timer is restored as paused after restart so offline time is never silently credited. The preload exposes only typed, named actions through `contextBridge`; renderer Node integration is disabled, context isolation and sandboxing are enabled, navigation/popups/permissions are blocked, and IPC senders are checked against the single CodePet window. Hermes prompts and responses are bounded in memory and are not written by CodePet to its own storage.

## Known limitations

- Tilly is the default character and Noir remains available as an alternate original SVG character. The shared contract is ready for additional character assets.
- Tilly's public gallery metadata and atlas are included under `src/renderer/assets/tilly/` with creator attribution. The gallery page does not state a redistribution license, so the artwork's licensing status remains unconfirmed and is not covered by CodePet's MIT code license.
- Hermes uses the local CLI installation and its own provider/authentication configuration. CodePet does not manage Hermes credentials or claim a specific upstream model/provider. Hermes' own history/log retention is controlled by Hermes, not CodePet.
- Offline Windows recognition depends on an installed matching speech language, microphone privacy permission, and default audio device. Voice is click-to-listen only; there is no wake word or background recording.
- Native notifications and system audio depend on Windows policy and device availability; both are opt-in and optional.
- Electron transparency can vary slightly with GPU drivers and Windows display effects. The app clamps its window to the current monitor work area but has not yet been installer-tested on every DPI configuration.
- `chokidar` monitoring is active only after the user explicitly selects a folder and starts watching. It is never started automatically.

## Project map

- `src/main/main.ts` — lifecycle, tray, window, persistence, IPC, monitoring, Git polling.
- `src/main/timer.ts` — pure focus timer transitions.
- `src/main/ai.ts` — provider contract, deterministic local mock, and Hermes provider adapter.
- `src/main/hermes.ts` — fixed Hermes argv, cwd boundary, bounded process runner, JSON validation, command allowlist, and confirmed-command runner.
- `src/main/hermes.test.ts` — Hermes path/argv/cwd, timeout, output-limit, cancellation, response, allowlist, and approved-command tests.
- `src/preload/preload.ts` — narrow renderer bridge.
- `src/renderer/main.tsx` — pet UI, interactions, settings, focus, monitoring and chat surfaces.
- `src/renderer/styles.css` — Noir artwork styling and restrained animations.
- `src/renderer/pets/` — Tilly atlas playback, sprite component, frame tests, and attribution.
- `src/renderer/VoicePanel.tsx` / `src/renderer/voice.css` — explicit offline voice controls and transcript review.
- `src/renderer/catAudio.ts` — bounded local synthesized cat sounds.
- `src/shared/voice.ts` — strict voice command allowlist and consent validation.
- `src/main/voice.ts` — Windows System.Speech process boundary; no transcript persistence or shell execution.
- `src/renderer/catGestures.ts` — pure, scale-aware click/petting/drag state machine.
- `src/renderer/catGestures.test.ts` — gesture boundary and cancellation regression tests.
- `tests/desktop.test.ts` — isolated real-Electron cat interaction checks.
- `src/shared/contracts.ts` — shared API and state types.
