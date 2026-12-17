import { Euler, Quaternion, Vector3 } from 'three'
import { clamp, damp, smooth } from './math.ts'
import type { Sea } from '../ocean/spectrum.ts'
import type { HandlingModifiers } from '../boat/damage.ts'
import type { VortexSample, WaterspoutInstance } from '../atmosphere/waterspout.ts'

export interface Helm {
  thrust: number
  turn: number
}

export interface SplashdownEvent {
  position: Vector3
  impactSpeed: number
  pitch: number
  roll: number
}

export interface MonsterGrip {
  anchorX: number
  anchorZ: number
  clamped: boolean
  liftY: number
  pitchTarget: number
  rollTarget: number
  clampPos: Vector3
  clampQuat: Quaternion
}

export interface VesselEnvironment {
  wind?: Vector3
  headCurrent?: number
  handling?: HandlingModifiers
  vortex?: VortexSample
  sinking?: boolean
  monster?: MonsterGrip
}

// Local frame in metres, bow towards -Z. Stations run from transom to stem.
const probes: { x: number; z: number; weight: number }[] = []
for (const [z, halfBeam, weight] of [
  [5.55, 1.7, 0.94],
  [3.42, 1.86, 1.06],
  [1.18, 1.9, 1.1],
  [-1.18, 1.8, 1.1],
  [-3.42, 1.52, 1.06],
  [-5.55, 0.78, 0.94],
]) {
  for (const ratio of [-1, -0.39, 0.39, 1]) probes.push({ x: halfBeam * ratio, z, weight })
}
const area = probes.reduce((a, p) => a + p.weight, 0)
const momentX = probes.reduce((a, p) => a + p.weight * p.x * p.x, 0)
const momentZ = probes.reduce((a, p) => a + p.weight * p.z * p.z, 0)

export const speedScale = 2.28

export class Vessel {
  readonly position = new Vector3()
  readonly attitude = new Quaternion()
  private euler = new Euler(0, 0, 0, 'YXZ')
  speed = 10 * speedScale
  throttle = 0
  boostLevel = 0
  rudder = 0
  heading = 0
  yawRate = 0
  pitch = 0
  roll = 0
  heaveVelocity = 0
  private pitchRate = 0
  private rollRate = 0
  private drift = 0
  private level = 0
  private bowWater = 0
  private previousDepth = 0
  private carrier = 0
  private initialized = false
  private sinkDepth = 0

  // Waterspout airborne capture & free-fall state.
  vortexMode: 'water' | 'captured' | 'falling' = 'water'
  private capturedSpout: WaterspoutInstance | null = null
  private captureAngle = 0
  private captureRadius = 14
  private captureTimer = 0
  private captureTargetHeight = 42
  private vortexCooldown = 0
  private readonly airVel = new Vector3()
  private readonly airSpin = new Vector3()
  lastSplashdown: SplashdownEvent | null = null

  impact = 0
  slam = 0
  bowContact = 0
  readonly course = new Vector3()

  reset(x = 0, z = 0) {
    this.position.set(x, 0, z)
    this.attitude.identity()
    this.speed = 6 * speedScale
    this.throttle = 0
    this.boostLevel = 0
    this.rudder = 0
    this.heading = 0
    this.yawRate = 0
    this.pitch = 0
    this.roll = 0
    this.heaveVelocity = 0
    this.pitchRate = 0
    this.rollRate = 0
    this.drift = 0
    this.level = 0
    this.bowWater = 0
    this.previousDepth = 0
    this.carrier = 0
    this.initialized = false
    this.sinkDepth = 0
    this.vortexMode = 'water'
    this.capturedSpout = null
    this.captureTimer = 0
    this.vortexCooldown = 0
    this.airVel.set(0, 0, 0)
    this.airSpin.set(0, 0, 0)
    this.lastSplashdown = null
    this.impact = 0
    this.slam = 0
    this.bowContact = 0
    this.course.set(0, 0, -this.speed)
  }

  get controlLocked(): boolean {
    return this.vortexMode !== 'water'
  }

