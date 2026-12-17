import { PerspectiveCamera, Vector3 } from 'three'
import { clamp, damp, smooth, TAU } from './math.ts'
import type { Helm, Vessel } from './vessel.ts'
import type { VoyageManager } from './voyage.ts'
import type { Sea } from '../ocean/spectrum.ts'
import type { WaterspoutInstance, WaterspoutSystem } from '../atmosphere/waterspout.ts'
import type { PartId } from '../boat/damage.ts'
import type { MonsterCameraTarget } from './camera.ts'

export interface ScriptedStrikeRequest {
  partId: PartId
  damage: number
}

export interface CinetourSpoutSpec {
  id: number
  baseX: number
  baseZ: number
  driftAmp: number
  driftSpeed: number
  // -1: sweeps right -> left (vx < 0) as ship passes; +1: sweeps left -> right (vx > 0); 0: scenic flank
  crossDir: -1 | 0 | 1
  // Target world X of the waterspout at the exact beat when the ship reaches baseZ (for crossing spouts)
  crossX: number
  // Initial sinusoidal phase for scenic flank spouts (crossDir === 0)
  scenicPhase: number
  scale: number
  isMidMapCapture?: boolean
}

export interface CinetourSyncState {
  active: boolean
  airborne: boolean
  capturedOnce: boolean
}

export const CINETOUR_MID_CAPTURE_ID = 3
export const CINETOUR_MID_CAPTURE_Z = -595
export const CINETOUR_NOMINAL_SPEED_Z = 46
export const CINETOUR_AIRBORNE_DELAY = 5.6

// Explicit S-curve slalom path [z, x] for the ship in Cinetour:
// - Weaves dramatically left & right, always cutting OPPOSITE each approaching waterspout's travel direction.
// - Converges to center (0, -595) at mid-map to get swept up by Spout #3.
// - After splashing down, resumes weaving OPPOSITE every remaining waterspout all the way to Treasure Island!
export const CINETOUR_SHIP_PATH: readonly [number, number][] = [
  [0, 0],
  [-175, 44],   // Weave RIGHT (+44) behind Spout #0 moving LEFT (vx < 0)
  [-310, -46],  // Weave LEFT (-46) behind Spout #1 moving RIGHT (vx > 0)
  [-445, 46],   // Weave RIGHT (+46) behind Spout #2 moving LEFT (vx < 0)
  [-595, 0],    // Swing back to CENTER -> MID-MAP CAPTURE by Spout #3!
  [-785, 46],   // Post-splashdown: recover on RIGHT (+46) behind Spout #4 moving LEFT (vx < 0)
  [-925, -46],  // Weave LEFT (-46) behind Spout #5 moving RIGHT (vx > 0)
  [-1060, 42],  // Weave RIGHT (+42) behind Spout #6 moving LEFT (vx < 0)
  [-1145, 0],   // Straighten dead center for the colossal 48m Final Mega-Wave!
  [-1200, 0],   // Land squarely at Treasure Island!
]

