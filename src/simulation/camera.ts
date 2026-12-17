import { PerspectiveCamera, Vector3 } from 'three'
import { clamp, damp, smooth, TAU } from './math.ts'
import type { Sea } from '../ocean/spectrum.ts'
import type { Vessel } from './vessel.ts'

function dampAngle(current: number, target: number, rate: number, dt: number) {
  let diff = ((target - current + Math.PI) % TAU + TAU) % TAU - Math.PI
  return current + diff * (1 - Math.exp(-rate * dt))
}

const nearRange = 8.8
const farRange = 68
const zoomSpan = Math.log(farRange / nearRange)

export interface MonsterCameraTarget {
  anchor: Vector3
  yaw: number
  baseWaterY: number
  phaseTime: number
}

export class Chase {
  readonly camera = new PerspectiveCamera(46, 1, 0.11, 2400)
  private target = new Vector3()
  private monsterCamPos = new Vector3()
  private monsterLookPos = new Vector3()
  private inMonsterShot = false
  private monsterSide = 1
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
    this.inMonsterShot = false
  }

  update(boat: Vessel, sea: Sea, dt: number, monster?: MonsterCameraTarget | null) {
    const { camera, target } = this

    this.shakeTime += dt * 42
    this.shake *= Math.exp(-dt * 4.4)
    const shakeX = Math.sin(this.shakeTime * 1.13) * this.shake * 0.54
    const shakeY = Math.cos(this.shakeTime * 1.47) * this.shake * 0.42

    // Dedicated cinematic 3/4 broadside hero camera when the giant Sea Monster erupts and chomps the ship!
    if (monster) {
      if (!this.inMonsterShot) {
        this.inMonsterShot = true
        this.monsterCamPos.copy(camera.position)
        this.monsterLookPos.copy(target)
        const cs0 = Math.cos(monster.yaw)
        const sn0 = Math.sin(monster.yaw)
        const localCamX =
          (camera.position.x - monster.anchor.x) * cs0 -
          (camera.position.z - monster.anchor.z) * sn0
        this.monsterSide = localCamX < -3 ? -1 : 1
      }

      const pt = monster.phaseTime
      const emergeP = smooth(0.15, 1.35, pt)
      const subP = smooth(2.2, 3.55, pt)

      // Unobstructed front-3/4 broadside vantage (lz < 0, away from the trailing mega-wave at +Z!):
      // Frames the full 32m shark breach, 46m pectoral wings, dorsal fin, 5 gills, pointed snout,
      // glowing predator eye, gleaming teeth, and the ship caught squarely between the jaws!
      const lx = this.monsterSide * (48 + emergeP * 14 + subP * 8)
      const ly = 11.5 + emergeP * 5.0 + subP * 3.5
      const lz = -10 - emergeP * 4 + subP * 4
      const cs = Math.cos(monster.yaw)
      const sn = Math.sin(monster.yaw)
      const desiredX = monster.anchor.x + cs * lx + sn * lz
      const desiredZ = monster.anchor.z - sn * lx + cs * lz
      const desiredY = monster.baseWaterY + ly

      const lookY = monster.baseWaterY + 5.5 + emergeP * 10.5 - subP * 11.0
      const kPos = 1 - Math.exp(-(pt < 0.9 ? 5.6 : 3.4) * dt)
      const kLook = 1 - Math.exp(-5.8 * dt)
      this.monsterCamPos.x += (desiredX - this.monsterCamPos.x) * kPos
      this.monsterCamPos.y += (desiredY - this.monsterCamPos.y) * kPos
      this.monsterCamPos.z += (desiredZ - this.monsterCamPos.z) * kPos
      this.monsterLookPos.x += (monster.anchor.x - this.monsterLookPos.x) * kLook
      this.monsterLookPos.y += (lookY - this.monsterLookPos.y) * kLook
      this.monsterLookPos.z += (monster.anchor.z - this.monsterLookPos.z) * kLook

      const targetFov = clamp(this.baseFov + 6 * emergeP - 3 * subP, 46, 78)
      if (Math.abs(camera.fov - targetFov) > 0.04) {
        camera.fov = damp(camera.fov, targetFov, 3.2, dt)
        camera.updateProjectionMatrix()
      }

      const floor = sea.height(this.monsterCamPos.x, this.monsterCamPos.z) + 1.4
      camera.position.set(
        this.monsterCamPos.x + shakeX,
        Math.max(floor, this.monsterCamPos.y) + shakeY,
        this.monsterCamPos.z,
      )
      target.set(
        this.monsterLookPos.x + shakeX * 0.35,
        this.monsterLookPos.y + shakeY * 0.35,
        this.monsterLookPos.z,
      )
      camera.lookAt(target)
      return
    }

    this.inMonsterShot = false
    const airborne = boat.vortexMode !== 'water'
    const desiredRange = airborne ? Math.max(this.range, 34) : this.range
    this.currentYaw = damp(this.currentYaw, this.yaw, 18, dt)
    this.currentTilt = damp(this.currentTilt, airborne ? Math.max(this.tilt, 0.14) : this.tilt, 14, dt)
    this.currentRange = damp(this.currentRange, desiredRange, airborne ? 4.5 : 10, dt)
    if (!airborne) {
      // Shortest-angle alignment so returning from a waterspout spin gently faces the bow without spinning multiple turns!
      this.track = dampAngle(this.track, boat.heading, 4.2, dt)
    }

    // Dynamic FOV punch at high speed.
    const nextBoostFov = damp(this.boostFov, boat.boostLevel * 7.2, 7.5, dt)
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
    const targetY = carrier + 2.53 + 0.55 * this.height + 0.45 * base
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

    target.set(boat.position.x + shakeX * 0.3, targetY + shakeY * 0.3, boat.position.z)
    camera.position.set(x + shakeX, Math.max(floor, cameraY + this.lift) + shakeY, z)
    camera.lookAt(target)
  }
}
