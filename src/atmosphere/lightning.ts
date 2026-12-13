import {
  AdditiveBlending,
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  ShaderMaterial,
  Vector3,
} from 'three'
import { clamp, randomStream, smooth } from '../simulation/math.ts'
import type { World } from '../render/world.ts'

type Point = [number, number, number]

export interface LightningTarget {
  id: string
  worldPos: Vector3
  localPos: Vector3
  weight: number
}

export interface LightningUpdateResult {
  thunderDelay: number
  hitPartId: string | null
  hitWorldPos: Vector3 | null
  hitLocalPos: Vector3 | null
  nearMiss: boolean
}

function channel(startPt: Point, endPt: Point, rand: () => number, strength: number) {
  const coords: number[] = [],
    side: number[] = [],
    brightness: number[] = [],
    indices: number[] = []
  function segment(a: Point, b: Point, depth: number, points: Point[]) {
    if (depth === 0) {
      points.push(b)
      return
    }
    const dx = b[0] - a[0],
      dy = b[1] - a[1],
      dz = b[2] - a[2]
    const span = Math.hypot(dx, dy, dz)
    const shift = (rand() + rand() - 1) * 0.24
    const center: Point = [
      (a[0] + b[0]) * 0.5 + (rand() - 0.5) * span * 0.28,
      (a[1] + b[1]) * 0.5 + dx * shift * 0.25,
      (a[2] + b[2]) * 0.5 + (rand() - 0.5) * span * 0.28,
    ]
    segment(a, center, depth - 1, points)
    segment(center, b, depth - 1, points)
  }
  function branch(a: Point, b: Point, size: number, depth: number, forks: number) {
    const line: Point[] = [a]
    segment(a, b, depth, line)
    const start = coords.length / 3
    for (let i = 0; i < line.length; i++) {
      const prev = line[Math.max(0, i - 1)],
        next = line[Math.min(i + 1, line.length - 1)]
      const dx = next[0] - prev[0],
        dy = next[1] - prev[1],
        t = i / (line.length - 1)
      const width = size * (depth >= 6 ? 1 : 1 - 0.68 * t)
      const norm = (0.36 + width * 1.4) / Math.max(0.00001, Math.hypot(dx, dy))
      for (const s of [-1, 1]) {
        coords.push(line[i][0] - s * dy * norm, line[i][1] + s * dx * norm, line[i][2])
        side.push(s)
        brightness.push(width * (0.85 + rand() * 0.35))
      }
      if (i > 0) {
        const k = start + (i - 1) * 2
        indices.push(k, k + 1, k + 2, k + 2, k + 1, k + 3)
      }
    }
    for (let k = 0; k < forks; k++) {
      const p = line[Math.floor((0.08 + rand() * 0.72) * (line.length - 1))]
      const sign = rand() < 0.5 ? -1 : 1
      const span = Math.hypot(b[1] - a[1], b[0] - a[0]) * (0.18 + rand() * 0.34)
      const q: Point = [
        p[0] + span * (0.2 + rand() * 0.85) * sign,
        p[1] - span * (0.4 + rand() * 0.6),
        p[2] + span * (rand() - 0.5),
      ]
      branch(p, q, size * (0.2 + 0.28 * rand()), Math.max(3, depth - 2), depth >= 6 ? 2 : 0)
    }
  }
  branch(startPt, endPt, strength, 7, 7)
  // Cross-plane copy rotated 90 degrees around Y so bolts look volumetric from every angle.
  const halfVerts = coords.length / 3
  const halfIdx = indices.length
  for (let i = 0; i < halfVerts; i++) {
    const x = coords[i * 3] - endPt[0]
    const y = coords[i * 3 + 1]
    const z = coords[i * 3 + 2] - endPt[2]
    coords.push(endPt[0] - z, y, endPt[2] + x)
    side.push(side[i])
    brightness.push(brightness[i])
  }
  for (let i = 0; i < halfIdx; i++) indices.push(indices[i] + halfVerts)

  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(coords, 3))
  g.setAttribute('side', new Float32BufferAttribute(side, 1))
  g.setAttribute('intensity', new Float32BufferAttribute(brightness, 1))
  g.setIndex(indices)
  return g
}

