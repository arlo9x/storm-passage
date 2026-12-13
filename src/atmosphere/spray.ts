import {
  BufferGeometry,
  DynamicDrawUsage,
  Group,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Points,
  ShaderMaterial,
  Vector3,
} from 'three'
import { randomStream, smooth, TAU } from '../simulation/math.ts'
import { speedScale, type Vessel } from '../simulation/vessel.ts'
import type { World } from '../render/world.ts'
import { N, type Sea } from '../ocean/spectrum.ts'
import common from '../render/common.glsl?raw'
import vertex from './spindrift.vert.glsl?raw'
import fragment from './spindrift.frag.glsl?raw'

// Only upload newly emitted records. Ballistics, wind drag, size and fade
// are evaluated by the GPU, including after a course change.
class Droplets {
  readonly points: Points<BufferGeometry, ShaderMaterial>
  private readonly stream: InterleavedBuffer
  private readonly data: Float32Array
  private readonly capacity: number
  private cursor = 0
  private uploaded = 0
  private count = 0
  constructor(world: World, capacity: number, cloud: boolean) {
    this.capacity = capacity
    this.data = new Float32Array(capacity * 12)
    this.stream = new InterleavedBuffer(this.data, 12).setUsage(DynamicDrawUsage)
    const mesh = new BufferGeometry()
    mesh.setAttribute('position', new InterleavedBufferAttribute(this.stream, 3, 0))
    mesh.setAttribute('birth', new InterleavedBufferAttribute(this.stream, 1, 3))
    mesh.setAttribute('flight', new InterleavedBufferAttribute(this.stream, 4, 4))
    mesh.setAttribute('appearance', new InterleavedBufferAttribute(this.stream, 4, 8))
    mesh.setDrawRange(0, 0)
    const material = new ShaderMaterial({
      defines: cloud ? { PLUME: 1 } : {},
      uniforms: world,
      transparent: true,
      depthWrite: false,
      vertexShader: common + vertex,
      fragmentShader: fragment,
    })
    this.points = new Points(mesh, material)
    this.points.frustumCulled = false
    this.points.renderOrder = cloud ? 3 : 4
  }

  emit(
    x: number,
    y: number,
    z: number,
    t: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    size: number,
    alpha: number,
    angle: number,
    windage: number,
  ) {
    let i = this.cursor * 12
    const d = this.data
    d[i++] = x
    d[i++] = y
    d[i++] = z
    d[i++] = t
    d[i++] = vx
    d[i++] = vy
    d[i++] = vz
    d[i++] = life
    d[i++] = size
    d[i++] = alpha
    d[i++] = angle
    d[i++] = windage
    this.cursor = (this.cursor + 1) % this.capacity
    this.count = Math.min(this.capacity, this.count + 1)
  }

  clear() {
    this.cursor = this.uploaded = this.count = 0
    this.stream.clearUpdateRanges()
    this.points.geometry.setDrawRange(0, 0)
  }

  flush() {
    if (this.cursor === this.uploaded) return
    if (this.cursor < this.uploaded) {
      this.stream.addUpdateRange(this.uploaded * 12, (this.capacity - this.uploaded) * 12)
      this.uploaded = 0
    }
    this.stream.addUpdateRange(this.uploaded * 12, (this.cursor - this.uploaded) * 12)
    this.stream.needsUpdate = true
    this.points.geometry.setDrawRange(0, this.count)
    this.uploaded = this.cursor
  }
}

export class Spray {
  readonly group = new Group()
  private readonly cloud: Droplets
  private readonly drops: Droplets
  private readonly random = randomStream(69927)
  private readonly pt = new Vector3()
  private readonly drizzle = randomStream(84672)
  private readonly spindrift = randomStream(5389)
  private readonly detail: number
  private lastDepth = new Float32Array(28).fill(NaN)
  private impacts = new Float32Array(28)
  constructor(world: World, compact: boolean) {
    this.detail = compact ? 0.61 : 1
    this.cloud = new Droplets(world, 2304, true)
    this.drops = new Droplets(world, compact ? 28672 : 65536, false)
    this.group.add(this.cloud.points, this.drops.points)
  }

