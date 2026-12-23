import type { AudioManager, PlayingSound } from '@audio/AudioManager';
import type { AcousticModel, StrikeZone } from '@configurator/acoustics';
import { decodeResiduals, renderStrike, SAMPLE_RATE, type Strike } from './synth';
import type { RenderRequest, RenderResponse } from './synth.worker';

/** A strike asked for before its sound is ready still plays if rendering took less than this. */
const MAX_LATE_MS = 700;
const MAX_VOICES = 4;
const GROUP = 'cymbal';

type Pending = { strike: Strike; asked: number };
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
  }

  setModel(model: AcousticModel): void {
    this.cancelHits();
    // Do not let the previous configuration ring over a comparison strike.
    for (const voice of this.voices) voice.stop(0.045);
    this.voices.length = 0;
    this.model = model;
  }

  strike(zone: StrikeZone, velocity: number, radius: number, angle: number, underside: boolean): void {
    if (this.audio.isMuted || !this.model) return;
    // Called synchronously by pointerup. Waiting for the worker first would lose
    // user activation on WebKit, including after a phone call or screen lock.
    this.activate();
    const asked = performance.now();
    const ringing = this.ringing * Math.exp((-0.01382 * (asked - this.lastHit)) / this.model.sustain);
    this.ringing = Math.min(2, ringing + velocity ** 2);
    this.lastHit = asked;
    const hit = {
      asked,
      strike: { zone, velocity, radius, angle, underside, ringing, take: this.take++ },
    };
    if (this.busy) this.queued = hit;
    else this.render(hit);
  }

  private readonly handleMute = (muted: boolean): void => {
    this.cancelHits();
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
      this.play(renderStrike(this.model, hit.strike, SAMPLE_RATE, this.bank), hit.asked);
      return;
    }
    this.busy = true;
    this.pending = hit;
    const message: RenderRequest = { model: this.model, strike: hit.strike };
    this.worker.postMessage(message);
  }

  private play(samples: Float32Array, asked: number): void {
    if (this.audio.isMuted || document.hidden || performance.now() - asked >= MAX_LATE_MS) return;
    const context = this.audio.context;
    if (!context || samples.length === 0) return;
    if (context.state !== 'running') {
      this.waitingHit = { samples, asked };
      return;
    }
    const buffer = context.createBuffer(1, samples.length, SAMPLE_RATE);
    buffer.getChannelData(0).set(samples);
    this.audio.setBuffer('cymbal:hit', buffer);
    const voice = this.audio.play('cymbal:hit', { group: GROUP, volume: 0.76, reverbSend: 0.1 });
    this.audio.deleteBuffers('cymbal:hit');
    if (!voice) return;
    this.voices.push(voice);
    // A cymbal hit again keeps ringing underneath, but only so many layers are audible
    while (this.voices.length > MAX_VOICES) this.voices.shift()?.stop(0.12);
  }
}
