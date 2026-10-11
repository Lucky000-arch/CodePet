// Offline diagnostics: neither a microphone nor a speaker is opened.
import { spawn } from 'node:child_process';
import { win32 } from 'node:path';
import voiceModule from '../dist-electron/main/voice.js';
import contracts from '../dist-electron/shared/voice.js';

const voice = new voiceModule.WindowsVoiceService();
try {
  const capabilities = await voice.capabilities();
  console.log(JSON.stringify(capabilities, null, 2));
  if (!capabilities.recognition || !capabilities.synthesis) throw new Error('Offline speech resources are not both installed.');
  const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$phrases = [Console]::In.ReadToEnd() | ConvertFrom-Json
$recognizer = $null
$speaker = $null
$stream = $null
try {
  $recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::new([Globalization.CultureInfo]::new('en-US'))
  $choices = [System.Speech.Recognition.Choices]::new([string[]]$phrases)
  $builder = [System.Speech.Recognition.GrammarBuilder]::new($choices)
  $builder.Culture = $recognizer.RecognizerInfo.Culture
  $recognizer.LoadGrammar([System.Speech.Recognition.Grammar]::new($builder))
  $verified = 0
  foreach ($phrase in $phrases) {
    $result = $recognizer.EmulateRecognize([string]$phrase)
    if ($null -eq $result) { throw 'Grammar emulation failed' }
    $verified++
  }
  $speaker = [System.Speech.Synthesis.SpeechSynthesizer]::new()
  $stream = [System.IO.MemoryStream]::new()
  $speaker.SetOutputToWaveStream($stream)
  $speaker.Speak('CodePet offline voice is ready.')
  if ($stream.Length -lt 100) { throw 'No synthesized audio' }
  [Console]::Out.WriteLine("Grammar phrases verified: $verified; synthesized bytes in memory: $($stream.Length). No microphone or speaker opened.")
} finally {
  if ($null -ne $recognizer) { $recognizer.Dispose() }
  if ($null -ne $speaker) { $speaker.Dispose() }
  if ($null -ne $stream) { $stream.Dispose() }
}
`;
  await new Promise((resolve, reject) => {
    const child = spawn(win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const timeout = setTimeout(() => child.kill(), 20_000);
    child.stdout.on('data', (chunk) => process.stdout.write(chunk));
    child.stderr.on('data', () => {}); // no private native diagnostics retained
    child.on('error', reject);
    child.once('close', (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve();
      else reject(new Error('Native speech diagnostic failed.'));
    });
    child.stdin.end(JSON.stringify(contracts.getCommandPhrases()));
  });
} finally { voice.dispose(); }