  resetSurface() {
    this.cloud.clear()
    this.drops.clear()
    this.lastDepth.fill(NaN)
    this.impacts.fill(0)
  }

  burstSplash(pos: Vector3, power: number, t: number) {
    const rand = this.random
    const intensity = Math.min(2.4, Math.max(0.4, power))
    const plumes = Math.floor(42 * intensity * this.detail)
    for (let i = 0; i < plumes; i++) {
      const a = rand() * TAU
      const spd = (3.5 + rand() * 11) * intensity
      this.cloud.emit(
        pos.x + (rand() - 0.5) * 3.2,
        pos.y + rand() * 0.8,
        pos.z + (rand() - 0.5) * 3.2,
        t,
        Math.cos(a) * spd,
        (6 + rand() * 14) * intensity,
        Math.sin(a) * spd,
        1.1 + rand() * 0.9,
        2.2 + rand() * 3.8 * intensity,
        0.75 + rand() * 0.45,
        rand() * 2 - 1,
        0.35 + rand() * 0.4,
      )
    }
    const droplets = Math.floor(420 * intensity * this.detail)
    for (let i = 0; i < droplets; i++) {
      const a = rand() * TAU
      const spd = (5 + rand() * 16) * intensity
      this.drops.emit(
        pos.x + (rand() - 0.5) * 3.8,
        pos.y + rand() * 1.2,
        pos.z + (rand() - 0.5) * 3.8,
        t,
        Math.cos(a) * spd,
        (8 + rand() * 19) * intensity,
        Math.sin(a) * spd,
        0.95 + rand() * 0.85,
        0.015 + rand() * 0.045,
        0.72,
        0,
        0.25 + rand() * 0.45,
      )
    }
  }

  private crest(sea: Sea, t: number, dt: number, eye: Vector3) {
    const r = sea.rogue
    if (r.amplitude < 4) return
    const rand = this.spindrift
    const center = (eye.z - r.z) * r.nx - (eye.x - r.x) * r.nz
    const opacity = smooth(4, 78, r.amplitude)
    for (let i = 0; i < Math.floor(384 * dt * this.detail + rand()); i++) {
      const s = center + (rand() - 0.5) * 810
      const dist = r.distance - r.bend(s) - rand() * 14
      const x = r.x + dist * r.nx - s * r.nz
      const z = r.z + dist * r.nz + s * r.nx
      const y = sea.height(x, z)
      const gust = 28 + rand() * 22
      this.cloud.emit(
        x,
        y - 0.6,
        z,
        t - rand() * dt,
        -r.nx * gust,
        8 + rand() * 15,
        -r.nz * gust,
        1.4 + rand() * 1.55,
        13 + rand() * 27,
        opacity * (0.35 + 0.89 * rand()),
        rand() * 2 - 1,
        0.24 + 0.48 * rand(),
      )
    }
  }

  private breakers(sea: Sea, t: number, dt: number, eye: Vector3) {
    const rand = this.random,
      swell = sea.swell,
      cells = swell.data
    const step = swell.band.span / N
    const cx = Math.round(eye.x / step),
      cz = Math.round(eye.z / step)
    for (let i = 0; i < Math.floor(8200 * dt * this.detail); i++) {
      const a = rand() * TAU,
        r = (7 + rand() * 107) / step
      const ix = cx + Math.round(r * Math.cos(a)),
        iz = cz + Math.round(r * Math.sin(a))
      const id = ((iz & (N - 1)) * N + (ix & (N - 1))) * 4
      const white = cells[id + 3]
      if (white < 0.35 || cells[id] < 0.47) continue
      const x = ix * step + cells[id + 1] + (rand() - 0.5) * step
      const z = iz * step + cells[id + 2] + (rand() - 0.5) * step
      const h = sea.height(x, z)
      const peak = h - Math.max(sea.height(x + 0.77, z - 2.76), sea.height(x - 0.77, z + 2.76))
      if (peak < -0.38) continue
      const power = (0.31 + 0.69 * smooth(-0.35, 1.17, peak)) * white
      this.cloud.emit(
        x,
        h - 0.13,
        z,
        t - rand() * dt,
        -1.86 - rand() * 3.7,
        1.58 + rand() * 2.3 * power,
        2.58 + rand() * 4,
        0.55 + rand() * 0.96,
        1.95 + rand() * 4.76,
        0.31 + 1.46 * power,
        rand() * 0.92 - 0.05,
        0.68 + rand() * 0.32,
      )
      if (r * step < 58)
        for (let k = 0; k < 12; k++) {
          this.drops.emit(
            x + rand() - 0.5,
            h,
            z + rand() - 0.5,
            t,
            -1.94 - rand() * 4,
            rand() * 5.25 * power,
            rand() * 6,
            0.69 + rand() * 0.51,
            0.009 + rand() * 0.038,
            0.54,
            0,
            0.88,
          )
        }
    }
  }

