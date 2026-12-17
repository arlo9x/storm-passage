import { Vector3, type Camera } from 'three'
import { clamp, randomStream, smooth } from '../simulation/math.ts'
import type { Vessel } from '../simulation/vessel.ts'

type Noise = {
  filter: BiquadFilterNode
  gain: GainNode
  source: AudioBufferSourceNode
}

export interface AudioState {
  storm: number
  rainDensity: number
  gustStrength: number
  megaWaveRumble: number
  vortexIntensity: number
  fireIntensity: number
  sunny: number
  fadeToBlack?: number
}

class Mixer {
  readonly context: AudioContext
  private readonly master: GainNode
  private readonly dry: AudioBuffer
  private readonly rumble: AudioBuffer
  private readonly rain: Noise
  private readonly gust: Noise
  private readonly wash: Noise
  private readonly hiss: Noise
  private readonly undertow: Noise
  private readonly vortex: Noise
  private readonly fireCrack: Noise
  private readonly motor: GainNode
  private readonly bow: StereoPannerNode
  private readonly stern: StereoPannerNode
  private readonly sky: StereoPannerNode
  private readonly right = new Vector3()
  private readonly offset = new Vector3()
  private readonly harmonics: OscillatorNode[] = []
  private readonly rand = randomStream(952)
  private lastImpact = -2

  constructor() {
    const ctx = (this.context = new AudioContext({ latencyHint: 'interactive' }))
    if (ctx.state === 'running') void ctx.suspend()
    this.master = ctx.createGain()
    const limiter = ctx.createDynamicsCompressor()
    limiter.threshold.value = -14
    limiter.knee.value = 10
    limiter.ratio.value = 4
    limiter.attack.value = 0.003
    limiter.release.value = 0.36
    this.master.gain.value = 0
    this.master.connect(limiter).connect(ctx.destination)
    this.bow = ctx.createStereoPanner()
    this.stern = ctx.createStereoPanner()
    this.sky = ctx.createStereoPanner()
    for (const source of [this.bow, this.stern, this.sky]) source.connect(this.master)

    this.dry = ctx.createBuffer(2, ctx.sampleRate * 6, ctx.sampleRate)
    this.rumble = ctx.createBuffer(2, ctx.sampleRate * 6, ctx.sampleRate)
    for (let ch = 0; ch < 2; ch++) {
      const white = this.dry.getChannelData(ch),
        brown = this.rumble.getChannelData(ch)
      let last = 0
      for (let i = 0; i < white.length; i++) {
        white[i] = this.rand() * 2 - 1
        last = last * 0.988 + white[i] * 0.069
        brown[i] = last
      }
      const jump = brown[brown.length - 1] - brown[0]
      for (let i = 0; i < 256; i++) brown[i] += jump * (1 - i / 256) ** 2
    }

    this.rain = this.noise(this.dry, 4210, 'bandpass', 0.52)
    this.gust = this.noise(this.rumble, 340, 'bandpass', 1.08)
    this.wash = this.noise(this.rumble, 114, 'lowpass', 0.7, this.stern)
    this.hiss = this.noise(this.dry, 1170, 'bandpass', 0.82, this.bow)
    this.undertow = this.noise(this.rumble, 77, 'lowpass', 1.14)
    this.vortex = this.noise(this.rumble, 210, 'bandpass', 1.6)
    this.fireCrack = this.noise(this.dry, 1650, 'bandpass', 1.4, this.bow)

    this.motor = ctx.createGain()
    this.motor.gain.value = 0
    this.motor.connect(this.stern)
    for (const volume of [0.3, 0.22, 0.11, 0.067, 0.039]) {
      const osc = ctx.createOscillator(),
        level = ctx.createGain()
      osc.frequency.value = 48
      level.gain.value = volume
      osc.connect(level).connect(this.motor)
      this.harmonics.push(osc)
    }
  }

  start() {
    for (const bed of [
      this.rain,
      this.gust,
      this.wash,
      this.hiss,
      this.undertow,
      this.vortex,
      this.fireCrack,
    ])
      bed.source.start(0, this.rand() * 5)
    for (const osc of this.harmonics) osc.start()
  }