// Explicit choreographed paths for all 15 waterspouts in Cinetour:
// Slightly brisker lateral glide (~15–18 m/s) so every crossing feels alive, weighty, and intense.
export const CINETOUR_SPOUT_PATHS: readonly CinetourSpoutSpec[] = [
  // First-half slalom gates (ship always weaves OPPOSITE to crossDir!)
  { id: 0, baseX: 0, baseZ: -175, driftAmp: 88, driftSpeed: 0.175, crossDir: -1, crossX: -6, scenicPhase: 0, scale: 0.96 },
  { id: 1, baseX: 0, baseZ: -310, driftAmp: 92, driftSpeed: 0.18, crossDir: 1, crossX: 6, scenicPhase: 0, scale: 1.08 },
  { id: 2, baseX: 0, baseZ: -445, driftAmp: 90, driftSpeed: 0.178, crossDir: -1, crossX: -6, scenicPhase: 0, scale: 1.02 },
  // Spout #3 — THE MID-MAP CAPTURE GIANT: glides smoothly left->right across (0, -595) right into the ship!
  {
    id: 3,
    baseX: 0,
    baseZ: CINETOUR_MID_CAPTURE_Z,
    driftAmp: 96,
    driftSpeed: 0.168,
    crossDir: 1,
    crossX: 0,
    scenicPhase: 0,
    scale: 1.28,
    isMidMapCapture: true,
  },
  // Second-half post-splashdown slalom gates (135–140m rhythm — ship weaves OPPOSITE to every single one!)
  { id: 4, baseX: 0, baseZ: -785, driftAmp: 92, driftSpeed: 0.182, crossDir: -1, crossX: -8, scenicPhase: 0, scale: 1.08 },
  { id: 5, baseX: 0, baseZ: -925, driftAmp: 90, driftSpeed: 0.185, crossDir: 1, crossX: 8, scenicPhase: 0, scale: 1.14 },
  { id: 6, baseX: 0, baseZ: -1060, driftAmp: 90, driftSpeed: 0.18, crossDir: -1, crossX: -10, scenicPhase: 0, scale: 1.04 },
  // 8 towering scenic flank waterspouts framing wide, overhead & fly-by shots safely outside the slalom & ejection zone
  { id: 7, baseX: -195, baseZ: -1005, driftAmp: 46, driftSpeed: 0.17, crossDir: 0, crossX: 0, scenicPhase: 2.9, scale: 1.12 },
  { id: 8, baseX: -215, baseZ: -240, driftAmp: 46, driftSpeed: 0.165, crossDir: 0, crossX: 0, scenicPhase: 1.1, scale: 1.16 },
  { id: 9, baseX: 220, baseZ: -375, driftAmp: 48, driftSpeed: 0.17, crossDir: 0, crossX: 0, scenicPhase: 3.9, scale: 1.12 },
  { id: 10, baseX: -220, baseZ: -525, driftAmp: 46, driftSpeed: 0.16, crossDir: 0, crossX: 0, scenicPhase: 2.2, scale: 1.2 },
  { id: 11, baseX: 235, baseZ: -690, driftAmp: 48, driftSpeed: 0.168, crossDir: 0, crossX: 0, scenicPhase: 0.6, scale: 1.24 },
  { id: 12, baseX: -225, baseZ: -840, driftAmp: 48, driftSpeed: 0.172, crossDir: 0, crossX: 0, scenicPhase: 4.4, scale: 1.18 },
  { id: 13, baseX: 220, baseZ: -960, driftAmp: 46, driftSpeed: 0.162, crossDir: 0, crossX: 0, scenicPhase: 1.8, scale: 1.15 },
  { id: 14, baseX: 200, baseZ: -1070, driftAmp: 44, driftSpeed: 0.165, crossDir: 0, crossX: 0, scenicPhase: 5.0, scale: 1.08 },
]

// Smooth C1 cosine-eased evaluation of the ship's choreographed slalom path X(z).
export function sampleCinetourShipPathX(z: number): number {
  const pts = CINETOUR_SHIP_PATH
  if (z >= pts[0][0]) return pts[0][1]
  const last = pts[pts.length - 1]
  if (z <= last[0]) return last[1]
  for (let i = 0; i < pts.length - 1; i++) {
    const [z0, x0] = pts[i]
    const [z1, x1] = pts[i + 1]
    if (z <= z0 && z >= z1) {
      const u = (z0 - z) / (z0 - z1)
      const s = 0.5 - 0.5 * Math.cos(u * Math.PI)
      return x0 + (x1 - x0) * s
    }
  }
  return 0
}

function targetCrossingPhase(spec: CinetourSpoutSpec): number {
  const ratio = clamp((spec.crossX - spec.baseX) / Math.max(1, spec.driftAmp), -0.92, 0.92)
  // crossDir > 0 => cos(phase) > 0 (moving right); crossDir < 0 => cos(phase) < 0 (moving left)
  return spec.crossDir > 0 ? Math.asin(ratio) : Math.PI - Math.asin(ratio)
}

export function initCinetourSpoutPhase(spec: CinetourSpoutSpec): number {
  if (spec.crossDir === 0) return spec.scenicPhase
  let eta = Math.max(0, -spec.baseZ) / CINETOUR_NOMINAL_SPEED_Z
  if (spec.baseZ < CINETOUR_MID_CAPTURE_Z - 40) eta += CINETOUR_AIRBORNE_DELAY
  return targetCrossingPhase(spec) - spec.driftSpeed * eta
}

