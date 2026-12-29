// Procedural Web Audio API Synthesizer for Engine, Tire Screech Drift, Items & Countdown
class SoundEngine {
  constructor() {
    this.ctx = null;
    this.engineOsc = null;
    this.engineGain = null;
    this.driftOsc = null;
    this.driftGain = null;
  }

  init() {
    if (this.ctx) return;
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioContext();

    // Continuous Engine Hum
    this.engineOsc = this.ctx.createOscillator();
    this.engineGain = this.ctx.createGain();
    this.engineOsc.type = 'sawtooth';
    this.engineOsc.frequency.value = 55;
    this.engineGain.gain.value = 0.0;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 280;

    this.engineOsc.connect(filter);
    filter.connect(this.engineGain);
    this.engineGain.connect(this.ctx.destination);
    this.engineOsc.start();

    // Drift Tire Screech Synth
    this.driftOsc = this.ctx.createOscillator();
    this.driftGain = this.ctx.createGain();
    this.driftOsc.type = 'triangle';
    this.driftOsc.frequency.value = 340;
    this.driftGain.gain.value = 0.0;

    this.driftOsc.connect(this.driftGain);
    this.driftGain.connect(this.ctx.destination);
    this.driftOsc.start();
  }

  updateEngine(speedRatio, isBoat, isRacing, isDrifting, driftLevel) {
    if (!this.ctx || !this.engineOsc) return;
    if (!isRacing) {
      this.engineGain.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.1);
      this.driftGain.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.05);
      return;
    }

    const baseFreq = isBoat ? 42 : 58;
    const maxFreq = isBoat ? 140 : 210;
    const targetFreq = baseFreq + Math.abs(speedRatio) * (maxFreq - baseFreq);
    this.engineOsc.frequency.setTargetAtTime(targetFreq, this.ctx.currentTime, 0.08);
    this.engineGain.gain.setTargetAtTime(0.05, this.ctx.currentTime, 0.1);

    if (isDrifting) {
      const screechFreq = driftLevel === 2 ? 520 : 390;
      this.driftOsc.frequency.setTargetAtTime(screechFreq, this.ctx.currentTime, 0.05);
      this.driftGain.gain.setTargetAtTime(0.035, this.ctx.currentTime, 0.05);
    } else {
      this.driftGain.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.06);
    }
  }

  playTone(freq, type = 'sine', duration = 0.18, volume = 0.15) {
    if (!this.ctx) this.init();
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, this.ctx.currentTime);
    gain.gain.setValueAtTime(volume, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + duration);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start();
    osc.stop(this.ctx.currentTime + duration);
  }

  playHop() {
    this.playTone(240, 'sine', 0.12, 0.14);
  }

  playCountdown(isGo = false) {
    this.playTone(isGo ? 880 : 440, 'triangle', isGo ? 0.45 : 0.2, 0.2);
  }

  playItemPickup() {
    this.playTone(587.33, 'sine', 0.1, 0.15);
    setTimeout(() => this.playTone(880, 'sine', 0.18, 0.15), 80);
  }

  playBoost(isSuper = false) {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(isSuper ? 210 : 160, this.ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(isSuper ? 680 : 500, this.ctx.currentTime + 0.5);
    gain.gain.setValueAtTime(0.18, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.55);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start();
    osc.stop(this.ctx.currentTime + 0.55);
  }

  playHit() {
    this.playTone(110, 'square', 0.35, 0.22);
  }
}

window.soundEngine = new SoundEngine();
