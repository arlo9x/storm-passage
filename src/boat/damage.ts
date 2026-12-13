import { Vector3 } from 'three'
import { clamp } from '../simulation/math.ts'

export const PART_IDS = ['mast', 'cabin', 'bow', 'portHull', 'stbdHull', 'stern'] as const
export type PartId = (typeof PART_IDS)[number]

export interface PartState {
  id: PartId
  label: string
  localCenter: Vector3
  lightningWeight: number
  maxHp: number
  hp: number
  damage: number
  onFire: boolean
  fireIntensity: number
  detached: boolean
  hitLocal: Vector3
}

export interface HitReport {
  partId: PartId
  actualDamage: number
  newlyDetached: boolean
  totalDestroyed: boolean
}

export interface HandlingModifiers {
  propulsion: number
  steering: number
  rollBias: number
  pitchBias: number
  bowDragScale: number
  integrity: number
  intactCount: number
  searchlight: number
  cabinLight: number
  deckPortLight: number
  deckStbdLight: number
}

const PART_SPECS: Record<
  PartId,
  { label: string; center: [number, number, number]; maxHp: number; weight: number }
> = {
  mast: { label: 'Cột radar', center: [0, 5.8, 1.05], maxHp: 75, weight: 2.3 },
  cabin: { label: 'Buồng lái', center: [0, 3.05, -0.7], maxHp: 115, weight: 1.45 },
  bow: { label: 'Mũi tàu', center: [0, 1.9, -5.1], maxHp: 105, weight: 1.0 },
  portHull: { label: 'Mạn trái', center: [-1.85, 1.5, 0.7], maxHp: 100, weight: 0.95 },
  stbdHull: { label: 'Mạn phải', center: [1.85, 1.5, 0.7], maxHp: 100, weight: 0.95 },
  stern: { label: 'Động cơ & Đuôi', center: [0, 1.55, 4.7], maxHp: 110, weight: 1.1 },
}

export class ShipDamageSystem {
  readonly parts: Record<PartId, PartState>
  // In Cinetour mode, outer parts can still detach & burn dramatically, while core parts
  // stay operational so the vessel never gets totally destroyed mid-film.
  cinetourSafeMode = false

  constructor() {
    this.parts = {} as Record<PartId, PartState>
    for (const id of PART_IDS) {
      const spec = PART_SPECS[id]
      this.parts[id] = {
        id,
        label: spec.label,
        localCenter: new Vector3(...spec.center),
        lightningWeight: spec.weight,
        maxHp: spec.maxHp,
        hp: spec.maxHp,
        damage: 0,
        onFire: false,
        fireIntensity: 0,
        detached: false,
        hitLocal: new Vector3(...spec.center),
      }
    }
  }

  reset() {
    for (const id of PART_IDS) {
      const spec = PART_SPECS[id]
      const p = this.parts[id]
      p.hp = spec.maxHp
      p.damage = 0
      p.onFire = false
      p.fireIntensity = 0
      p.detached = false
      p.hitLocal.set(...spec.center)
    }
  }

  get intactParts(): PartState[] {
    return PART_IDS.map((id) => this.parts[id]).filter((p) => !p.detached)
  }

  get isTotallyDestroyed(): boolean {
    return PART_IDS.every((id) => this.parts[id].detached)
  }

  get integrity(): number {
    let sum = 0
    let max = 0
    for (const id of PART_IDS) {
      sum += this.parts[id].hp
      max += this.parts[id].maxHp
    }
    return max > 0 ? clamp(sum / max, 0, 1) : 0
  }

  applyHit(partId: PartId, amount: number, hitLocal?: Vector3, ignite = true): HitReport {
    let part = this.parts[partId]
    // If targeted part is already detached, splash damage spills onto a remaining intact part.
    if (part.detached) {
      const remaining = this.intactParts
      if (remaining.length === 0) {
        return { partId, actualDamage: 0, newlyDetached: false, totalDestroyed: true }
      }
      part = remaining[0]
    }
    const prevHp = part.hp
    const floorHp =
      this.cinetourSafeMode && (part.id === 'cabin' || part.id === 'stern')
        ? part.maxHp * 0.25
        : 0
    part.hp = Math.max(floorHp, part.hp - Math.max(0, amount))
    part.damage = clamp(1 - part.hp / part.maxHp, 0, 1)
    if (hitLocal) part.hitLocal.copy(hitLocal)
    else part.hitLocal.copy(part.localCenter)

    let newlyDetached = false
    if (part.hp <= 0 && !part.detached) {
      part.detached = true
      part.onFire = false
      part.fireIntensity = 0
      newlyDetached = true
    } else if (ignite && amount >= 18) {
      part.onFire = true
      part.fireIntensity = clamp(part.fireIntensity + 0.55 + (amount / part.maxHp) * 0.7, 0.45, 1)
    }

    return {
      partId: part.id,
      actualDamage: prevHp - part.hp,
      newlyDetached,
      totalDestroyed: this.isTotallyDestroyed,
    }
  }

