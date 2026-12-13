import { Vector3 } from 'three'
import { clamp, damp } from './math.ts'

export const ISLAND_RADIUS = 48
export const VOYAGE_DISTANCE = 1200
export const ISLAND_CENTER_X = 0
export const ISLAND_CENTER_Z = -(VOYAGE_DISTANCE + ISLAND_RADIUS)
export const LANDING_CLEARANCE = 16

export type VoyagePhase = 'playing' | 'victory' | 'destroyed'

export class VoyageManager {
  readonly start = new Vector3(0, 0, 0)
  readonly islandCenter = new Vector3(ISLAND_CENTER_X, 0, ISLAND_CENTER_Z)
  readonly islandRadius = ISLAND_RADIUS
  readonly totalDistance = VOYAGE_DISTANCE

  phase: VoyagePhase = 'playing'
  elapsed = 0
  phaseTime = 0
  distanceToGoal = VOYAGE_DISTANCE
  progress = 0
  sunny = 0
  inFinalHundred = false
  showEndScreen = false

  reset() {
    this.phase = 'playing'
    this.elapsed = 0
    this.phaseTime = 0
    this.distanceToGoal = this.totalDistance
    this.progress = 0
    this.sunny = 0
    this.inFinalHundred = false
    this.showEndScreen = false
  }

  // Signed bearing angle in radians from the boat's current heading toward Treasure Island.
  bearingRelativeTo(boatPos: Vector3, heading: number): number {
    const dx = this.islandCenter.x - boatPos.x
    const dz = this.islandCenter.z - boatPos.z
    // Boat heading 0 points along -Z; +heading turns clockwise toward +X.
    const targetAngle = Math.atan2(dx, -dz)
    let diff = targetAngle - heading
    while (diff > Math.PI) diff -= Math.PI * 2
    while (diff < -Math.PI) diff += Math.PI * 2
    return diff
  }

  update(
    dt: number,
    boatPos: Vector3,
    isTotallyDestroyed: boolean,
  ): { justWon: boolean; justLost: boolean } {
    let justWon = false
    let justLost = false

    const centerDist = Math.hypot(
      boatPos.x - this.islandCenter.x,
      boatPos.z - this.islandCenter.z,
    )
    this.distanceToGoal = Math.max(0, centerDist - this.islandRadius)
    this.progress = clamp(1 - this.distanceToGoal / this.totalDistance, 0, 1)
    this.inFinalHundred = this.phase === 'playing' && this.distanceToGoal <= 100

    if (this.phase === 'playing') {
      this.elapsed += dt
      if (isTotallyDestroyed) {
        this.phase = 'destroyed'
        this.phaseTime = 0
        justLost = true
      } else if (this.distanceToGoal <= LANDING_CLEARANCE) {
        this.phase = 'victory'
        this.phaseTime = 0
        justWon = true
      }
    } else {
      this.phaseTime += dt
      if (this.phase === 'victory') {
        // Calm wind, tranquil sea, and radiant golden sunshine upon reaching Treasure Island!
        this.sunny = damp(this.sunny, 1, 1.35, dt)
        if (this.phaseTime >= 1.55) this.showEndScreen = true
      } else if (this.phase === 'destroyed') {
        if (this.phaseTime >= 1.6) this.showEndScreen = true
      }
    }

    return { justWon, justLost }
  }
}