function pulse(age: number) {
  if (age < 0 || age > 1.35) return 0
  const lead = 0.52 * smooth(0, 0.025, age) * (1 - smooth(0.038, 0.095, age))
  const strike = Math.max(0, age - 0.09)
  const glow = Math.exp(-4.5 * strike) * smooth(0.075, 0.1, age)
  const echo = 0.28 * smooth(0.26, 0.295, age) * Math.exp(-6.8 * Math.max(0, age - 0.295))
  return lead + glow + echo
}

// Frequent cinematic storm lightning visible within the camera's forward field of view,
// with a balanced ~22% probability (plus cooldown) of directly striking a ship part.
export class Lightning {
  private nextStrike = 1.6
  private lastShipHit = -10
  private start = -5
  private readonly random
  private readonly weather
  private readonly world: World
  private readonly boltLight = { value: 0 }
  private readonly direction = new Vector3()
  private strength = 1
  enabled: boolean
  readonly group = new Group()
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>

  constructor(world: World, enabled = true, seed = 568) {
    this.random = randomStream(seed)
    this.weather = randomStream(seed ^ 0x73aa86f4)
    this.world = world
    this.enabled = enabled
    this.mesh = new Mesh(
      new BufferGeometry(),
      new ShaderMaterial({
        uniforms: { uCurrent: this.boltLight },
        side: DoubleSide,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        forceSinglePass: true,
        vertexShader: `
        attribute float side, intensity;
        varying float vSide,vPower;
        void main(){
          vSide=side;
          vPower=intensity;
          gl_Position=projectionMatrix * modelViewMatrix *vec4(position,1.);
        }`,
        fragmentShader: `
        uniform float uCurrent;
        varying float vSide,vPower;
        void main(){
          float glow=.14*exp(-3.6*vSide*vSide)+2.6*exp(-44.*vSide*vSide);
          gl_FragColor=vec4(vec3(.74,.84,1.) * glow * uCurrent * vPower,1.);
        }`,
      }),
    )
    this.mesh.visible = false
    this.mesh.renderOrder = 4
    this.mesh.frustumCulled = false
    this.group.add(this.mesh)
  }

  reset(elapsed = 0) {
    this.nextStrike = elapsed + 1.6
    this.lastShipHit = elapsed - 10
    this.start = elapsed - 5
    this.mesh.visible = false
    this.world.uFlash.value = 0
    this.boltLight.value = 0
  }

  private fireBolt(
    elapsed: number,
    cloudOrigin: Point,
    strikeEnd: Point,
    strength: number,
    width: number,
    worldAnchor: Vector3,
  ) {
    this.mesh.position.copy(worldAnchor)
    this.mesh.rotation.set(0, 0, 0)
    this.mesh.geometry.dispose()
    this.mesh.geometry = channel(cloudOrigin, strikeEnd, this.random, width)
    this.strength = strength
    this.start = elapsed
    this.direction.copy(worldAnchor).add(new Vector3(cloudOrigin[0], cloudOrigin[1], cloudOrigin[2]))
  }

  // Trigger an immediate cinematic direct lightning strike onto a specific ship target (used by Cinetour).
  triggerDirectStrike(elapsed: number, target: LightningTarget): LightningUpdateResult {
    const rand = this.weather
    const height = 150 + rand() * 45
    this.fireBolt(
      elapsed,
      [(rand() - 0.5) * 38, height, (rand() - 0.5) * 38],
      [0, 0, 0],
      2.9,
      0.56,
      target.worldPos,
    )
    this.lastShipHit = elapsed
    this.nextStrike = elapsed + 2.4
    return {
      thunderDelay: 0.015,
      hitPartId: target.id,
      hitWorldPos: target.worldPos.clone(),
      hitLocalPos: target.localPos.clone(),
      nearMiss: false,
    }
  }

