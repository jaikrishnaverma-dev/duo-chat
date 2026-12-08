export type SoundTone = 'send' | 'receive' | 'reaction' | 'ping';

const MUTE_KEY = 'duo_sound_muted';
const VOLUME_KEY = 'duo_sound_volume';

class SoundEngine {
  private ctx: AudioContext | null = null;
  private unlocked = false;
  private muted: boolean;
  private volume: number;
  private ringTimer: number | null = null;

  constructor() {
    this.muted = localStorage.getItem(MUTE_KEY) === 'true';
    const rawVol = localStorage.getItem(VOLUME_KEY);
    const savedVol = rawVol !== null ? Number(rawVol) : NaN;
    this.volume = Number.isFinite(savedVol) && savedVol >= 0 && savedVol <= 1 ? savedVol : 1;

    if (typeof window !== 'undefined') {
      const unlock = () => {
        this.unlock();
      };
      window.addEventListener('pointerdown', unlock, { once: true, passive: true });
      window.addEventListener('keydown', unlock, { once: true, passive: true });
    }
  }

  unlock(): void {
    if (this.unlocked) return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => undefined);
    }
    this.unlocked = true;
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    localStorage.setItem(MUTE_KEY, String(muted));
  }

  getVolume(): number {
    return this.volume;
  }

  setVolume(vol: number): void {
    this.volume = Math.min(1, Math.max(0, vol));
    localStorage.setItem(VOLUME_KEY, String(this.volume));
  }

  play(tone: SoundTone): void {
    if (this.muted || this.volume <= 0) return;
    this.unlock();
    const ctx = this.ctx;
    if (!ctx) return;

    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => undefined);
    }

    const now = ctx.currentTime;
    const gainLevel = this.volume * 0.45;

    if (tone === 'send') {
      this.beep(ctx, now, 540, 680, 0.08, gainLevel * 0.75);
    } else if (tone === 'receive') {
      this.beep(ctx, now, 587, 784, 0.11, gainLevel);
    } else if (tone === 'reaction') {
      this.beep(ctx, now, 720, 960, 0.07, gainLevel * 0.7);
    } else if (tone === 'ping') {
      this.beep(ctx, now, 523.25, 659.25, 0.12, gainLevel);
      this.beep(ctx, now + 0.13, 659.25, 783.99, 0.15, gainLevel);
    }
  }

  startRingtone(): void {
    this.stopRingtone();
    if (this.muted || this.volume <= 0) return;
    this.unlock();

    let count = 0;
    const playBurst = () => {
      const ctx = this.ctx;
      if (!ctx || this.muted) return;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => undefined);
      }
      const now = ctx.currentTime;
      const gain = Math.max(0.25, this.volume) * 0.5;
      // Classic gentle double-chirp phone ring burst
      this.beep(ctx, now, 659.25, 880, 0.16, gain);
      this.beep(ctx, now + 0.18, 880, 987.77, 0.18, gain);
      this.beep(ctx, now + 0.45, 659.25, 880, 0.16, gain);
      this.beep(ctx, now + 0.63, 880, 987.77, 0.2, gain);
      navigator.vibrate?.([400, 180, 400]);
    };

    playBurst();
    this.ringTimer = window.setInterval(() => {
      count += 1;
      if (count >= 7) {
        this.stopRingtone();
        return;
      }
      playBurst();
    }, 1800);
  }

  stopRingtone(): void {
    if (this.ringTimer !== null) {
      window.clearInterval(this.ringTimer);
      this.ringTimer = null;
    }
  }

  private beep(
    ctx: AudioContext,
    startTime: number,
    freqStart: number,
    freqEnd: number,
    duration: number,
    peakGain: number
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freqStart, startTime);
    osc.frequency.exponentialRampToValueAtTime(freqEnd, startTime + duration);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }
}

export const soundEngine = new SoundEngine();
