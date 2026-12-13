import { PerspectiveCamera, Vector3 } from 'three'
import { clamp, damp, TAU } from './math.ts'
import type { Sea } from '../ocean/spectrum.ts'
import type { Vessel } from './vessel.ts'

function dampAngle(current: number, target: number, rate: number, dt: number) {
  let diff = ((target - current + Math.PI) % TAU + TAU) % TAU - Math.PI
  return current + diff * (1 - Math.exp(-rate * dt))
}

const nearRange = 8.8
const farRange = 68
const zoomSpan = Math.log(farRange / nearRange)

export class Chase {
  readonly camera = new PerspectiveCamera(46, 1, 0.11, 2400)
  private target = new Vector3()
  private yaw = 0.0
  private tilt = 0.16
  private range = 20.5
  private currentYaw = this.yaw
  private currentTilt = this.tilt
  private currentRange = this.range
  private lift = 0
  private track = 0
  private height = 0
  private started = false
  private baseFov = 46
  private boostFov = 0
  private shake = 0
  private shakeTime = 0

  resize(aspect: number) {
    this.camera.aspect = aspect
    this.baseFov = clamp(46 + (1.45 - aspect) * 30, 46, 78)
    this.camera.fov = this.baseFov + this.boostFov
    this.camera.updateProjectionMatrix()
  }

  addShake(amount: number) {
    this.shake = Math.min(2.6, Math.max(this.shake, amount))
  }

  pan(dx: number, dy: number) {
    this.yaw -= dx * 0.0047
    this.tilt = clamp(this.tilt + dy * 0.0038, -0.179, 1.31)
  }

  get zoomRatio() {
    return Math.log(farRange / this.range) / zoomSpan
  }

  set zoomRatio(value: number) {
    this.range = clamp(farRange * Math.exp(-clamp(value, 0, 1) * zoomSpan), nearRange, farRange)
  }

  zoom(delta: number) {
    this.range = clamp(this.range * Math.exp(clamp(delta, -1, 1)), nearRange, farRange)
  }

  reset() {
    this.yaw = Math.round(this.yaw / (2 * Math.PI)) * 2 * Math.PI
    this.tilt = 0.16
    this.range = 20.5
  }

  update(boat: Vessel, sea: Sea, dt: number, victory = false) {
    const { camera, target } = this
    if (victory) {
      // Smoothly pull back and rise high to frame the boat and Treasure Island, then hold still (no rotation).
      this.tilt = damp(this.tilt, 0.56, 1.45, dt)
      this.range = damp(this.range, 58, 1.35, dt)
    }

    const airborne = boat.vortexMode !== 'water'
    const desiredRange = airborne ? Math.max(this.range, 34) : this.range
    this.currentYaw = damp(this.currentYaw, this.yaw, victory ? 5 : 18, dt)
    this.currentTilt = damp(this.currentTilt, airborne ? Math.max(this.tilt, 0.14) : this.tilt, victory ? 3.5 : 14, dt)
    this.currentRange = damp(this.currentRange, desiredRange, victory ? 3.2 : airborne ? 4.5 : 10, dt)
    if (!airborne && !victory) {
      // Shortest-angle alignment so returning from a waterspout spin gently faces the bow without spinning multiple turns!
      this.track = dampAngle(this.track, boat.heading, 4.2, dt)
    }

    // Dynamic FOV punch when Shift Boost is active.
    const nextBoostFov = damp(this.boostFov, victory ? 0 : boat.boostLevel * 7.2, 7.5, dt)
    if (Math.abs(nextBoostFov - this.boostFov) > 0.02) {
      this.boostFov = nextBoostFov
      camera.fov = this.baseFov + this.boostFov
      camera.updateProjectionMatrix()
    }

    const a = this.currentYaw - this.track
    const d = this.currentRange * clamp(0.52 / camera.aspect, 1, 1.5)
    const dist = d * Math.cos(this.currentTilt)
    const x = boat.position.x + dist * Math.sin(a)
    const z = boat.position.z + dist * Math.cos(a)
    const carrier = airborne ? 0 : (sea.rogue?.height(boat.position.x, boat.position.z) ?? 0)
    const base = boat.position.y - carrier
    if (!this.started) this.height = base
    this.height = damp(this.height, base, airborne ? 9.5 : 5.7, dt)
    const targetY = carrier + 2.53 + 0.55 * this.height + 0.45 * base + (victory ? 3.2 : 0)
    const cameraY = carrier + 2.53 + this.height * 0.85 + d * Math.sin(this.currentTilt)
    const floor = sea.height(x, z) + 1.04
    let safety = floor
    for (let i = 1; i <= 6; i++) {
      const t = i * 0.103
      const hill = sea.height(x + (boat.position.x - x) * t, z + (boat.position.z - z) * t)
      const clearance = (hill + 0.65 - t * targetY) / (1 - t)
      safety = Math.max(safety, clearance)
    }
    const extra = Math.max(0, safety - cameraY)
    this.lift = this.started ? damp(this.lift, extra, extra > this.lift ? 11 : 2.7, dt) : extra
    this.started = true

    this.shakeTime += dt * 42
    this.shake *= Math.exp(-dt * 4.8)
    const shakeScale = victory ? 0 : this.shake
    const shakeX = Math.sin(this.shakeTime * 1.13) * shakeScale * 0.48
    const shakeY = Math.cos(this.shakeTime * 1.47) * shakeScale * 0.36

    target.set(boat.position.x + shakeX * 0.3, targetY + shakeY * 0.3, boat.position.z)
    camera.position.set(x + shakeX, Math.max(floor, cameraY + this.lift) + shakeY, z)
    camera.lookAt(target)
  }
}