  private rainHits(boat: Vessel, sea: Sea, eye: Vector3, time: number, dt: number, rainDensity: number) {
    if (rainDensity <= 0.02) return
    const rand = this.drizzle
    const count = Math.floor((1210 + 524 * sea.surge) * rainDensity * dt * this.detail + rand())
    const p = this.pt
    for (let i = 0; i < count; i++) {
      const deck = rand() < 0.074
      if (deck) {
        const stern = rand() < 0.741
        const z = stern ? 2.23 + rand() * 3.92 : 1.61 - rand() * 4.77
        boat.local(p, (rand() - 0.5) * (stern ? 3.57 : 2.89), stern ? 1.507 - 0.036 * z : 4.09, z)
      } else {
        const az = rand() * TAU
        const r = 1.9 + rand() * 16
        p.set(eye.x + Math.sin(az) * r, 0, eye.z + Math.cos(az) * r)
        p.y = sea.height(p.x, p.z) + 0.017
      }
      const angle = rand() * TAU
      const velocity = 0.52 + rand() * 1.12
      for (let j = 0; j < 3; j++) {
        const a = angle + (j * TAU) / 3
        this.drops.emit(
          p.x,
          p.y,
          p.z,
          time - rand() * dt,
          (deck ? boat.course.x : 0) + Math.cos(a) * 0.64,
          velocity * (0.58 + rand() * 0.61),
          (deck ? boat.course.z : 0) + Math.sin(a) * 0.64,
          velocity * 0.173,
          0.009 + rand() * 0.018,
          0.11 + rand() * 0.23,
          0,
          0.08,
        )
      }
    }
  }

