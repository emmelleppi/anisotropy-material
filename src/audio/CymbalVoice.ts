import type { AudioManager, PlayingSound } from '@audio/AudioManager';
import { DEFAULT_SOUND, type SoundEngine } from '@configurator/acousticMatch';
import type { AcousticModel, StrikeZone } from '@configurator/acoustics';
import { fixedContact, type RenderRequest, renderRequest } from './comparison';
import { decodeResiduals, SAMPLE_RATE, StrikeMemory } from './synth';
import type { RenderResponse } from './synth.worker';

/** Discard late live strikes to avoid playing a backlog. */
const MAX_LATE_MS = 700;
const MAX_VOICES = 4;
const GROUP = 'cymbal';

type Pending = RenderRequest & { asked: number };
type PlaybackSession = { type: string };

/**
 * The worker renders a unique buffer for each contact. Keep at most one active
 * render plus one queued hit, so fast input cannot build up a backlog.
 */
export class CymbalVoice {
  private readonly audio: AudioManager;
  private worker: Worker | null = null;
  private model: AcousticModel | null = null;
  private readonly bank?: Float32Array;
  private pending: Pending | null = null;
  private queued: Pending | null = null;
  private busy = false;
  private lastHit = -Infinity;
  private ringing = 0;
  private memory: StrikeMemory | null = null;
  private comparing = false;
  private engine: SoundEngine = DEFAULT_SOUND;
  private take = 0;
  private readonly voices: PlayingSound[] = [];
  private waitingHit: { samples: Float32Array; asked: number } | null = null;
  private session: PlaybackSession | null = null;
  private previousSessionType = 'auto';

  constructor(audio: AudioManager, bytes?: ArrayBuffer) {
    this.audio = audio;
    this.bank = decodeResiduals(bytes);
    audio.onMuteChange.add(this.handleMute);
    try {
      this.worker = new Worker(new URL('./synth.worker.ts', import.meta.url), { type: 'module' });
      if (this.bank) this.worker.postMessage(this.bank);
      this.worker.onmessage = (event: MessageEvent<RenderResponse>) => {
        this.finish(event.data.pcm);
      };
      this.worker.onerror = () => {
        // Fall back to rendering on the main thread
        this.worker?.terminate();
        this.worker = null;
        const hit = this.queued ?? this.pending;
        this.busy = false;
        this.pending = this.queued = null;
        if (hit) this.render(hit);
      };
    } catch {
      this.worker?.terminate();
      this.worker = null;
    }
  }

  private cancelHits(): void {
    this.queued = this.pending = this.waitingHit = null;
    this.lastHit = -Infinity;
    this.ringing = this.take = 0;
    this.memory = null;
  }

  setModel(model: AcousticModel): void {
    this.stop();
    this.model = model;
  }

  private stop(): void {
    this.cancelHits();
    // Do not let the previous configuration ring over a comparison strike.
    for (const voice of this.voices) voice.stop(0.045);
    this.voices.length = 0;
    this.comparing = false;
  }

  stopComparison(): void {
    if (this.comparing) this.stop();
  }

  setEngine(engine: SoundEngine): void {
    if (engine === this.engine) return;
    this.stop();
    this.engine = engine;
  }

  compare(
    saved: AcousticModel,
    savedEngine: SoundEngine,
    side: 'A' | 'B',
    zone: StrikeZone,
    velocity: number,
    match: boolean
  ): void {
    if (this.audio.isMuted || !this.model || document.hidden) return;
    this.activate();
    this.stop();
    this.comparing = true;
    const hit = {
      asked: performance.now(),
      strike: { ...fixedContact(zone, velocity), engine: side === 'A' ? savedEngine : this.engine },
      matchEngine: side === 'A' ? this.engine : savedEngine,
      model: side === 'A' ? saved : this.model,
      matchTo: match ? (side === 'A' ? this.model : saved) : undefined,
    };
    if (this.busy) this.queued = hit;
    else this.render(hit);
  }