// Advances a single Cinetour waterspout along its smooth sinusoidal lateral path,
// gently phase-pacing crossing spouts within natural speed bounds so wave/wind variance
// never desynchronizes the slalom gates or the mid-map capture!
export function stepCinetourSpoutMotion(
  sp: Pick<WaterspoutInstance, 'id' | 'baseX' | 'baseZ' | 'driftAmp' | 'driftSpeed' | 'phase' | 'vx'>,
  spec: CinetourSpoutSpec,
  dt: number,
  boatPos: Vector3,
  boatCourse: Vector3,
  sync: CinetourSyncState,
): { x: number; vx: number } {
  let effSpeed = sp.driftSpeed
  const dz = boatPos.z - sp.baseZ

  if (spec.crossDir !== 0 && !sync.airborne && dz > 10 && dt > 0) {
    const shipVz = -boatCourse.z
    const speedEst = clamp(shipVz > 20 ? shipVz : CINETOUR_NOMINAL_SPEED_Z, 34, 54)
    let eta = dz / speedEst
    if (!sync.capturedOnce && sp.baseZ < CINETOUR_MID_CAPTURE_Z - 40) {
      eta += CINETOUR_AIRBORNE_DELAY
    }
    // For the mid-map capture giant, converge onto the ship's exact X if within final approach
    let desiredCrossX = spec.crossX
    if (spec.isMidMapCapture && !sync.capturedOnce && dz < 160) {
      desiredCrossX = clamp(boatPos.x * 0.45, -24, 24)
    }
    const ratio = clamp((desiredCrossX - spec.baseX) / Math.max(1, spec.driftAmp), -0.92, 0.92)
    const targetPhase = spec.crossDir > 0 ? Math.asin(ratio) : Math.PI - Math.asin(ratio)
    const desiredPhaseNow = targetPhase - sp.driftSpeed * eta
    let phaseErr = (desiredPhaseNow - sp.phase) % TAU
    if (phaseErr > Math.PI) phaseErr -= TAU
    if (phaseErr < -Math.PI) phaseErr += TAU

    // Keep speed strictly positive and smooth (never reverses or snaps!)
    const maxAdj = spec.isMidMapCapture && dz < 220 ? sp.driftSpeed * 0.32 : sp.driftSpeed * 0.28
    effSpeed = sp.driftSpeed + clamp(phaseErr * 0.85, -maxAdj, maxAdj)
  }

  sp.phase += effSpeed * dt
  const x = sp.baseX + Math.sin(sp.phase) * sp.driftAmp
  const vx = Math.cos(sp.phase) * sp.driftAmp * effSpeed
  sp.vx = vx
  return { x, vx }
}

// Cinematic Film Director ("Cinetour"):
// - Ship weaves along CINETOUR_SHIP_PATH at max speed, always dodging OPPOSITE each waterspout's travel direction.
// - At mid-map (z = -595), Giant Spout #3 glides smoothly across the bow and sweeps the ship 45m into the air!
// - After splashing down, the ship resumes opposite-direction slalom dodging through all remaining waterspouts,
//   climbs the colossal 48m Final Mega-Wave, and lands on sunlit Treasure Island!
export class CinetourDirector {
  active = false
  elapsed = 0
  private strike1Done = false
  private strike2Done = false
  private vortexCaptures = 0
  private wasAirborne = false
  private postSplashTime = -1
  private vortexOrbitAngle = 0.65
  private waveCrestPassed = false
  private waveSlideBlend = 0
  private wavePeakY = -Infinity

  private activeShot = -1
  private shotTime = 0
  private readonly camPos = new Vector3()
  private readonly lookPos = new Vector3()
  private readonly desiredPos = new Vector3()
  private readonly desiredLook = new Vector3()
  private readonly worldAnchor = new Vector3()
  private readonly tmpVec = new Vector3()
  private readonly tmpUp = new Vector3()
  private currentFov = 46
  private currentRoll = 0
  private shake = 0
  private shakeTime = 0

  get stats() {
    return {
      active: this.active,
      elapsed: this.elapsed,
      strikesFired: Number(this.strike1Done) + Number(this.strike2Done),
      vortexCaptures: this.vortexCaptures,
      postSplashTime: this.postSplashTime,
    }
  }

  getSyncState(vessel: Vessel): CinetourSyncState {
    return {
      active: this.active,
      airborne: vessel.vortexMode !== 'water',
      capturedOnce: this.vortexCaptures > 0,
    }
  }

  start(initialCameraPos?: Vector3) {
    this.active = true
    this.elapsed = 0
    this.strike1Done = false
    this.strike2Done = false
    this.vortexCaptures = 0
    this.wasAirborne = false
    this.postSplashTime = -1
    this.vortexOrbitAngle = 0.65
    this.waveCrestPassed = false
    this.waveSlideBlend = 0
    this.wavePeakY = -Infinity
    this.activeShot = -1
    this.shotTime = 0
    this.currentFov = 46
    this.currentRoll = 0
    this.shake = 0
    if (initialCameraPos) this.camPos.copy(initialCameraPos)
  }

  stop(waterspouts?: WaterspoutSystem) {
    this.active = false
    waterspouts?.clearCinetourLayout()
  }

  addShake(amount: number) {
    this.shake = Math.min(2.6, Math.max(this.shake, amount))
  }

