import {
  AdditiveBlending,
  BufferGeometry,
  DynamicDrawUsage,
  Group,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  NormalBlending,
  Points,
  ShaderMaterial,
  Vector3,
} from 'three'
import { clamp, randomStream } from '../simulation/math.ts'
import type { World } from '../render/world.ts'

// GPU particle layer supporting fire flames, dark billowing smoke, and explosion sparks.
class Emitter {
  readonly points: Points<BufferGeometry, ShaderMaterial>
  private readonly stream: InterleavedBuffer
  private readonly data: Float32Array
  private readonly capacity: number
  private cursor = 0
  private uploaded = 0
  private count = 0

  constructor(world: World, capacity: number, mode: 'fire' | 'smoke' | 'spark') {
    this.capacity = capacity
    // Layout (12 floats): pos(3), birth(1), vel(3), life(1), size(1), alpha(1), seed(1), buoyancy(1)
    this.data = new Float32Array(capacity * 12)
    this.stream = new InterleavedBuffer(this.data, 12).setUsage(DynamicDrawUsage)
    const geo = new BufferGeometry()
    geo.setAttribute('position', new InterleavedBufferAttribute(this.stream, 3, 0))
    geo.setAttribute('birth', new InterleavedBufferAttribute(this.stream, 1, 3))
    geo.setAttribute('flight', new InterleavedBufferAttribute(this.stream, 4, 4))
    geo.setAttribute('style', new InterleavedBufferAttribute(this.stream, 4, 8))
    geo.setDrawRange(0, 0)

    const isSmoke = mode === 'smoke'
    const isSpark = mode === 'spark'

    const mat = new ShaderMaterial({
      uniforms: world,
      transparent: true,
      depthWrite: false,
      blending: isSmoke ? NormalBlending : AdditiveBlending,
      vertexShader: `
        uniform float uTime;
        uniform vec2 uSize;
        uniform vec3 uWind;
        attribute float birth;
        attribute vec4 flight;
        attribute vec4 style;
        varying float vProg, vAlpha, vSeed;
        void main() {
          float age = uTime - birth;
          float prog = age / max(.01, flight.w);
          if (age < 0. || prog >= 1.) {
            gl_Position = vec4(2., 2., 2., 1.);
            gl_PointSize = 1.;
            vProg = 1.;
            vAlpha = 0.;
            vSeed = 0.;
            return;
          }
          float drag = ${isSpark ? '0.65' : isSmoke ? '1.35' : '1.9'};
          float elapsed = (1. - exp(-age * drag)) / drag;
          vec3 windPull = uWind * ${isSpark ? '0.28' : isSmoke ? '0.62' : '0.35'};
          vec3 p = position + elapsed * flight.xyz + (age - elapsed) * windPull;
          p.y += style.w * age * age;
          vec4 cam = viewMatrix * vec4(p, 1.);
          float d = max(.6, -cam.z);
          float pixels = uSize.y * projectionMatrix[1][1] * .5 / d;
          float size = style.x * (${isSmoke ? '.55 + 1.85 * pow(prog, .75)' : isSpark ? '1. - .65 * prog' : '.75 + .7 * prog'});
          vProg = prog;
          vAlpha = style.y * smoothstep(0., .12, prog) * (1. - smoothstep(.35, 1., prog));
          vSeed = style.z;
          gl_Position = projectionMatrix * cam;
          gl_PointSize = clamp(size * pixels, 1.5, ${isSpark ? '24.' : '180.'});
        }`,
      fragmentShader: `
        uniform sampler2D uSpray;
        varying float vProg, vAlpha, vSeed;
        void main() {
          vec2 p = gl_PointCoord - .5;
          float r = length(p);
          if (r > .5) discard;
          float angle = vSeed * 6.283 + vProg * 2.4;
          mat2 rot = mat2(cos(angle), -sin(angle), sin(angle), cos(angle));
          float n = texture2D(uSpray, rot * p + .5).r;
          float soft = 1. - smoothstep(.12, .5, r);
          ${
            isSmoke
              ? `
            float mask = soft * (.45 + .85 * n);
            vec3 col = mix(vec3(.07, .06, .06), vec3(.19, .21, .24), vProg);
            gl_FragColor = vec4(col, clamp(vAlpha * mask, 0., .82));
          `
              : isSpark
                ? `
            float core = exp(-r * r * 18.);
            vec3 col = mix(vec3(2.8, 2.2, 1.4), vec3(1.8, .48, .08), vProg);
            gl_FragColor = vec4(col * core, clamp(vAlpha * core, 0., 1.));
          `
                : `
            float mask = soft * (.35 + 1.15 * n);
            vec3 hot = mix(vec3(2.6, 1.85, .55), vec3(1.5, .28, .03), smoothstep(.1, .85, vProg));
            gl_FragColor = vec4(hot * mask, clamp(vAlpha * mask, 0., .95));
          `
          }
        }`,
    })

    this.points = new Points(geo, mat)
    this.points.frustumCulled = false
    this.points.renderOrder = isSmoke ? 3 : 5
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
    seed: number,
    buoyancy: number,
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
    d[i++] = seed
    d[i++] = buoyancy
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

export class BoatEffects {
  readonly group = new Group()
  private readonly smoke: Emitter
  private readonly fire: Emitter
  private readonly sparks: Emitter
  private readonly rand = randomStream(8191)
  private explosionFlash = 0
  readonly fireLightPos = new Vector3()
  fireLightPower = 0

  constructor(world: World, compact: boolean) {
    this.smoke = new Emitter(world, compact ? 1024 : 2048, 'smoke')
    this.fire = new Emitter(world, compact ? 1024 : 2048, 'fire')
    this.sparks = new Emitter(world, compact ? 1536 : 3072, 'spark')
    this.group.add(this.smoke.points, this.fire.points, this.sparks.points)
  }

  clear() {
    this.smoke.clear()
    this.fire.clear()
    this.sparks.clear()
    this.explosionFlash = 0
    this.fireLightPower = 0
  }

  burstExplosion(pos: Vector3, baseVel: Vector3, intensity: number, time: number) {
    const r = this.rand
    this.explosionFlash = Math.max(this.explosionFlash, 1.5 * intensity)
    this.fireLightPos.copy(pos)
    // Bright fireball core
    const fireCount = Math.floor(26 * intensity)
    for (let i = 0; i < fireCount; i++) {
      const a = r() * Math.PI * 2
      const elev = (r() - 0.15) * 6.5
      const spd = 2.5 + r() * 7.5 * intensity
      this.fire.emit(
        pos.x + (r() - 0.5) * 1.4,
        pos.y + (r() - 0.5) * 1.1,
        pos.z + (r() - 0.5) * 1.4,
        time,
        baseVel.x * 0.4 + Math.cos(a) * spd,
        elev + 2.5 + r() * 4.5,
        baseVel.z * 0.4 + Math.sin(a) * spd,
        0.55 + r() * 0.55,
        1.6 + r() * 2.2 * intensity,
        0.95,
        r(),
        1.4,
      )
    }
    // Thick explosion smoke blast
    const smokeCount = Math.floor(22 * intensity)
    for (let i = 0; i < smokeCount; i++) {
      const a = r() * Math.PI * 2
      const spd = 2 + r() * 6.5 * intensity
      this.smoke.emit(
        pos.x + (r() - 0.5) * 1.8,
        pos.y + r() * 1.4,
        pos.z + (r() - 0.5) * 1.8,
        time,
        baseVel.x * 0.3 + Math.cos(a) * spd,
        3.2 + r() * 6.2,
        baseVel.z * 0.3 + Math.sin(a) * spd,
        1.4 + r() * 1.5,
        2.4 + r() * 3.1 * intensity,
        0.75,
        r(),
        1.8,
      )
    }
    // Electric & molten sparks flying outward
    const sparkCount = Math.floor(68 * intensity)
    for (let i = 0; i < sparkCount; i++) {
      const a = r() * Math.PI * 2
      const spd = 6 + r() * 18 * intensity
      this.sparks.emit(
        pos.x + (r() - 0.5) * 0.8,
        pos.y + (r() - 0.5) * 0.8,
        pos.z + (r() - 0.5) * 0.8,
        time,
        baseVel.x * 0.5 + Math.cos(a) * spd,
        4.5 + r() * 14 * intensity,
        baseVel.z * 0.5 + Math.sin(a) * spd,
        0.45 + r() * 0.85,
        0.18 + r() * 0.22,
        1.0,
        r(),
        -6.8,
      )
    }
  }

  emitPartDamage(
    pos: Vector3,
    baseVel: Vector3,
    damage: number,
    fireIntensity: number,
    time: number,
    dt: number,
  ) {
    const r = this.rand
    // Continuous billowing smoke for any damaged or burning part.
    const smokeRate = (fireIntensity > 0 ? 22 * fireIntensity : 9 * damage) * dt
    const smokeCount = Math.floor(smokeRate + r())
    for (let i = 0; i < smokeCount; i++) {
      this.smoke.emit(
        pos.x + (r() - 0.5) * 0.9,
        pos.y + 0.25 + r() * 0.5,
        pos.z + (r() - 0.5) * 0.9,
        time - r() * dt,
        baseVel.x * 0.35 + (r() - 0.5) * 1.6,
        2.6 + r() * 3.8,
        baseVel.z * 0.35 + (r() - 0.5) * 1.6,
        1.15 + r() * 1.15,
        1.25 + r() * 1.55,
        0.42 + 0.35 * Math.max(damage, fireIntensity),
        r(),
        1.45,
      )
    }

    if (fireIntensity <= 0.02) return

    // Flickering flames & rising embers from burning part.
    const fireCount = Math.floor(30 * fireIntensity * dt + r())
    for (let i = 0; i < fireCount; i++) {
      this.fire.emit(
        pos.x + (r() - 0.5) * 0.85,
        pos.y + (r() - 0.3) * 0.45,
        pos.z + (r() - 0.5) * 0.85,
        time - r() * dt,
        baseVel.x * 0.65 + (r() - 0.5) * 1.2,
        2.4 + r() * 3.4 * fireIntensity,
        baseVel.z * 0.65 + (r() - 0.5) * 1.2,
        0.32 + r() * 0.36,
        0.95 + r() * 1.15 * fireIntensity,
        0.78 * fireIntensity,
        r(),
        1.8,
      )
    }

    const sparkCount = Math.floor(14 * fireIntensity * dt + r())
    for (let i = 0; i < sparkCount; i++) {
      this.sparks.emit(
        pos.x + (r() - 0.5) * 0.7,
        pos.y + 0.3,
        pos.z + (r() - 0.5) * 0.7,
        time - r() * dt,
        baseVel.x * 0.5 + (r() - 0.5) * 4.5,
        3.5 + r() * 6.5,
        baseVel.z * 0.5 + (r() - 0.5) * 4.5,
        0.38 + r() * 0.45,
        0.11 + r() * 0.14,
        0.9,
        r(),
        -4.5,
      )
    }
  }

  finishFrame(dt: number, activeFirePos: Vector3 | null, activeFireStrength: number, time: number) {
    this.explosionFlash *= Math.exp(-dt * 5.2)
    const flicker = 0.78 + 0.22 * Math.sin(time * 23) * Math.cos(time * 13.7)
    const steady = activeFireStrength * flicker * 0.85
    if (this.explosionFlash > steady) {
      this.fireLightPower = clamp(this.explosionFlash, 0, 2.2)
    } else if (activeFirePos && steady > 0.02) {
      this.fireLightPos.copy(activeFirePos)
      this.fireLightPower = clamp(steady, 0, 1.4)
    } else {
      this.fireLightPower = 0
    }
    this.smoke.flush()
    this.fire.flush()
    this.sparks.flush()
  }
}
