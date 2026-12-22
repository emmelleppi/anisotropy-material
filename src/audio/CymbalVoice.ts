import type { AudioManager, PlayingSound } from '@audio/AudioManager';
import { type AcousticModel, STRIKE_ZONES, type StrikeZone } from '@configurator/acoustics';
import { renderStrike, type Strike } from './synth';
import type { RenderRequest, RenderResponse } from './synth.worker';

/** Rendered once per configuration, independent of the device's output rate. */
const SAMPLE_RATE = 44100;
/** Strikes are rendered at two strengths; the hit picks the nearer and trims the volume. */
const LAYERS = [
  { name: 'soft', velocity: 0.4 },
  { name: 'hard', velocity: 0.9 },
] as const;
/** A strike asked for before its sound is ready still plays if rendering took less than this. */
const MAX_LATE_MS = 700;
const MAX_VOICES = 4;
const GROUP = 'cymbal';

type Pending = { key: string; version: number; resolve: (pcm: Float32Array) => void };

/**
 * The sound of the configured cymbal. Each strike is synthesised offline (in a Worker when
 * available) whenever the configuration changes, then played back as an ordinary buffer:
 * the synthesis never has to keep up with real time.
 */
export class CymbalVoice {
  private readonly audio: AudioManager;
  private worker: Worker | null = null;
  private model: AcousticModel | null = null;
  /** Bumped on every new model: renders of an older cymbal are dropped on arrival */
  private version = 0;
  private nextRequest = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly inFlight = new Map<string, Promise<Float32Array>>();
  private readonly pcm = new Map<string, Float32Array>();
  private readonly registered = new Set<string>();
  private readonly voices: PlayingSound[] = [];
  private warmupTimer: number | null = null;

  constructor(audio: AudioManager) {
    this.audio = audio;
    try {
      this.worker = new Worker(new URL('./synth.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (event: MessageEvent<RenderResponse>) => {
        const request = this.pending.get(event.data.id);
        this.pending.delete(event.data.id);
        request?.resolve(event.data.pcm);
      };
      this.worker.onerror = () => {
        // Fall back to rendering on the main thread
        this.worker?.terminate();
        this.worker = null;
        for (const request of this.pending.values()) request.resolve(new Float32Array(0));
        this.pending.clear();
      };
    } catch {
      this.worker = null;
    }
  }

  /** Swaps in the sound of a new configuration and renders its hard strikes ahead of the first hit. */
  setModel(model: AcousticModel): void {
    this.model = model;
    this.version++;
    this.pcm.clear();
    this.inFlight.clear();
    this.registered.clear();
    this.audio.deleteBuffers('cymbal:');
    if (this.warmupTimer !== null) window.clearTimeout(this.warmupTimer);
    // Sliders fire many changes in a row: wait for them to settle
    this.warmupTimer = window.setTimeout(() => {
      this.warmupTimer = null;
      for (const zone of STRIKE_ZONES) void this.request(zone, LAYERS[1]);
    }, 250);
  }

  /** Plays a strike, rendering it first if this is the first time it is heard. */
  strike(zone: StrikeZone, velocity: number): void {
    const layer = velocity < 0.6 ? LAYERS[0] : LAYERS[1];
    const key = this.keyOf(zone, layer.name);
    const volume = Math.min(1.4, Math.max(0.3, velocity / layer.velocity));
    if (this.pcm.has(key)) {
      this.play(key, volume);
      return;
    }
    const asked = performance.now();
    const version = this.version;
    void this.request(zone, layer).then(() => {
      if (version === this.version && performance.now() - asked < MAX_LATE_MS) this.play(key, volume);
    });
  }

  dispose(): void {
    if (this.warmupTimer !== null) window.clearTimeout(this.warmupTimer);
    this.warmupTimer = null;
    this.worker?.terminate();
    this.worker = null;
    for (const voice of this.voices) voice.stop(0.05);
    this.voices.length = 0;
    this.pending.clear();
    this.inFlight.clear();
    this.pcm.clear();
    this.registered.clear();
    this.model = null;
  }

  private keyOf(zone: StrikeZone, layer: string): string {
    return `cymbal:${this.version}:${zone}:${layer}`;
  }

  private request(zone: StrikeZone, layer: (typeof LAYERS)[number]): Promise<Float32Array> {
    const key = this.keyOf(zone, layer.name);
    const cached = this.pcm.get(key);
    if (cached) return Promise.resolve(cached);
    const running = this.inFlight.get(key);
    if (running) return running;
    const model = this.model;
    if (!model) return Promise.resolve(new Float32Array(0));

    const version = this.version;
    const strike: Strike = { zone, velocity: layer.velocity };
    const promise = this.render(key, model, strike).then((pcm) => {
      if (version === this.version) {
        // An empty result means the worker died mid-render: redo it here
        const samples = pcm.length > 0 ? pcm : renderStrike(model, strike, SAMPLE_RATE);
        this.pcm.set(key, samples);
        this.inFlight.delete(key);
        return samples;
      }
      return pcm;
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  private render(key: string, model: AcousticModel, strike: Strike): Promise<Float32Array> {
    const worker = this.worker;
    if (!worker) return Promise.resolve(renderStrike(model, strike, SAMPLE_RATE));
    return new Promise((resolve) => {
      const id = this.nextRequest++;
      this.pending.set(id, { key, version: this.version, resolve });
      const message: RenderRequest = { id, model, strike, sampleRate: SAMPLE_RATE };
      worker.postMessage(message);
    });
  }

  private play(key: string, volume: number): void {
    const context = this.audio.context;
    const samples = this.pcm.get(key);
    if (!context || !samples || samples.length === 0) return;
    if (!this.registered.has(key)) {
      const buffer = context.createBuffer(1, samples.length, SAMPLE_RATE);
      buffer.getChannelData(0).set(samples);
      this.audio.setBuffer(key, buffer);
      this.registered.add(key);
    }
    const voice = this.audio.play(key, { group: GROUP, volume, reverbSend: 0.14 });
    if (!voice) return;
    this.voices.push(voice);
    // A cymbal hit again keeps ringing underneath, but only so many layers are audible
    while (this.voices.length > MAX_VOICES) this.voices.shift()?.stop(0.12);
  }
}