  sampleHelm(
    dt: number,
    vessel: Vessel,
    waterspouts: Pick<WaterspoutSystem, 'spouts'>,
    voyage: VoyageManager,
  ): Helm {
    if (!this.active) return { thrust: 0, turn: 0 }
    this.elapsed += dt

    if (voyage.phase !== 'playing') {
      return { thrust: 0, turn: 0 }
    }

    if (vessel.vortexMode !== 'water') {
      if (!this.wasAirborne) {
        this.wasAirborne = true
        this.vortexCaptures++
      }
      return { thrust: 1, turn: 0 }
    } else {
      if (this.wasAirborne) {
        this.wasAirborne = false
        this.postSplashTime = 0
      } else if (this.postSplashTime >= 0) {
        this.postSplashTime += dt
      }
    }

    const z = vessel.position.z
    const x = vessel.position.x
    const shipSpeed = Math.max(28, Math.abs(vessel.speed))

    // 1. Mid-map intercept homing: once past Gate 2 (z <= -485) and not yet captured,
    //    steer smoothly onto Giant Spout #3 at mid-map so it reliably lifts the ship!
    const midSpout = waterspouts.spouts.find((sp) => sp.id === CINETOUR_MID_CAPTURE_ID)
    if (this.vortexCaptures === 0 && midSpout && z <= -485 && z >= CINETOUR_MID_CAPTURE_Z - 35) {
      const dz = Math.max(8, z - midSpout.position.z)
      const tHit = clamp(dz / shipSpeed, 0, 2.2)
      const interceptX = midSpout.position.x + midSpout.vx * tHit * 0.65
      const interceptHeading = clamp(Math.atan2(interceptX - x, dz), -0.82, 0.82)
      let err = interceptHeading - vessel.heading
      while (err > Math.PI) err -= Math.PI * 2
      while (err < -Math.PI) err += Math.PI * 2
      return { thrust: 1, turn: clamp(err * 2.35, -1, 1) }
    }

    // 2. Stanley path follower on the choreographed S-curve slalom path CINETOUR_SHIP_PATH:
    //    Tracks both path position AND path slope cleanly without cutting corners!
    const pathX = sampleCinetourShipPathX(z)
    const pathAheadX = sampleCinetourShipPathX(z - 28)
    const pathBehindX = sampleCinetourShipPathX(z + 12)
    const slope = (pathAheadX - pathBehindX) / 40
    const tangentHeading = Math.atan(slope)
    const cte = pathX - x
    let desiredHeading = clamp(tangentHeading + Math.atan(cte * 0.048), -0.86, 0.86)

    // 3. Opposite-Direction Waterspout Dodge Guard:
    //    For every non-capture waterspout ahead, ensure the ship passes on the side OPPOSITE
    //    to the waterspout's lateral velocity (sp.vx) with safe clearance outside coreRadius!
    let urgentDodge: { heading: number; weight: number } | null = null
    for (const sp of waterspouts.spouts) {
      if (sp.id === CINETOUR_MID_CAPTURE_ID && this.vortexCaptures === 0) continue
      const dz = z - sp.position.z
      if (dz < -8 || dz > 145) continue

      const tMeet = clamp(Math.max(0, dz) / shipSpeed, 0, 3.0)
      const predSpoutX = sp.position.x + sp.vx * tMeet
      const safeClearance = sp.coreRadius + 25

      // Predict where our nominal path heading would cross sp.baseZ
      const predShipX = x + Math.sin(desiredHeading) * shipSpeed * tMeet
      const sep = predShipX - predSpoutX

      if (Math.abs(sep) < safeClearance) {
        // Golden rule: dodge OPPOSITE to the waterspout's travel direction (vx > 0 -> go LEFT -1; vx < 0 -> go RIGHT +1)!
        let dodgeDir = sp.vx >= 0 ? -1 : 1
        // Exception only if ship is already far on the spout's travel side with <1.3s to pass (don't cut across its face)
        if (tMeet < 1.3 && (x - predSpoutX) * Math.sign(sp.vx || 1) > sp.coreRadius + 12) {
          dodgeDir = sp.vx >= 0 ? 1 : -1
        }
        const safeTargetX = clamp(predSpoutX + dodgeDir * (safeClearance + 9), -78, 78)
        const dodgeHeading = clamp(Math.atan2(safeTargetX - x, Math.max(18, dz)), -0.92, 0.92)
        const weight = clamp(1 - dz / 145, 0.35, 1)
        if (!urgentDodge || weight > urgentDodge.weight) {
          urgentDodge = { heading: dodgeHeading, weight }
        }
      }
    }

    if (urgentDodge) {
      desiredHeading = desiredHeading + (urgentDodge.heading - desiredHeading) * urgentDodge.weight
    }

    let err = desiredHeading - vessel.heading
    while (err > Math.PI) err -= Math.PI * 2
    while (err < -Math.PI) err += Math.PI * 2
    // Right after tornado splashdown, ease throttle slightly during sharp recovery turns so the bow pivots tightly back onto course.
    const thrust = Math.abs(err) > 1.25 ? 0.55 : 1
    return { thrust, turn: clamp(err * 2.4, -1, 1) }
  }

