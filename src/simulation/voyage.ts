import { Vector3 } from 'three'
import { clamp, smooth } from './math.ts'

export const MONSTER_BOIL_END = 0.36
export const MONSTER_EMERGE_PEAK = 1.24
export const MONSTER_CHOMP_START = 1.38
export const MONSTER_CHOMP_IMPACT = 1.66
export const MONSTER_SUBMERGE_START = 2.22
export const MONSTER_SUBMERGE_END = 3.55
export const MONSTER_FADE_START = 3.45
export const MONSTER_FADE_END = 4.30

export const GOAL_RADIUS = 48
export const VOYAGE_DISTANCE = 1200
export const GOAL_CENTER_X = 0
export const GOAL_CENTER_Z = -(VOYAGE_DISTANCE + GOAL_RADIUS)
export const AMBUSH_CLEARANCE = 20

export type VoyagePhase = 'playing' | 'monster' | 'destroyed'

export class VoyageManager {
  readonly start = new Vector3(0, 0, 0)
  readonly goalCenter = new Vector3(GOAL_CENTER_X, 0, GOAL_CENTER_Z)
  readonly goalRadius = GOAL_RADIUS
  readonly totalDistance = VOYAGE_DISTANCE

  phase: VoyagePhase = 'playing'
  elapsed = 0
  phaseTime = 0
  distanceToGoal = VOYAGE_DISTANCE
  progress = 0
  sunny = 0
  fadeToBlack = 0
  inFinalHundred = false
  showEndScreen = false

  reset() {
    this.phase = 'playing'
    this.elapsed = 0
    this.phaseTime = 0
    this.distanceToGoal = this.totalDistance
    this.progress = 0
    this.sunny = 0
    this.fadeToBlack = 0
    this.inFinalHundred = false
    this.showEndScreen = false
  }

  // Signed bearing angle in radians from the boat's current heading toward the destination horizon.
  bearingRelativeTo(boatPos: Vector3, heading: number): number {
    const dx = this.goalCenter.x - boatPos.x
    const dz = this.goalCenter.z - boatPos.z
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
  ): { justTriggeredMonster: boolean; justLost: boolean } {
    let justTriggeredMonster = false
    let justLost = false

    const centerDist = Math.hypot(
      boatPos.x - this.goalCenter.x,
      boatPos.z - this.goalCenter.z,
    )
    this.distanceToGoal = Math.max(0, centerDist - this.goalRadius)
    this.progress = clamp(1 - this.distanceToGoal / this.totalDistance, 0, 1)
    this.inFinalHundred = this.phase === 'playing' && this.distanceToGoal <= 100

    if (this.phase === 'playing') {
      this.elapsed += dt
      if (isTotallyDestroyed) {
        this.phase = 'destroyed'
        this.phaseTime = 0
        justLost = true
      } else if (this.distanceToGoal <= AMBUSH_CLEARANCE || boatPos.z <= -VOYAGE_DISTANCE + AMBUSH_CLEARANCE) {
        this.phase = 'monster'
        this.phaseTime = 0
        justTriggeredMonster = true
      }
    } else {
      this.phaseTime += dt
      if (this.phase === 'monster') {
        // Storm never clears: after the giant Leviathan chomps the ship and drags it under, fade to black ("Hết phim")!
        this.sunny = 0
        this.fadeToBlack = smooth(MONSTER_FADE_START, MONSTER_FADE_END, this.phaseTime)
        if (this.phaseTime >= MONSTER_FADE_END - 0.08) this.showEndScreen = true
      } else if (this.phase === 'destroyed') {
        if (this.phaseTime >= 1.6) this.showEndScreen = true
      }
    }

    return { justTriggeredMonster, justLost }
  }
}