  update(boat: Vessel, sea: Sea, eye: Vector3, t: number, dt: number, rainDensity = 1) {
    const rand = this.random
    const cs = Math.cos(boat.heading),
      sn = Math.sin(boat.heading)
    const driving = smooth(0.5, 11.8, Math.abs(boat.speed) / speedScale)
    const impact = boat.impact
    const surfaceSpeed = sea.rogue.velocity(boat.position.x, boat.position.z)
    const crosswind = (-0.685 * cs + 0.728 * sn) * (0.73 + 0.27 * Math.sin(1.72 * t))
    for (const side of [-1, 1]) {
      for (let j = 0; j < 14; j++) {
        const localZ = -5.86 + j * 0.91
        const aft = j > 11
        const bow = boat.speed < -0.45 ? smooth(3.4, 6, localZ) : 1 - smooth(-4.18, -0.81, localZ)
        const beam = 2.18 - 2.05 * Math.max(0, -localZ / 6.76) ** 2.73
        const p = boat.local(this.pt, side * (aft ? 1.86 : beam), -0.04, localZ)
        const h = sea.height(p.x, p.z)
        const depth = h - p.y
        const station = side > 0 ? j : j + 14
        const prior = this.lastDepth[station]
        this.lastDepth[station] = depth
        const entry = Number.isFinite(prior)
          ? smooth(1.8, 10, (depth - prior) / Math.max(0.001, dt))
          : 0
        const slam = Math.max(
          this.impacts[station] * Math.exp(-dt * 6.3),
          entry * smooth(-1.15, -0.1, depth),
        )
        this.impacts[station] = slam
        const contact = smooth(-1.21, 0.07, depth)
        if (contact < 0.012) continue
        // Limit sustained planing spray. A sudden port or starboard entry
        // can still shed a high sheet for a fraction of a second.
        const running = driving * (0.34 + 0.596 * bow + (aft ? 0.48 : 0))
        const shock =
          impact * (0.09 + bow * 0.49) + smooth(0.15, 1.5, depth) * 0.25 + slam * (0.62 + 0.59 * bow)
        const force = contact * Math.min(2.23, running + shock)
        const lift = 1 - 0.19 * side * crosswind + 0.073 * Math.sin(5.36 * t + side * 1.96 + j * 0.26)
        const clusters = Math.floor(dt * (7 + 41 * force) * contact + rand())
        for (let k = 0; k < clusters; k++) {
          const x = p.x + (rand() - 0.5) * 0.49,
            z = p.z + (rand() - 0.5) * 0.67
          const up = 0.71 + Math.min(9.41, (0.41 + rand() * 1.04) * force * (1.57 + 2.74 * bow * lift))
          const jet =
            (0.23 + 0.77 * smooth(0.24, 0.87, slam + 0.57 * impact)) *
            bow *
            (0.49 + 0.51 * Math.cos(8.12 * t + 1.8 * j + side * 1.06)) *
            smooth(0.47, 1.14, force)
          const lateral = side * (0.73 + (1.47 + rand() * 2.07) * force)
          const forward = boat.speed * (aft ? -0.08 : 0.37 + 0.36 * bow) * (0.64 + rand() * 0.67)
          const vx = cs * lateral + sn * forward,
            vz = sn * lateral - cs * forward
          const size = (0.78 + rand() * 1.26) * (0.88 + force * 0.33 + bow * 0.39)
          const life = 0.42 + 0.079 * up + rand() * 0.29
          const birth = t - dt * rand()
          this.cloud.emit(
            x,
            h - 0.22,
            z,
            birth,
            vx,
            up + surfaceSpeed,
            vz,
            life,
            size,
            (0.57 + force * 0.385) * (0.39 + rand() * 0.86),
            -0.26 + rand() * 0.71,
            0.45 + rand() * 0.48,
          )
          // Sparse, faster sheets shed droplets above the dense bow wash.
          if (jet > 0.374) {
            const vy = Math.min(12.7, up * (1.53 + 0.38 * rand()) + 1.42 * jet)
            this.cloud.emit(
              x,
              h - 0.13,
              z,
              birth,
              vx * 0.89,
              vy + surfaceSpeed,
              vz * 0.94,
              life * 1.19,
              size * 1.32,
              0.42 * jet,
              rand() - 0.77,
              0.48,
            )
            for (let i = 0; i < Math.floor(172 * jet * this.detail); i++) {
              const s = 0.75 + rand() * 0.46
              this.drops.emit(
                x + rand() * 0.49 - 0.24,
                h,
                z + rand() * 0.65 - 0.33,
                birth,
                s * vx + rand() * 2.13 - 1.06,
                vy * (0.56 + 0.49 * rand()) + surfaceSpeed,
                s * vz + rand() * 2.2 - 1.1,
                life * (0.81 + rand() * 0.53),
                0.009 + rand() ** 2 * 0.034,
                0.42 + rand() * 0.39,
                0,
                0.17 + rand() * 0.37,
              )
            }
          }
          const count = Math.floor((14 + force * 46) * this.detail + rand())
          for (let i = 0; i < count; i++) {
            const a = rand(),
              f = 0.34 + rand() * 0.94
            this.drops.emit(
              x + rand() * 0.31 - 0.155,
              h - 0.06 + rand() * 0.22,
              z + rand() * 0.4 - 0.2,
              birth,
              vx * f + rand() * 2.77 - 1.385,
              up * (0.26 + a * 1.15) + rand() * 0.77 + surfaceSpeed,
              vz * f + rand() * 2 - 1,
              life * (0.52 + rand() * 0.83),
              0.007 + rand() ** 3 * 0.033,
              0.46 + rand() * 0.48,
              0,
              rand() * 0.63,
            )
          }
        }
      }
    }
    this.breakers(sea, t, dt, eye)
    this.crest(sea, t, dt, eye)
    this.rainHits(boat, sea, eye, t, dt, rainDensity)
    this.drops.flush()
    this.cloud.flush()
  }
}