  pollScriptedStrike(vessel: Vessel, voyage: VoyageManager): ScriptedStrikeRequest | null {
    if (!this.active || voyage.phase !== 'playing' || vessel.vortexMode !== 'water') return null

    // Strike #1: Hits radar mast during Shot 3's epic static wide zoom-out (~z <= -300)!
    if (!this.strike1Done && (this.elapsed >= 7.2 || vessel.position.z <= -300)) {
      this.strike1Done = true
      return { partId: 'mast', damage: 64 }
    }

    // Strike #2: Hits port hull in the second half after splashdown (z <= -840 or distance <= 360)!
    if (!this.strike2Done && this.vortexCaptures > 0 && (vessel.position.z <= -840 || voyage.distanceToGoal <= 360)) {
      this.strike2Done = true
      return { partId: 'portHull', damage: 76 }
    }

    return null
  }

  private hullToWorld(
    out: Vector3,
    vessel: Vessel,
    lx: number,
    ly: number,
    lz: number,
    useFullAttitude: boolean,
  ) {
    if (useFullAttitude) {
      return vessel.local(out, lx, ly, lz)
    }
    const cs = Math.cos(vessel.heading),
      sn = Math.sin(vessel.heading)
    return out.set(
      vessel.position.x + cs * lx - sn * lz,
      vessel.position.y + ly,
      vessel.position.z + sn * lx + cs * lz,
    )
  }

