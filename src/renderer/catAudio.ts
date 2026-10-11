export type CatSound = 'meow' | 'purr' | 'chime';
export interface SoundHandle { stop(): void; }

/** Small, synthesized cat-like cues. No recordings, network, or continuous loop. */
export function playCatTone(kind: CatSound, finished: () => void): SoundHandle | null {
  if (typeof window === 'undefined' || !('AudioContext' in window)) return null;
  let context: AudioContext | undefined;
  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [];
  let timer: number | undefined;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(timer);
    for (const source of sources) { source.onended = null; try { source.stop(); } catch { /* already ended */ } }
    for (const node of nodes) { try { node.disconnect(); } catch { /* optional audio */ } }
    try { if (context && context.state !== 'closed') void context.close().catch(() => undefined); } catch { /* platform shutdown */ }
    finished();
  };
  try {
    context = new AudioContext();
    const now = context.currentTime;
    const duration = kind === 'purr' ? 1.2 : kind === 'meow' ? 0.62 : 0.18;
    const volume = context.createGain();
    nodes.push(volume);
    volume.gain.setValueAtTime(0.0001, now);
    volume.gain.exponentialRampToValueAtTime(kind === 'chime' ? 0.035 : 0.08, now + 0.06);
    volume.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    volume.connect(context.destination);

    if (kind === 'purr') {
      const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * duration), context.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) {
        const time = i / context.sampleRate;
        const pulse = (0.55 + 0.45 * Math.sin(2 * Math.PI * 26 * time)) ** 2;
        samples[i] = ((Math.random() * 2 - 1) * 0.65 + Math.sin(2 * Math.PI * 82 * time) * 0.35) * pulse;
      }
      const source = context.createBufferSource();
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass'; filter.frequency.value = 560;
      source.buffer = buffer;
      source.connect(filter).connect(volume);
      sources.push(source); nodes.push(source, filter);
    } else {
      const oscillator = context.createOscillator();
      oscillator.type = kind === 'meow' ? 'sawtooth' : 'sine';
      oscillator.frequency.setValueAtTime(kind === 'meow' ? 480 : 660, now);
      if (kind === 'meow') {
        oscillator.frequency.exponentialRampToValueAtTime(790, now + 0.13);
        oscillator.frequency.exponentialRampToValueAtTime(360, now + duration);
        const formant = context.createBiquadFilter();
        formant.type = 'bandpass'; formant.Q.value = 2.1;
        formant.frequency.setValueAtTime(1600, now);
        formant.frequency.exponentialRampToValueAtTime(700, now + duration);
        oscillator.connect(formant).connect(volume); nodes.push(formant);
      } else oscillator.connect(volume);
      sources.push(oscillator); nodes.push(oscillator);
    }
    sources[0].onended = stop;
    for (const source of sources) { source.start(now); source.stop(now + duration); }
    timer = window.setTimeout(stop, duration * 1000 + 300);
    void context.resume().catch(stop);
    return { stop };
  } catch { stop(); return null; }
}