  private noise(
    buffer: AudioBuffer,
    frequency: number,
    type: BiquadFilterType,
    q: number,
    bus: AudioNode = this.master,
  ): Noise {
    const ctx = this.context
    const source = ctx.createBufferSource()
    const filter = ctx.createBiquadFilter()
    const gain = ctx.createGain()
    gain.gain.value = 0
    filter.type = type
    filter.frequency.value = frequency
    filter.Q.value = q
    source.buffer = buffer
    source.loop = true
    source.connect(filter).connect(gain).connect(bus)
    return { filter, gain, source }
  }

  hit(
    when: number,
    volume: number,
    frequency: number,
    decay: number,
    brightness = false,
    bus: AudioNode = this.sky,
  ) {
    const { source, filter, gain } = this.noise(
      brightness ? this.dry : this.rumble,
      frequency,
      'lowpass',
      1.1,
      bus,
    )
    const peak = when + Math.min(0.08, decay * 0.05)
    gain.gain.setValueAtTime(0.00001, when)
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, volume), peak)
    gain.gain.exponentialRampToValueAtTime(0.0001, when + decay)
    filter.frequency.setValueAtTime(frequency, peak)
    filter.frequency.exponentialRampToValueAtTime(Math.max(30, frequency * 0.38), when + decay)
    source.playbackRate.value = 0.77 + this.rand() * 0.31
    source.start(when, this.rand() * 5)
    source.stop(when + decay + 0.1)
    source.onended = () => {
      source.disconnect()
      filter.disconnect()
      gain.disconnect()
    }
  }

  playExplosion(intensity: number) {
    const now = this.context.currentTime
    const s = clamp(intensity, 0.4, 2)
    this.hit(now, 1.35 * s, 220, 1.65, false, this.bow)
    this.hit(now, 0.95 * s, 2600, 0.72, true, this.bow)
    this.hit(now + 0.06, 0.85 * s, 95, 2.2, false, this.master)
  }

  playSplashdown(intensity: number) {
    const now = this.context.currentTime
    const s = clamp(intensity, 0.5, 2)
    this.hit(now, 1.45 * s, 145, 1.9, false, this.bow)
    this.hit(now + 0.02, 1.1 * s, 3200, 1.45, true, this.bow)
    this.hit(now + 0.09, 0.95 * s, 85, 2.4, false, this.master)
  }

  playMonsterEmerge() {
    const ctx = this.context
    const now = ctx.currentTime
    // 1. Colossal underwater ocean breach roar & wall of water bursting upward
    this.hit(now, 1.85, 110, 2.8, false, this.master)
    this.hit(now + 0.08, 1.35, 1650, 2.2, true, this.bow)
    // 2. Terrifying deep Leviathan guttural roar (layered detuned low oscillators through resonant formant)
    const freqs = [54, 68, 82, 109]
    for (let i = 0; i < freqs.length; i++) {
      const osc = ctx.createOscillator()
      const filter = ctx.createBiquadFilter()
      const gain = ctx.createGain()
      osc.type = i < 2 ? 'sawtooth' : 'triangle'
      osc.frequency.setValueAtTime(freqs[i] * 1.18, now)
      osc.frequency.exponentialRampToValueAtTime(freqs[i] * 0.56, now + 1.85)
      filter.type = 'bandpass'
      filter.Q.value = 3.2
      filter.frequency.setValueAtTime(260 + i * 95, now)
      filter.frequency.exponentialRampToValueAtTime(85 + i * 28, now + 1.85)
      gain.gain.setValueAtTime(0.0001, now)
      gain.gain.exponentialRampToValueAtTime(0.18 - i * 0.025, now + 0.28)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 2.05)
      osc.connect(filter).connect(gain).connect(this.master)
      osc.start(now)
      osc.stop(now + 2.15)
      osc.onended = () => {
        osc.disconnect()
        filter.disconnect()
        gain.disconnect()
      }
    }
  }

  playMonsterChomp() {
    const ctx = this.context
    const now = ctx.currentTime
    // Brutal colossal jaw-slam sub-bass shockwave + metallic steel crunch + roaring splash!
    this.hit(now, 2.2, 130, 1.8, false, this.master)
    this.hit(now, 1.65, 2900, 0.55, true, this.bow)
    this.hit(now + 0.04, 1.45, 780, 0.85, true, this.master)
    this.hit(now + 0.08, 1.7, 72, 2.4, false, this.master)
    // Resonant low bone/hull snap thump
    const thump = ctx.createOscillator()
    const tGain = ctx.createGain()
    thump.type = 'sine'
    thump.frequency.setValueAtTime(118, now)
    thump.frequency.exponentialRampToValueAtTime(26, now + 0.42)
    tGain.gain.setValueAtTime(0.45, now)
    tGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.48)
    thump.connect(tGain).connect(this.master)
    thump.start(now)
    thump.stop(now + 0.52)
    thump.onended = () => {
      thump.disconnect()
      tGain.disconnect()
    }
  }

  playMonsterSubmerge() {
    const now = this.context.currentTime
    this.hit(now, 1.5, 165, 2.3, false, this.master)
    this.hit(now + 0.12, 1.1, 1450, 1.8, true, this.bow)
    this.hit(now + 0.25, 1.25, 68, 2.9, false, this.master)
  }

  update(
    t: number,
    boat: Vessel,
    state: AudioState,
    thunder: boolean,
    camera: Camera,
    strike: Vector3,
  ) {
    const now = this.context.currentTime
    const ear = camera.position
    const right = this.right.set(1, 0, 0).applyQuaternion(camera.quaternion)
    const delta = this.offset
    const calm = clamp(state.sunny, 0, 1)
    const blackout = clamp(state.fadeToBlack ?? 0, 0, 1)
    const stormActive = (1 - calm) * (1 - blackout * 0.92)

    // Final mega-wave deep roar.
    this.undertow.gain.gain.setTargetAtTime(0.75 * state.megaWaveRumble * stormActive, now, 0.16)
    this.undertow.filter.frequency.setTargetAtTime(72 + state.megaWaveRumble * 115, now, 0.21)

    // Waterspout roaring vortex wind.
    const vx = clamp(state.vortexIntensity, 0, 1) * stormActive
    this.vortex.gain.gain.setTargetAtTime(0.68 * vx, now, 0.14)
    this.vortex.filter.frequency.setTargetAtTime(160 + 480 * vx, now, 0.16)

    // Onboard fire crackling.
    this.fireCrack.gain.gain.setTargetAtTime(0.14 * clamp(state.fireIntensity, 0, 1) * stormActive, now, 0.18)

    boat.local(delta, 0, 0.85, -5.4).sub(ear)
    const front = clamp(32 / (10 + delta.length()), 0.39, 1.54)
    this.bow.pan.setTargetAtTime(clamp(delta.normalize().dot(right) * 1.72, -0.81, 0.81), now, 0.081)
    boat.local(delta, 0, 0.35, 4.7).sub(ear)
    const rear = clamp(25 / (9 + delta.length()), 0.3, 1.54)
    this.stern.pan.setTargetAtTime(clamp(delta.normalize().dot(right) * 1.72, -0.81, 0.81), now, 0.081)
    if (thunder)
      this.sky.pan.setTargetAtTime(
        delta.copy(strike).sub(ear).normalize().dot(right) * 0.65,
        now,
        0.015,
      )

    const speed = smooth(0, 28, Math.abs(boat.speed))
    const thrust = Math.abs(boat.throttle)
    const boost = boat.boostLevel
    const impact = boat.impact
    const wave = clamp(0.08 * Math.abs(boat.heaveVelocity), 0, 1)
    const wind =
      (0.45 +
        0.28 * state.storm +
        0.42 * state.gustStrength +
        0.12 * Math.sin(t * 0.77) +
        0.09 * wave +
        0.54 * state.megaWaveRumble) *
      stormActive

    this.rain.gain.gain.setTargetAtTime((0.05 + 0.085 * state.rainDensity) * stormActive, now, 0.24)
    this.gust.gain.gain.setTargetAtTime(0.14 * wind + 0.24 * state.gustStrength * stormActive, now, 0.35)
    this.gust.filter.frequency.setTargetAtTime(140 + 520 * wind, now, 0.35)
    this.wash.gain.gain.setTargetAtTime(
      ((0.22 + 0.28 * wave + 0.29 * impact + 0.22 * boost) * stormActive + 0.06 * calm) * rear,
      now,
      0.16,
    )
    this.hiss.gain.gain.setTargetAtTime(
      ((0.04 + 0.24 * impact + 0.14 * speed * boat.bowContact) * stormActive + 0.025 * calm) * front,
      now,
      0.095,
    )
    this.hiss.filter.frequency.setTargetAtTime(980 + 1221 * impact + speed * 520 + boost * 480, now, 0.095)

    // Engine harmonics roar higher and louder during Shift Boost!
    const hz = 32 + thrust * 31 + speed * 12 + boost * 24 + Math.sin(t * 9) * 0.34
    const motorVol =
      (0.048 + speed * 0.055 + thrust * 0.06 + boost * 0.085) *
      (1 - calm * 0.75) *
      (1 - blackout) *
      rear
    this.motor.gain.setTargetAtTime(motorVol, now, 0.15)
    for (let i = 0; i < this.harmonics.length; i++) {
      this.harmonics[i].frequency.setTargetAtTime(hz * (i + 1) + i * 0.263, now, 0.2)
    }

    if (boat.slam > 0.265 && t - this.lastImpact > 0.48 && calm < 0.3) {
      this.lastImpact = t
      this.hit(now, 0.64 * boat.slam * front, 155, 1.18, false, this.bow)
      this.hit(now + 0.032, 0.47 * boat.slam * front, 2461, 1.98, true, this.bow)
    }
    if (thunder && calm < 0.3) {
      this.hit(now, 1.31, 190, 2.1)
      this.hit(now + 0.048, 0.48, 1147, 1.46, true)
      for (let i = 0; i < 8; i++) {
        this.hit(
          now + 0.16 + i * 0.28 + this.rand() * 0.16,
          (1 - i * 0.085) * 1.32,
          59 + this.rand() * 62,
          2.0 + this.rand() * 3.4,
        )
      }
    }
  }

  fade(active: boolean) {
    const now = this.context.currentTime
    this.master.gain.setTargetAtTime(active ? 0.56 : 0, now, active ? 0.175 : 0.055)
  }
}