  update(
    elapsed: number,
    eye: Vector3,
    cameraForward: Vector3,
    boatPos: Vector3,
    targets: LightningTarget[],
    progress: number,
    sunny: number,
    allowShipHits = true,
  ): LightningUpdateResult {
    const out: LightningUpdateResult = {
      thunderDelay: 0,
      hitPartId: null,
      hitWorldPos: null,
      hitLocalPos: null,
      nearMiss: false,
    }

    if (!this.enabled || sunny > 0.15) {
      const age = elapsed - this.start
      const p = !this.enabled ? 0 : pulse(age) * (1 - clamp(sunny * 2, 0, 1))
      this.mesh.visible = p > 0.013
      this.world.uFlash.value = p * this.strength
      this.boltLight.value = p * 12
      return out
    }

    const rand = this.weather
    const p = clamp(progress, 0, 1)

    if (elapsed >= this.nextStrike) {
      // Balanced ship-hit chance (~22%, ramping gently to ~28% in deep storm) with a 6.5s min gap
      // so lightning stays dramatic and dangerous without punishing the player nonstop.
      const canHitShip = allowShipHits && targets.length > 0 && elapsed - this.lastShipHit >= 6.5
      const hitChance = 0.21 + 0.07 * p
      const hitsShip = canHitShip && rand() < hitChance

      if (hitsShip) {
        this.lastShipHit = elapsed
        let totalWeight = 0
        for (const t of targets) totalWeight += t.weight
        let pick = rand() * totalWeight
        let chosen = targets[0]
        for (const t of targets) {
          pick -= t.weight
          if (pick <= 0) {
            chosen = t
            break
          }
        }
        const height = 145 + rand() * 55
        this.fireBolt(
          elapsed,
          [(rand() - 0.5) * 44, height, (rand() - 0.5) * 44],
          [0, 0, 0],
          2.65,
          0.5,
          chosen.worldPos,
        )
        out.hitPartId = chosen.id
        out.hitWorldPos = chosen.worldPos.clone()
        out.hitLocalPos = chosen.localPos.clone()
        out.thunderDelay = 0.015
      } else {
        // Place random storm strikes inside the camera's forward field of view so players see them!
        const horizLen = Math.hypot(cameraForward.x, cameraForward.z)
        const fwdX = horizLen > 0.001 ? cameraForward.x / horizLen : 0
        const fwdZ = horizLen > 0.001 ? cameraForward.z / horizLen : -1
        const viewAngle = Math.atan2(fwdX, -fwdZ)
        // Spread across ±34° horizontally within the camera's visible frustum.
        const spread = (rand() - 0.5) * 1.18
        const azimuth = viewAngle + spread
        const distance = 62 + Math.pow(rand(), 1.15) * 420
        const height = Math.max(105, (0.26 + rand() * 0.18) * distance)
        const anchor = new Vector3(
          boatPos.x + distance * Math.sin(azimuth),
          0,
          boatPos.z - distance * Math.cos(azimuth),
        )
        this.fireBolt(
          elapsed,
          [(rand() - 0.5) * 62, height, (rand() - 0.5) * 62],
          [0, -10, 0],
          distance < 130 ? 1.75 : 1.05 + rand() * 0.45,
          Math.max(0.38, distance * 0.0019),
          anchor,
        )
        out.nearMiss = distance < 95
        out.thunderDelay = Math.max(0.05, distance / 343)
      }

      // Lively lightning cadence across the stormy horizon (1.6s–3.9s early -> 1.2s–2.8s late).
      const minGap = 1.6 - 0.4 * p
      const spanGap = 2.3 - 0.7 * p
      this.nextStrike = elapsed + minGap + rand() * spanGap
    }

    const age = elapsed - this.start
    const power = pulse(age)
    if (power > 0) this.world.uBolt.value.copy(this.direction).sub(eye).normalize()
    else this.world.uBolt.value.copy(this.world.uLight.value)
    this.mesh.visible = power > 0.013
    this.world.uFlash.value = power * this.strength * 1.05
    this.boltLight.value = power * 13.5
    return out
  }
}