  updateCamera(
    camera: PerspectiveCamera,
    vessel: Vessel,
    sea: Sea,
    voyage: VoyageManager,
    dt: number,
    monster?: MonsterCameraTarget | null,
  ) {
    const t = this.elapsed
    const airborne = vessel.vortexMode !== 'water'
    const isMonster = voyage.phase === 'monster'
    const nearFinalWave = !isMonster && !airborne && voyage.distanceToGoal <= 185

    // Dynamic multi-cut shot selector framing every slalom weave, mid-map vortex lift, final mega-wave,
    // and the colossal Sea Monster ambush & chomp finale!
    let shotId = 0
    if (isMonster) shotId = voyage.phaseTime >= 2.22 ? 10 : 9
    else if (airborne) shotId = 6
    else if (nearFinalWave) shotId = 8
    else if (this.postSplashTime >= 0) {
      // Hold each post-splashdown shot longer (~4.5s) so every slalom dodge breathes cinematically before cutting!
      const cycle = Math.floor(this.postSplashTime / 4.5) % 4
      shotId = cycle === 0 ? 71 : cycle === 1 ? 72 : cycle === 2 ? 73 : 74
    } else if (t < 3.1) shotId = 1
    else if (t < 6.1) shotId = 2
    else if (t < 9.5) shotId = 3
    else if (t < 12.3) shotId = 4
    else shotId = 5

    const isHardCut =
      this.activeShot === -1 ||
      (shotId !== this.activeShot &&
        !(this.activeShot === 9 && shotId === 10) &&
        !(this.activeShot === 8 && shotId === 9))

    if (shotId !== this.activeShot) {
      this.activeShot = shotId
      this.shotTime = 0
      if (shotId === 3) {
        this.hullToWorld(this.worldAnchor, vessel, 15, 7.5, -24, false)
      } else if (shotId === 74) {
        this.hullToWorld(this.worldAnchor, vessel, -26, 24, -95, false)
      } else if (shotId === 8) {
        this.waveCrestPassed = false
        this.waveSlideBlend = 0
        this.wavePeakY = vessel.position.y
      }
    } else {
      this.shotTime += dt
    }

    const st = this.shotTime
    let targetFov = 48
    let targetRoll = 0
    let posRate = 5.0
    let lookRate = 7.0
    let deckCloseMode = false

    switch (shotId) {
      case 1: {
        // SHOT 1: Epic Wide Scale Pull-In -> Low Front-Bow Close-Up entering Gate 0!
        const p = smooth(0, 3.1, st)
        const dist = 52 - 37 * p
        const angle = -0.58 + p * 0.42
        const h = 19 - 16.2 * p
        this.hullToWorld(this.desiredPos, vessel, Math.sin(angle) * dist, h, -Math.cos(angle) * dist, false)
        this.hullToWorld(this.desiredLook, vessel, 0, 2.4, -1.5, false)
        targetFov = 54 - 12 * p
        targetRoll = -0.05 * (1 - p)
        posRate = 6.0
        lookRate = 8.0
        break
      }
      case 2: {
        // SHOT 2: Low Deck-to-Bow POV watching waterspouts whip past opposite the bow!
        deckCloseMode = true
        const p = smooth(0, 3.0, st)
        this.hullToWorld(this.desiredPos, vessel, 1.52 - 0.16 * p, 2.28 - 0.12 * p, 2.3 - 2.6 * p, true)
        this.hullToWorld(this.desiredLook, vessel, -0.15, 1.9, -48, true)
        targetFov = 58
        targetRoll = 0.03
        posRate = 8.5
        lookRate = 9.0
        break
      }
      case 3: {
        // SHOT 3: Static World-Anchored Epic Zoom-Out as ship roars past into Gate 1/2 + Strike #1!
        const p = smooth(0, 3.4, st)
        this.desiredPos.set(
          this.worldAnchor.x + p * 6,
          this.worldAnchor.y + p * 12,
          this.worldAnchor.z + p * 10,
        )
        this.hullToWorld(this.desiredLook, vessel, 0, 4.5, -18 * p, false)
        targetFov = 42 + 22 * p
        targetRoll = -0.03 * p
        posRate = 3.2
        lookRate = 7.5
        break
      }
      case 4: {
        // SHOT 4: High God's-Eye Top-Down Overhead showcasing the S-curve wake weaving opposite waterspouts!
        const p = smooth(0, 2.8, st)
        const alt = 48 + 20 * p
        const horiz = 10 + 10 * p
        const ang = -0.35 + p * 0.9
        this.hullToWorld(this.desiredPos, vessel, Math.sin(ang) * horiz, alt, Math.cos(ang) * horiz, false)
        this.hullToWorld(this.desiredLook, vessel, 0, 1.0, -20, false)
        targetFov = 52 + 8 * p
        targetRoll = 0
        posRate = 5.0
        lookRate = 7.0
        break
      }
      case 5: {
        // SHOT 5: Low Rear-Quarter Rush framing Mid-Map Giant Spout #3 sweeping across the bow!
        const p = smooth(0, 2.8, st)
        this.hullToWorld(this.desiredPos, vessel, 9.5 - 3.5 * p, 4.4 - 1.0 * p, 22 - 5.5 * p, false)
        this.hullToWorld(this.desiredLook, vessel, 0, 5.5, -42, false)
        targetFov = 52 + 6 * p
        targetRoll = -0.04
        posRate = 4.5
        lookRate = 6.5
        break
      }
      case 6: {
        // SHOT 6: Dynamic 360° Wide-to-Tight Spiral Tracking Tornado Lift & Free-Fall Splashdown!
        this.vortexOrbitAngle += dt * (vessel.vortexMode === 'captured' ? 1.1 : 0.7)
        const zoomWave = Math.sin(st * 1.15)
        const orbitR = (vessel.vortexMode === 'captured' ? 44 : 34) + zoomWave * 11
        const camY = Math.max(
          sea.height(vessel.position.x, vessel.position.z) + 5.5,
          vessel.position.y + (vessel.vortexMode === 'captured' ? 7 + zoomWave * 5 : 10),
        )
        this.desiredPos.set(
          vessel.position.x + Math.sin(this.vortexOrbitAngle) * orbitR,
          camY,
          vessel.position.z + Math.cos(this.vortexOrbitAngle) * orbitR,
        )
        this.desiredLook.copy(vessel.position)
        targetFov = 58 + zoomWave * 5
        targetRoll = Math.sin(this.vortexOrbitAngle * 1.3) * 0.11
        posRate = 5.5
        lookRate = 9.0
        break
      }
      case 71: {
        // SHOT 7A: Extended Low Aft Working-Deck Looking FORWARD Past Burning Cabin Into Slalom Waterspouts!
        deckCloseMode = true
        const p = smooth(0, 4.5, st)
        this.hullToWorld(this.desiredPos, vessel, -1.35 + 0.42 * p, 2.55, 5.4 - 1.3 * p, true)
        this.hullToWorld(this.desiredLook, vessel, 0.2, 3.8, -55, true)
        targetFov = 58
        targetRoll = -0.03
        posRate = 8.0
        lookRate = 8.5
        break
      }
      case 72: {
        // SHOT 7B: Extended Wide Rear-Starboard Pull-Out Looking FORWARD Across Ship & Slalom Waterspouts!
        const p = smooth(0, 4.5, st)
        const lx = 17 + 26 * p
        const ly = 8.5 + 15.5 * p
        const lz = 18 + 18 * p
        this.hullToWorld(this.desiredPos, vessel, lx, ly, lz, false)
        this.hullToWorld(this.desiredLook, vessel, -6, 6.5, -52, false)
        targetFov = 52 + 10 * p
        targetRoll = -0.045
        posRate = 4.2
        lookRate = 6.5
        break
      }
      case 73: {
        // SHOT 7C: Extended Low Port-Flank Sweeping Forward (+ Strike #2!) with Waterspouts Ahead!
        const p = smooth(0, 4.5, st)
        this.hullToWorld(this.desiredPos, vessel, -12 - 7 * p, 3.2 + 3.0 * p, 16 - 20 * p, false)
        this.hullToWorld(this.desiredLook, vessel, 2.5, 4.2, -38, false)
        targetFov = 54 - 6 * p
        targetRoll = 0.055
        posRate = 5.0
        lookRate = 7.5
        break
      }
      case 74: {
        // SHOT 7D: Extended High World-Anchored Fly-By Watching the Flaming Ship Weave Opposite Waterspouts!
        const p = smooth(0, 4.5, st)
        this.desiredPos.set(
          this.worldAnchor.x + p * 12,
          this.worldAnchor.y - p * 9,
          this.worldAnchor.z + p * 12,
        )
        this.hullToWorld(this.desiredLook, vessel, 0, 3.5, -16, false)
        targetFov = 48 + 12 * p
        targetRoll = 0.03
        posRate = 3.2
        lookRate = 7.0
        break
      }
      case 8: {
        // SHOT 8: HERO MEGA-WAVE SHOT —
        // 1) Climbing UP the colossal water wall: low below/behind the stern staring steeply UP!
        // 2) Once cresting the peak & plunging DOWN: smoothly swings 90° SIDEWAYS (broadside) to frame
        //    the entire ship surfing/diving nose-down the giant wave face toward Treasure Island!
        const climbing = smooth(-0.12, 0.25, vessel.pitch)
        if (vessel.position.y > this.wavePeakY) this.wavePeakY = vessel.position.y

        const rogue = sea.rogue
        let rogueDistPastCrest = -999
        if (rogue && rogue.active && rogue.amplitude > 5) {
          const along = (vessel.position.x - rogue.x) * rogue.nx + (vessel.position.z - rogue.z) * rogue.nz
          rogueDistPastCrest = along - rogue.distance
        }
        const crossedByRogue = rogueDistPastCrest >= -2
        const crossedByPeak =
          this.wavePeakY > 14 && vessel.position.y < this.wavePeakY - 1.5 && vessel.pitch < 0.04
        const crossedByDistance = voyage.distanceToGoal <= 78
        if (crossedByRogue || crossedByPeak || crossedByDistance) {
          this.waveCrestPassed = true
        }

        const targetSlide = this.waveCrestPassed ? 1 : 0
        this.waveSlideBlend = damp(this.waveSlideBlend, targetSlide, 2.2, dt)
        const sb = this.waveSlideBlend

        // Orbit angle smoothly rotates from behind-stern (~0.18 rad) -> full broadside horizontal (~1.52 rad ≈ 87°)!
        const crestProgress = smooth(185, 62, voyage.distanceToGoal)
        const climbAngle = 0.16 + Math.sin(st * 0.85) * 0.14
        const sideAngle = 1.52
        const orbitAngle = climbAngle + (sideAngle - climbAngle) * sb

        const climbDist = 18.5 + 7.5 * Math.sin(crestProgress * Math.PI)
        const sideDist = 36.5
        const orbitDist = climbDist + (sideDist - climbDist) * sb

        const climbY = 1.6 - 2.6 * climbing + (1 - climbing) * 5.8
        const sideY = 4.5 + Math.max(0, -vessel.pitch) * 6.0
        const camY = climbY + (sideY - climbY) * sb

        this.hullToWorld(
          this.desiredPos,
          vessel,
          Math.sin(orbitAngle) * orbitDist,
          camY,
          Math.cos(orbitAngle) * orbitDist,
          false,
        )
        const climbLookY = 6.5 + climbing * 14.5
        const sideLookY = 1.8 - Math.max(0, -vessel.pitch) * 4.5
        const lookY = climbLookY + (sideLookY - climbLookY) * sb
        const lookZ = -34 * (1 - sb) + -12 * sb
        this.hullToWorld(this.desiredLook, vessel, 0, lookY, lookZ, false)

        targetFov = 64 + climbing * 6 - sb * 10
        targetRoll = (-0.06 * Math.sin(st * 0.9)) * (1 - sb) + clamp(-vessel.pitch * 0.18, -0.09, 0.09) * sb
        posRate = 4.2 - sb * 0.6
        lookRate = 6.2
        break
      }
      case 9: {
        // SHOT 9: COLOSSAL SHARK-MONSTER BREACH & CHOMP!
        // Sweeps slightly forward (lz < 0, completely clear of the trailing mega-wave!) into a low 3/4 hero angle
        // framing the full pointed snout, towering dorsal fin, 46m pectoral wings, glowing gills & ship in the jaws!
        const anchor = monster?.anchor ?? vessel.position
        const yaw = monster?.yaw ?? -vessel.heading
        const baseY = monster?.baseWaterY ?? sea.height(anchor.x, anchor.z)
        const pt = monster?.phaseTime ?? st
        const p = smooth(0.15, 1.35, pt)
        const cs = Math.cos(yaw)
        const sn = Math.sin(yaw)
        const lx = 46 + 15 * p
        const ly = 11.5 + 5.0 * p
        const lz = -8 - 6 * p
        this.desiredPos.set(
          anchor.x + cs * lx + sn * lz,
          baseY + ly,
          anchor.z - sn * lx + cs * lz,
        )
        this.desiredLook.set(anchor.x, baseY + 5.5 + 10.5 * p, anchor.z)
        targetFov = 58 - 6 * p
        targetRoll = -0.04 * Math.sin(pt * 2.1)
        posRate = pt < 0.8 ? 5.2 : 3.6
        lookRate = 6.2
        break
      }
      case 10:
      default: {
        // SHOT 10: BREACH CRASH & PLUNGE — Wide unobstructed shot watching the giant shark dive back
        // underwater with the crushed ship in its jaws before fading smoothly to black!
        const anchor = monster?.anchor ?? vessel.position
        const yaw = monster?.yaw ?? -vessel.heading
        const baseY = monster?.baseWaterY ?? sea.height(anchor.x, anchor.z)
        const p = smooth(0, 1.4, st)
        const cs = Math.cos(yaw)
        const sn = Math.sin(yaw)
        const lx = 61 + 9 * p
        const ly = 16.5 + 4.5 * p
        const lz = -14 + 4 * p
        this.desiredPos.set(
          anchor.x + cs * lx + sn * lz,
          baseY + ly,
          anchor.z - sn * lx + cs * lz,
        )
        this.desiredLook.set(anchor.x, baseY + 14.5 - 12.5 * p, anchor.z)
        targetFov = 52 - 4 * p
        targetRoll = 0
        posRate = 2.4
        lookRate = 3.6
        break
      }
    }

    if (isHardCut) {
      this.camPos.copy(this.desiredPos)
      this.lookPos.copy(this.desiredLook)
      this.currentFov = targetFov
      this.currentRoll = targetRoll
    } else {
      const kPos = 1 - Math.exp(-posRate * dt)
      const kLook = 1 - Math.exp(-lookRate * dt)
      this.camPos.lerp(this.desiredPos, kPos)
      this.lookPos.lerp(this.desiredLook, kLook)
      this.currentFov = damp(this.currentFov, targetFov, 3.5, dt)
      this.currentRoll = damp(this.currentRoll, targetRoll, 3.5, dt)
    }

    this.shakeTime += dt * 42
    this.shake *= Math.exp(-dt * 4.6)
    const activeShake = this.shake
    const driftAmp = deckCloseMode ? 0.04 : 0.2
    const gx = Math.sin(t * 1.7) * driftAmp + Math.sin(this.shakeTime * 1.13) * activeShake * 0.45
    const gy = Math.cos(t * 1.3) * driftAmp * 0.7 + Math.cos(this.shakeTime * 1.47) * activeShake * 0.36

    this.tmpVec.set(this.camPos.x + gx, this.camPos.y + gy, this.camPos.z)

    if (!deckCloseMode) {
      const clearance = shotId === 8 ? 1.15 : 1.45
      const floor = sea.height(this.tmpVec.x, this.tmpVec.z) + clearance
      if (this.tmpVec.y < floor) this.tmpVec.y = floor
    }

    if (Math.abs(camera.fov - this.currentFov) > 0.04) {
      camera.fov = this.currentFov
      camera.updateProjectionMatrix()
    }

    camera.position.copy(this.tmpVec)
    if (deckCloseMode) {
      this.tmpUp.set(0, 1, 0).applyQuaternion(vessel.attitude)
      if (isHardCut) camera.up.copy(this.tmpUp).normalize()
      else camera.up.lerp(this.tmpUp, 1 - Math.exp(-7 * dt)).normalize()
    } else {
      this.tmpUp.set(Math.sin(this.currentRoll), Math.cos(this.currentRoll), 0)
      if (isHardCut) camera.up.copy(this.tmpUp).normalize()
      else camera.up.lerp(this.tmpUp, 1 - Math.exp(-5 * dt)).normalize()
    }
    camera.lookAt(this.lookPos)
  }
}