  private advance(dt: number, control: Helm, sea: Sea, env: VesselEnvironment) {
    const handling = env.handling
    const propulsion = env.sinking ? 0 : (handling?.propulsion ?? 1)
    const steering = env.sinking ? 0 : (handling?.steering ?? 1)
    const bowDragScale = handling?.bowDragScale ?? 1

    const inMonster = Boolean(env.monster)
    const command = env.sinking || inMonster ? 0 : control.thrust

    this.throttle = damp(this.throttle, command, command < this.throttle ? 6.4 : 5.2, dt)
    this.rudder = damp(this.rudder, env.sinking || inMonster ? 0 : control.turn, 10.8, dt)
    this.boostLevel = smooth(24, 48, this.speed)

    // Full normal throttle now delivers the previous Shift-Boost top speed (~52-54 m/s)!
    const baseForce = this.throttle < 0 ? 6.2 : 18.2
    const throttleForce = this.throttle * baseForce * propulsion

    const entryDrag =
      this.speed > 0
        ? (0.44 * smooth(0.16, 0.48, this.pitch) + this.impact * 0.24 * this.bowContact) *
          bowDragScale
        : 0
    let pace = this.speed / speedScale
    const drag = entryDrag + (pace < 0 ? 0.115 : 0.0305) * Math.abs(pace) + 0.132
    pace +=
      (throttleForce -
        pace * (drag + Math.abs(this.rudder) * 0.044) -
        this.pitch * Math.min(4.6, Math.abs(pace) * 0.68)) *
      dt
    this.speed = pace * speedScale

    // Responsive, agile steering even at lower speeds.
    const steer = clamp(Math.abs(pace) / 5.8, 0.45, 1.38)
    const targetYaw =
      this.rudder * steer * 0.94 * steering * (pace < -0.28 ? -1 : 1)
    this.yawRate = damp(this.yawRate, targetYaw, 6.0, dt)

    const sine = Math.sin(this.heading),
      cosine = Math.cos(this.heading)

    // Direct physical interaction with wind gusts and oncoming wave slopes.
    const wind = env.wind
    if (wind && !inMonster) {
      // Crosswind pushes laterally and weathervanes the bow.
      const crossWind = wind.x * cosine + wind.z * sine
      const headWind = -wind.x * sine + wind.z * cosine
      this.yawRate += clamp(crossWind * 0.012, -0.35, 0.35) * dt
      this.drift += crossWind * 0.095 * dt
      pace -= clamp(headWind * 0.055, -0.4, 1.65) * dt
      this.speed = pace * speedScale
    }

    // Wave slope gravity push & broaching torque.
    let wavePushX = 0
    let wavePushZ = 0
    if (typeof sea.slope === 'function' && !inMonster) {
      const sl = sea.slope(this.position.x, this.position.z)
      wavePushX = -sl.x * 4.8
      wavePushZ = -sl.z * 4.8
      const crossSlope = sl.x * cosine + sl.z * sine
      this.yawRate += clamp(crossSlope * 0.42, -0.45, 0.45) * dt
    }

    this.heading += this.yawRate * dt
    this.drift = damp(this.drift, -pace * this.yawRate * 0.18 - this.roll * 1.45, 2.2, dt)

    const headCurrent = inMonster ? 0 : (env.headCurrent ?? 0.55)
    const vx = (pace * sine + this.drift * cosine) * speedScale + wavePushX
    const vz = (-pace * cosine + this.drift * sine) * speedScale + headCurrent + wavePushZ

    // Waterspout suction & swirl force when inside the outer influence radius.
    // Release suction while vortexCooldown is active so a vessel that just splashed down can escape cleanly!
    let pullX = 0
    let pullZ = 0
    if (env.vortex && !env.sinking && !inMonster) {
      const pullScale = this.vortexCooldown > 0 ? smooth(2.6, 0, this.vortexCooldown) : 1
      pullX = env.vortex.pullX * pullScale
      pullZ = env.vortex.pullZ * pullScale
    }

    if (env.monster && !env.monster.clamped) {
      // Suction of the erupting water dome centers the ship right into the monster's rising open jaws!
      this.speed *= Math.exp(-dt * 4.2)
      const nextX = damp(this.position.x, env.monster.anchorX, 4.2, dt)
      const nextZ = damp(this.position.z, env.monster.anchorZ, 4.2, dt)
      const dtSafe = Math.max(0.001, dt)
      this.course.set((nextX - this.position.x) / dtSafe, 0, (nextZ - this.position.z) / dtSafe)
      this.position.x = nextX
      this.position.z = nextZ
      return
    }

    this.course.set(vx + pullX, 0, vz + pullZ)
    this.position.addScaledVector(this.course, dt)
  }