  strike(zone: StrikeZone, velocity: number, radius: number, angle: number, underside: boolean): void {
    if (this.audio.isMuted || !this.model) return;
    this.stopComparison();
    // Called synchronously by pointerup. Waiting for the worker first would lose
    // user activation on WebKit, including after a phone call or screen lock.
    this.activate();
    const asked = performance.now();
    const ringing = this.ringing * Math.exp((-0.01382 * (asked - this.lastHit)) / this.model.sustain);
    this.memory ??= new StrikeMemory(this.model);
    const motion = this.memory.hit((asked - this.lastHit) / 1000, radius, angle, velocity);
    this.ringing = Math.min(2, ringing + velocity ** 2);
    this.lastHit = asked;
    const hit = {
      asked,
      model: this.model,
      strike: {
        zone,
        velocity,
        radius,
        angle,
        underside,
        ringing,
        motion,
        take: this.take++,
        engine: this.engine,
      },
    };
    if (this.busy) this.queued = hit;
    else this.render(hit);
  }

  private readonly handleMute = (muted: boolean): void => {
    this.stop();
    if (muted) this.releaseSession();
    else this.activate();
  };

  private activate(): void {
    if (!this.model || this.audio.isMuted || document.hidden) return;
    // iOS may route Web Audio as ambient sound (silenced by the ringer switch).
    // Request music playback where supported; other browsers use plain Web Audio.
    if (!this.session) {
      try {
        const session = (navigator as Navigator & { audioSession?: PlaybackSession }).audioSession;
        if (session) {
          this.previousSessionType = session.type;
          session.type = 'playback';
          this.session = session;
        }
      } catch {
        // The host can expose a read-only audio session.
      }
    }
    if (this.audio.context?.state === 'running') return;
    // Some WebKit versions only grant activation at touchend. Retry within that
    // same tap without dispatching a second strike or awaiting an earlier resume.
    window.addEventListener('touchend', this.retryActivation, { once: true, passive: true });
    this.resume();
  }

  private readonly retryActivation = (): void => {
    if (!this.audio.isMuted && !document.hidden) this.resume();
  };

  private resume(): void {
    void this.audio
      .unlock()
      .then(() => {
        if (this.audio.context?.state !== 'running') return;
        window.removeEventListener('touchend', this.retryActivation);
        const hit = this.waitingHit;
        this.waitingHit = null;
        if (hit) this.play(hit.samples, hit.asked);
      })
      .catch(() => {
        // Another trusted gesture can retry a blocked or interrupted context.
      });
  }

  private releaseSession(): void {
    window.removeEventListener('touchend', this.retryActivation);
    try {
      if (this.session?.type === 'playback') this.session.type = this.previousSessionType;
    } catch {
      // Session control may no longer be available when leaving the page.
    }
    this.session = null;
  }

  dispose(): void {
    this.cancelHits();
    this.audio.onMuteChange.remove(this.handleMute);
    this.releaseSession();
    this.worker?.terminate();
    this.worker = null;
    for (const voice of this.voices) voice.stop(0.05);
    this.voices.length = 0;
    this.model = null;
  }

  private finish(samples: Float32Array): void {
    this.busy = false;
    if (this.pending) this.play(samples, this.pending.asked);
    const next = this.queued;
    this.pending = this.queued = null;
    if (next) this.render(next);
  }

  private render(hit: Pending): void {
    if (!this.model) return;
    if (!this.worker) {
      this.play(renderRequest(hit, this.bank), hit.asked);
      return;
    }
    this.busy = true;
    this.pending = hit;
    this.worker.postMessage(hit);
  }

  private play(samples: Float32Array, asked: number): void {
    // A loudness-matched A/B request renders two sounds and can exceed this
    // deadline on mobile. Switching sides or editing already cancels it.
    if (this.audio.isMuted || document.hidden) return;
    if (!this.comparing && performance.now() - asked >= MAX_LATE_MS) return;
    const context = this.audio.context;
    if (!context || samples.length === 0) return;
    if (context.state !== 'running') {
      this.waitingHit = { samples, asked };
      return;
    }
    const buffer = context.createBuffer(1, samples.length, SAMPLE_RATE);
    buffer.getChannelData(0).set(samples);
    this.audio.setBuffer('cymbal:hit', buffer);
    const voice = this.audio.play('cymbal:hit', {
      group: GROUP,
      volume: 0.76,
      reverbSend: this.comparing ? 0 : 0.1,
    });
    this.audio.deleteBuffers('cymbal:hit');
    if (!voice) return;
    this.voices.push(voice);
    // A cymbal hit again keeps ringing underneath, but only so many layers are audible
    while (this.voices.length > MAX_VOICES) this.voices.shift()?.stop(0.12);
  }
}