export class StormAudio {
  private mix?: Mixer
  private started = false
  private running = false
  private muted = false
  private paused = false
  private nextThunder = Infinity

  constructor() {
    this.prepare()
  }

  private prepare() {
    if (!window.AudioContext) return
    try {
      this.mix ??= new Mixer()
    } catch {
      // Ignore audio initialization failure when blocked before user gesture.
    }
  }

  unlock() {
    if (this.muted) return
    if (!this.mix) this.prepare()
    if (!this.mix) return
    if (!this.started) {
      this.mix.start()
      this.started = true
    }
    this.sync()
  }

  toggle() {
    this.muted = !this.muted
    this.unlock()
    this.sync()
    return !this.muted
  }

  pause(value: boolean) {
    this.paused = value
    this.sync()
  }

  playExplosion(intensity = 1) {
    if (this.started && !this.paused && !this.muted) this.mix?.playExplosion(intensity)
  }

  playSplashdown(intensity = 1) {
    if (this.started && !this.paused && !this.muted) this.mix?.playSplashdown(intensity)
  }

  playMonsterEmerge() {
    if (this.started && !this.paused && !this.muted) this.mix?.playMonsterEmerge()
  }

  playMonsterChomp() {
    if (this.started && !this.paused && !this.muted) this.mix?.playMonsterChomp()
  }

  playMonsterSubmerge() {
    if (this.started && !this.paused && !this.muted) this.mix?.playMonsterSubmerge()
  }

  private sync() {
    if (!this.mix || !this.started) return
    const active = !this.paused && !this.muted
    if (active !== this.running) {
      this.mix.fade(active)
      this.running = active
    }
    if (this.paused && this.mix.context.state === 'running') void this.mix.context.suspend()
    if (!this.paused && this.mix.context.state !== 'running') void this.mix.context.resume()
  }

  update(
    t: number,
    boat: Vessel,
    state: AudioState,
    delay: number,
    camera: Camera,
    strike: Vector3,
  ) {
    if (delay > 0) this.nextThunder = Math.min(this.nextThunder, t + delay)
    const thunder = t >= this.nextThunder
    if (thunder) this.nextThunder = Infinity
    if (this.started && !this.paused)
      this.mix?.update(t, boat, state, thunder, camera, strike)
  }
}