  private stepCaptured(dt: number, sea: Sea) {
    const sp = this.capturedSpout
    if (!sp) {
      this.vortexMode = 'falling'
      return
    }
    this.captureTimer += dt
    this.throttle = damp(this.throttle, 0, 5, dt)
    this.boostLevel = damp(this.boostLevel, 0, 8, dt)
    this.rudder = 0

    // Spiral rapidly upward around the 3D tornado column, completely out of player control.
    const angularSpeed = (3.4 + this.captureTimer * 0.65) * sp.spinDir
    this.captureAngle += angularSpeed * dt
    const waterY = sea.height(sp.position.x, sp.position.z)
    const progress = clamp(this.captureTimer / 2.75, 0, 1)
    const targetRadius = 11 + 7 * progress
    this.captureRadius = damp(this.captureRadius, targetRadius, 3.5, dt)

    const liftSpeed = 14.5 + 10.5 * (1 - progress * 0.35)
    const newY = this.position.y + liftSpeed * dt
    const hNorm = clamp((newY - waterY) / sp.height, 0, 1)
    // Match visual funnel sway so the ship visibly rides the twisting vortex wall.
    const nextX = sp.position.x + Math.cos(this.captureAngle) * this.captureRadius
    const nextZ = sp.position.z + Math.sin(this.captureAngle) * this.captureRadius

    const dtSafe = Math.max(0.001, dt)
    this.course.set((nextX - this.position.x) / dtSafe, 0, (nextZ - this.position.z) / dtSafe)
    this.heaveVelocity = (newY - this.position.y) / dtSafe
    this.position.set(nextX, newY, nextZ)

    // Chaotic tumbling pitch/roll/yaw while suspended inside the waterspout.
    this.heading += angularSpeed * 1.15 * dt
    this.pitch = clamp(Math.sin(this.captureTimer * 4.3) * 0.88 + 0.25 * hNorm, -1.15, 1.15)
    this.roll = clamp(Math.cos(this.captureTimer * 5.1) * 1.1, -1.25, 1.25)
    this.attitude.setFromEuler(this.euler.set(this.pitch, -this.heading, this.roll))

    // Once lifted to apex height, hurl the vessel far clear of the waterspout's drift path into 3D free-fall
    // so it splashes down well away from the funnel and cannot be sucked back in!
    if (newY >= waterY + this.captureTargetHeight || this.captureTimer >= 2.85) {
      const outX = Math.cos(this.captureAngle)
      const outZ = Math.sin(this.captureAngle)
      const tanX = -outZ * sp.spinDir
      const tanZ = outX * sp.spinDir
      const flingDirX = sp.vx !== 0 ? -Math.sign(sp.vx) : Math.sign(outX || 1)
      const rawVx = outX * 18 + tanX * 12
      const rawVz = outZ * 18 + tanZ * 12
      const ejectVx = rawVx * 0.4 + flingDirX * 24
      const ejectVz = Math.min(-14, rawVz * 0.4 - 16)
      this.airVel.set(ejectVx, 7.0, ejectVz)
      this.airSpin.set(
        (Math.sin(this.captureAngle * 3) * 0.8 + 0.5) * 1.35,
        sp.spinDir * 1.85,
        Math.cos(this.captureAngle * 2) * 1.65,
      )
      this.vortexMode = 'falling'
      this.capturedSpout = null
    }
  }