  // Apply realistic physical impact damage when falling from a waterspout into the sea.
  applySplashdownImpact(impactSpeed: number, pitch: number, roll: number): HitReport[] {
    const reports: HitReport[] = []
    if (impactSpeed < 10) return reports
    const severity = clamp((impactSpeed - 10) / 22, 0.25, 1.45)

    // Determine primary contact zones based on hull orientation on water entry.
    const candidates: { id: PartId; share: number }[] = []
    if (pitch < -0.15) candidates.push({ id: 'bow', share: 1.0 })
    else if (pitch > 0.15) candidates.push({ id: 'stern', share: 1.0 })
    else candidates.push({ id: 'cabin', share: 0.9 })

    if (roll < -0.18) candidates.push({ id: 'portHull', share: 0.9 })
    else if (roll > 0.18) candidates.push({ id: 'stbdHull', share: 0.9 })
    else candidates.push({ id: 'mast', share: 0.85 })

    // Extreme drops also shock the superstructure.
    if (severity > 0.75) candidates.push({ id: 'cabin', share: 0.65 })

    const seen = new Set<PartId>()
    for (const c of candidates) {
      if (seen.has(c.id)) continue
      seen.add(c.id)
      const dmg = (42 + 48 * severity) * c.share
      const rep = this.applyHit(c.id, dmg, undefined, severity > 0.55)
      if (rep.actualDamage > 0) reports.push(rep)
    }
    return reports
  }

  // Advance ongoing fire damage and gradual suppression from heavy storm rain / sunny calm.
  update(dt: number, rainDensity: number, waveImpact: number, sunny: number): PartId[] {
    const detachedNow: PartId[] = []
    for (const id of PART_IDS) {
      const p = this.parts[id]
      if (p.detached || !p.onFire) continue
      if (sunny > 0.25) {
        p.fireIntensity = Math.max(0, p.fireIntensity - dt * 0.85)
      } else {
        // Ongoing fire burns the damaged part down unless extinguished by storm spray/rain.
        const floorHp =
          this.cinetourSafeMode && (p.id === 'cabin' || p.id === 'stern') ? p.maxHp * 0.25 : 0
        const burnDamage = (1.9 + 1.4 * p.fireIntensity) * dt
        p.hp = Math.max(floorHp, p.hp - burnDamage)
        p.damage = clamp(1 - p.hp / p.maxHp, 0, 1)
        const suppress = (0.022 * rainDensity + 0.14 * waveImpact) * dt
        p.fireIntensity = Math.max(0, p.fireIntensity - suppress)
      }
      if (p.fireIntensity <= 0.04) {
        p.onFire = false
        p.fireIntensity = 0
      }
      if (p.hp <= 0 && !p.detached) {
        p.detached = true
        p.onFire = false
        p.fireIntensity = 0
        detachedNow.push(id)
      }
    }
    return detachedNow
  }

  getHandlingModifiers(): HandlingModifiers {
    const { mast, cabin, bow, portHull, stbdHull, stern } = this.parts
    const integrity = this.integrity
    const intactCount = this.intactParts.length

    // Losing individual parts degrades performance noticeably without instantly ending the run.
    const sternFactor = 1 - stern.damage * 0.42
    const overallPropulsion = 0.72 + 0.28 * integrity
    const rawPropulsion = clamp(sternFactor * overallPropulsion, 0.36, 1)
    const propulsion = this.cinetourSafeMode ? Math.max(0.92, rawPropulsion) : rawPropulsion

    const steerLoss =
      stern.damage * 0.28 +
      cabin.damage * 0.18 +
      (portHull.damage + stbdHull.damage) * 0.11
    const rawSteering = clamp(1 - steerLoss, 0.4, 1)
    const steering = this.cinetourSafeMode ? Math.max(0.92, rawSteering) : rawSteering

    // Asymmetric hull damage lists the vessel toward the damaged side!
    const rollBias = (stbdHull.damage - portHull.damage) * 0.16
    const pitchBias = (stern.damage - bow.damage) * 0.08
    const bowDragScale = 1 + bow.damage * 0.55

    return {
      propulsion,
      steering,
      rollBias,
      pitchBias,
      bowDragScale,
      integrity,
      intactCount,
      searchlight: mast.detached ? 0 : 1 - mast.damage * 0.65,
      cabinLight: cabin.detached ? 0 : 1 - cabin.damage * 0.7,
      deckPortLight: stern.detached || portHull.detached ? 0 : 1 - stern.damage * 0.55,
      deckStbdLight: stern.detached || stbdHull.detached ? 0 : 1 - stern.damage * 0.55,
    }
  }
}