  private stepFalling(dt: number, sea: Sea) {
    this.throttle = 0
    this.boostLevel = 0
    this.rudder = 0

    // Real 3D gravity free-fall back toward the sea.
    this.airVel.y -= 9.81 * dt
    this.airVel.x *= Math.exp(-0.14 * dt)
    this.airVel.z *= Math.exp(-0.14 * dt)
    this.position.addScaledVector(this.airVel, dt)
    this.course.set(this.airVel.x, 0, this.airVel.z)
    this.heaveVelocity = this.airVel.y

    this.pitch = clamp(this.pitch + this.airSpin.x * dt, -1.3, 1.3)
    this.heading += this.airSpin.y * dt
    this.roll = clamp(this.roll + this.airSpin.z * dt, -1.35, 1.35)
    this.attitude.setFromEuler(this.euler.set(this.pitch, -this.heading, this.roll))

    const waterY = sea.height(this.position.x, this.position.z)
    if (this.position.y <= waterY + 0.25) {
      // VIOLENT SPLASHDOWN IMPACT!
      const impactSpeed = Math.abs(this.airVel.y)
      this.lastSplashdown = {
        position: this.position.clone(),
        impactSpeed,
        pitch: this.pitch,
        roll: this.roll,
      }
      this.position.y = waterY - 0.55
      this.level = waterY
      this.bowWater = waterY
      this.carrier = sea.rogue?.height(this.position.x, this.position.z) ?? 0
      this.heaveVelocity = -Math.min(10.5, impactSpeed * 0.42)
      this.pitchRate = this.airSpin.x * 0.65
      this.rollRate = this.airSpin.z * 0.65
      // Wrap heading into [-PI, PI] after multi-turn tornado spin so steering & camera stay clean.
      this.heading = (((this.heading + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) - Math.PI
      // Convert horizontal momentum into residual speed along heading.
      const fwdX = Math.sin(this.heading),
        fwdZ = -Math.cos(this.heading)
      this.speed = clamp((this.airVel.x * fwdX + this.airVel.z * fwdZ) * 0.45, -8, 18)
      this.impact = 1
      this.slam = 1
      this.vortexMode = 'water'
      this.vortexCooldown = 5.8
    }
  }

  followWave(sea: Sea) {
    if (this.vortexMode !== 'water') return
    const p = this.position
    const carrier = sea.rogue?.height(p.x, p.z) ?? 0
    const change = carrier - this.carrier
    this.carrier = carrier
    p.y += change
    this.level += change
    this.bowWater += change
  }

  step(dt: number, sea: Sea, control: Helm, env: VesselEnvironment = {}) {
    this.lastSplashdown = null
    if (this.vortexCooldown > 0) this.vortexCooldown = Math.max(0, this.vortexCooldown - dt)

    // Once the giant Sea Monster's jaws clamp shut around the ship, lock the crushed hull to the jaws!
    if (env.monster?.clamped) {
      this.throttle = 0
      this.boostLevel = 0
      this.rudder = 0
      this.speed = 0
      this.vortexMode = 'water'
      this.capturedSpout = null
      this.course.set(0, 0, 0)
      this.position.copy(env.monster.clampPos)
      this.attitude.copy(env.monster.clampQuat)
      this.impact = 1
      this.slam = 0
      return
    }

    // Check for waterspout core capture!
    if (
      this.vortexMode === 'water' &&
      this.vortexCooldown <= 0 &&
      !env.sinking &&
      !env.monster &&
      env.vortex?.inCore &&
      env.vortex.spout
    ) {
      this.vortexMode = 'captured'
      this.capturedSpout = env.vortex.spout
      this.captureTimer = 0
      this.captureAngle = Math.atan2(
        this.position.z - env.vortex.spout.position.z,
        this.position.x - env.vortex.spout.position.x,
      )
      this.captureRadius = Math.max(
        9,
        Math.hypot(
          this.position.x - env.vortex.spout.position.x,
          this.position.z - env.vortex.spout.position.z,
        ),
      )
      this.captureTargetHeight = 40 + (Math.abs(Math.sin(this.position.x * 0.17 + this.position.z * 0.13)) * 10)
    }

    if (this.vortexMode === 'captured') {
      this.stepCaptured(dt, sea)
      return
    }
    if (this.vortexMode === 'falling') {
      this.stepFalling(dt, sea)
      return
    }

    this.advance(dt, control, sea, env)

    this.followWave(sea)
    const sn = Math.sin(this.heading),
      cs = Math.cos(this.heading)
    const p = this.position
    const steep = smooth(0, 18, Math.abs(this.carrier))
    let mean = 0,
      xx = 0,
      zz = 0,
      bow = 0
    for (const probe of probes) {
      const { x, z, weight } = probe
      const h = sea.height(p.x + cs * x - sn * z, p.z + sn * x + cs * z)
      mean += weight * h
      xx += weight * x * h
      zz += weight * z * h
      if (z < -5) bow += h * 0.25
    }
    const water = mean / area
    const planing = smooth(3, 16, this.speed / speedScale)
    if (env.sinking) this.sinkDepth = Math.min(7.5, this.sinkDepth + dt * 1.15)
    const monsterLift = env.monster ? env.monster.liftY : 0
    const targetLevel = water - 0.153 + planing * (0.095 + 0.08 * this.boostLevel) - this.sinkDepth + monsterLift
    const pitchBias = (env.handling?.pitchBias ?? 0) + (env.monster ? env.monster.pitchTarget : 0)
    const rollBias = (env.handling?.rollBias ?? 0) + (env.monster ? env.monster.rollTarget : 0)
    const windRoll = env.wind && !env.monster
      ? clamp((env.wind.x * cs + env.wind.z * sn) * 0.009, -0.14, 0.14)
      : 0
    const sinkTilt = env.sinking ? 0.42 * clamp(this.sinkDepth / 4, 0, 1) : 0

    const targetPitch = clamp(
      Math.atan(-zz / momentZ) * 0.94 + planing * (0.058 + 0.065 * this.boostLevel) + pitchBias + sinkTilt * 0.55,
      -0.58 - 0.49 * steep,
      0.58 + 0.5 * steep,
    )
    const targetRoll = clamp(
      Math.atan(xx / momentX) * 0.76 -
        ((this.yawRate * this.speed) / speedScale) * 0.028 +
        rollBias +
        windRoll +
        sinkTilt,
      -0.78 - 0.24 * steep,
      0.78 + 0.24 * steep,
    )
    if (!this.initialized) {
      p.y = this.level = targetLevel
      this.pitch = targetPitch
      this.roll = targetRoll
      this.bowWater = bow
      this.previousDepth = bow - p.y - 5.55 * Math.sin(this.pitch)
      this.initialized = true
    }
    const dtSafe = Math.max(0.001, dt)
    const rise = clamp((targetLevel - this.level) / dtSafe, -10, 10)
    const slammingSpeed = (bow - this.bowWater) / dtSafe - this.heaveVelocity - 5.55 * this.pitchRate
    this.bowWater = bow
    this.level = targetLevel
    const steps = Math.max(1, Math.ceil(dt * 100))
    const h = dt / steps
    for (let i = 0; i < steps; i++) {
      const submerged = targetLevel - p.y
      const lift = submerged * 88 + (rise * 0.69 - this.heaveVelocity) * 12.7
      this.heaveVelocity += clamp(lift, -9.81 - 13 * smooth(0.1, 1.2, -submerged), 38) * h
      this.heaveVelocity = clamp(this.heaveVelocity, -10.5, 9.2)
      p.y += this.heaveVelocity * h
      const deflection = targetPitch - this.pitch
      this.pitchRate += (deflection * 77 - this.pitchRate * 11.45) * h
      this.rollRate += ((targetRoll - this.roll) * 34 - this.rollRate * 6.1) * h
      this.pitch += this.pitchRate * h
      this.roll += this.rollRate * h
    }
    const separation = p.y - targetLevel
    if (separation > 0.58) {
      const excess = separation - 0.58
      const tension = 1 - Math.exp(-12 * dt * excess)
      p.y -= excess * tension
      this.heaveVelocity = damp(this.heaveVelocity, Math.min(rise, 0), tension * 22, dt)
    }
    if (p.y < targetLevel - 0.72 && !env.sinking) {
      p.y = targetLevel - 0.72
      this.heaveVelocity = Math.max(this.heaveVelocity, Math.min(4.2, rise * 0.55))
    }
    const depth = bow - p.y - 5.55 * Math.sin(this.pitch)
    const reentry = smooth(-0.97, 0.12, depth)
    this.bowContact = smooth(-1.4, -0.25, depth)
    this.slam = Math.max(
      0,
      smooth(1.9, 10, slammingSpeed) * reentry * smooth(0, 0.3, depth - this.previousDepth + 0.16),
    )
    this.impact = Math.max(this.slam, this.impact * Math.exp(-dt * 3.1))
    this.previousDepth = depth
    this.attitude.setFromEuler(this.euler.set(this.pitch, -this.heading, this.roll))
  }

  local(point: Vector3, x: number, y: number, z: number) {
    return point.set(x, y, z).applyQuaternion(this.attitude).add(this.position)
  }
}
