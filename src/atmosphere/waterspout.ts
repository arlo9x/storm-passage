import {
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  ShaderMaterial,
  Vector3,
} from 'three'
import { randomStream, smooth, TAU } from '../simulation/math.ts'
import {
  CINETOUR_SPOUT_PATHS,
  initCinetourSpoutPhase,
  stepCinetourSpoutMotion,
  type CinetourSpoutSpec,
  type CinetourSyncState,
} from '../simulation/cinetour.ts'
import type { World } from '../render/world.ts'
import common from '../render/common.glsl?raw'

export interface WaterspoutInstance {
  id: number
  baseX: number
  baseZ: number
  position: Vector3
  vx: number
  outerRadius: number
  coreRadius: number
  height: number
  spinDir: number
  driftSpeed: number
  driftAmp: number
  driftPhase: number
  phase: number
  mesh: Group
}

export interface VortexSample {
  pullX: number
  pullZ: number
  lift: number
  proximity: number
  inCore: boolean
  spout: WaterspoutInstance | null
}

function makeFunnelGeometry() {
  // Taller, sleeker elongated v1 funnel reaching gracefully from ocean to storm clouds.
  const height = 178
  const radialSegs = 44
  const heightSegs = 56
  const geom = new CylinderGeometry(1, 1, height, radialSegs, heightSegs, true)
  const pos = geom.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const y = pos.getY(i) + height * 0.5
    const z = pos.getZ(i)
    const h = y / height
    const collar = 13.5 * Math.exp(-h * 11.5)
    const waist = 5.0 + 2.8 * h
    const cloudFlare = 50 * Math.pow(h, 2.9)
    const radius = collar + waist + cloudFlare
    pos.setXYZ(i, x * radius, y - 3.5, z * radius)
  }
  geom.computeVertexNormals()
  return geom
}

function makeFunnelMaterial(world: World, fadeUniform: { value: number }, phaseOffset: number, spinDir: number) {
  return new ShaderMaterial({
    uniforms: {
      ...world,
      uFade: fadeUniform,
      uPhase: { value: phaseOffset },
      uDir: { value: spinDir },
    },
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    vertexShader: `
      uniform float uTime, uPhase, uDir;
      varying vec2 vUv;
      varying vec3 vWorld;
      varying float vH;
      void main() {
        vUv = uv;
        float h = clamp((position.y + 3.5) / 178., 0., 1.);
        vH = h;
        vec3 p = position;
        // Elongated, graceful sinuous S-curve deformation along the entire tall column!
        float env = smoothstep(0., .12, h) * (.35 + .65 * h);
        float bendX = (sin(h * 5.2 - uTime * 1.15 + uPhase) * 16.5
                     + sin(h * 10.4 - uTime * 1.85 - uPhase) * 3.4) * env;
        float bendZ = (cos(h * 4.4 - uTime * .95 + uPhase * .7) * 12.8
                     + cos(h * 8.6 + uTime * 1.45) * 2.4) * env;
        p.x += bendX * uDir;
        p.z += bendZ;
        vec4 w = modelMatrix * vec4(p, 1.);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader:
      common +
      `
      uniform float uFade, uPhase, uDir;
      uniform sampler2D uFoam;
      varying vec2 vUv;
      varying vec3 vWorld;
      varying float vH;
      void main() {
        vec3 toEye = cameraPosition - vWorld;
        float dist = length(toEye);
        vec3 eye = toEye / max(.001, dist);
        vec2 uv1 = vec2(vUv.x * 3. + vH * 4.6 * uDir - uTime * 1.55 * uDir + uPhase, vH * 2.6 - uTime * .52);
        vec2 uv2 = vec2(vUv.x * 5. - vH * 3.2 * uDir - uTime * 2.1 * uDir, vH * 4.4 - uTime * .86);
        float n1 = texture2D(uFoam, uv1).r;
        float n2 = texture2D(uFoam, uv2).r;
        float streak = smoothstep(.18, .88, n1 * .68 + n2 * .52);
        float baseFoam = exp(-vH * 8.0);
        float cloudTop = smoothstep(.66, 1., vH);
        vec3 darkCore = vec3(.032, .055, .085);
        vec3 sprayMist = vec3(.34, .47, .62);
        vec3 col = mix(darkCore, sprayMist, streak * .72 + baseFoam * .65);
        col += whiteFlash * uFlash * (.28 + .65 * streak);
        col = air(col, -eye, dist * .82);
        float alpha = (.28 + .58 * streak + .34 * baseFoam) * (1. - cloudTop * .85) * uFade;
        gl_FragColor = vec4(col, clamp(alpha, 0., .88));
      }`,
  })
}

export class WaterspoutSystem {
  readonly group = new Group()
  readonly spouts: WaterspoutInstance[] = []
  private readonly collarMaterial: ShaderMaterial
  private readonly fadeUniform = { value: 1 }

  constructor(world: World, seed = 4041, _compact = false) {
    const funnelGeo = makeFunnelGeometry()
    const collarGeo = new CylinderGeometry(22, 34, 14, 36, 6, true)
    collarGeo.translate(0, 4, 0)

    this.collarMaterial = new ShaderMaterial({
      uniforms: { ...world, uFade: this.fadeUniform },
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      vertexShader: `
        uniform float uTime;
        varying vec2 vUv;
        varying vec3 vWorld;
        void main() {
          vUv = uv;
          vec3 p = position;
          float wave = sin(atan(p.z, p.x) * 5. - uTime * 4.8) * 1.4;
          p.y += wave * uv.y;
          vec4 w = modelMatrix * vec4(p, 1.);
          vWorld = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader:
        common +
        `
        uniform float uFade;
        uniform sampler2D uFoam;
        varying vec2 vUv;
        varying vec3 vWorld;
        void main() {
          vec3 toEye = cameraPosition - vWorld;
          float dist = length(toEye);
          vec3 eye = toEye / max(.001, dist);
          vec2 uv = vec2(vUv.x * 4. - uTime * 1.85, vUv.y * 1.4 - uTime * .9);
          float f = texture2D(uFoam, uv).r;
          float fadeY = smoothstep(0., .25, vUv.y) * (1. - smoothstep(.35, 1., vUv.y));
          vec3 col = vec3(.42, .56, .72) * (.45 + .65 * f) + whiteFlash * uFlash * .45;
          col = air(col, -eye, dist * .85);
          gl_FragColor = vec4(col, fadeY * (.35 + .55 * f) * uFade);
        }`,
    })

    this.spawnAll(world, seed, funnelGeo, collarGeo)
  }

  private spawnAll(world: World, seed: number, funnelGeo: BufferGeometry, collarGeo: BufferGeometry) {
    const rand = randomStream(seed)
    // 15 elongated sinuous waterspouts sweeping gently back-and-forth horizontally across the route & flanks!
    const count = 15
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1)
      const z = -190 - t * 870 + (rand() - 0.5) * 44
      // Alternate central crossing spouts (baseX near 0) with wider flank spouts for an epic storm panorama!
      const isCentral = i % 3 !== 2
      const baseX = isCentral
        ? (rand() - 0.5) * 70
        : (i % 2 === 0 ? 1 : -1) * (120 + rand() * 130)
      const scale = 0.68 + rand() * 0.58
      const spinDir = i % 2 === 0 ? 1 : -1
      const phase = rand() * TAU
      const funnelMat = makeFunnelMaterial(world, this.fadeUniform, phase, spinDir)

      const mesh = new Group()
      const funnel = new Mesh(funnelGeo, funnelMat)
      const collar = new Mesh(collarGeo, this.collarMaterial)
      funnel.frustumCulled = collar.frustumCulled = false
      funnel.renderOrder = 3
      collar.renderOrder = 3
      mesh.add(funnel, collar)
      mesh.scale.set(scale, 0.85 + rand() * 0.3, scale)

      const driftSpeed = 0.145 + rand() * 0.115
      const amp = 68 + rand() * 58
      const initX = baseX + Math.sin(phase) * amp
      mesh.position.set(initX, 0, z)
      this.group.add(mesh)

      this.spouts.push({
        id: i,
        baseX,
        baseZ: z,
        position: mesh.position,
        vx: Math.cos(phase) * amp * driftSpeed,
        outerRadius: 50 * scale + 10,
        coreRadius: 15 * scale + 3,
        height: 178,
        spinDir,
        driftSpeed,
        driftAmp: amp,
        driftPhase: phase,
        phase,
        mesh,
      })
    }
  }

  private cinetourSpecs: readonly CinetourSpoutSpec[] | null = null

  clearCinetourLayout() {
    this.cinetourSpecs = null
  }

  // Deterministic choreographed paths for all 15 waterspouts in Cinetour:
  // Crossing waterspouts glide smoothly slightly faster (~15–18 m/s) across the central corridor,
  // with Spout #3 timed to intercept the ship at mid-map (z = -595) while the ship weaves opposite every other spout!
  setupCinetourLayout() {
    this.cinetourSpecs = CINETOUR_SPOUT_PATHS
    for (let i = 0; i < this.spouts.length && i < CINETOUR_SPOUT_PATHS.length; i++) {
      const sp = this.spouts[i]
      const spec = CINETOUR_SPOUT_PATHS[i]
      const initPhase = initCinetourSpoutPhase(spec)
      sp.baseX = spec.baseX
      sp.baseZ = spec.baseZ
      sp.driftAmp = spec.driftAmp
      sp.driftSpeed = spec.driftSpeed
      sp.driftPhase = initPhase
      sp.phase = initPhase
      sp.outerRadius = 50 * spec.scale + 10
      sp.coreRadius = 15 * spec.scale + 3
      sp.mesh.scale.set(spec.scale, 0.95 + (i % 3) * 0.1, spec.scale)
      sp.position.set(spec.baseX + Math.sin(initPhase) * spec.driftAmp, 0, spec.baseZ)
      sp.vx = Math.cos(initPhase) * spec.driftAmp * spec.driftSpeed
    }
    this.fadeUniform.value = 1
    this.group.visible = true
  }

  reset(seed: number) {
    const rand = randomStream(seed)
    this.cinetourSpecs = null
    const count = this.spouts.length
    for (let i = 0; i < count; i++) {
      const sp = this.spouts[i]
      const t = i / Math.max(1, count - 1)
      const isCentral = i % 3 !== 2
      const scale = 0.68 + rand() * 0.58
      sp.baseX = isCentral
        ? (rand() - 0.5) * 70
        : (i % 2 === 0 ? 1 : -1) * (120 + rand() * 130)
      sp.baseZ = -190 - t * 870 + (rand() - 0.5) * 44
      sp.driftSpeed = 0.145 + rand() * 0.115
      sp.driftAmp = 68 + rand() * 58
      sp.driftPhase = rand() * TAU
      sp.phase = sp.driftPhase
      sp.outerRadius = 50 * scale + 10
      sp.coreRadius = 15 * scale + 3
      sp.mesh.scale.set(scale, 0.85 + (i % 4) * 0.08, scale)
      sp.position.set(sp.baseX + Math.sin(sp.phase) * sp.driftAmp, 0, sp.baseZ)
      sp.vx = Math.cos(sp.phase) * sp.driftAmp * sp.driftSpeed
    }
    this.fadeUniform.value = 1
    this.group.visible = true
  }

  update(
    _t: number,
    dt: number,
    seaHeight: (x: number, z: number) => number,
    sunny: number,
    _cameraPos: Vector3,
    boatPos: Vector3,
    boatCourse: Vector3,
    world: World,
    cinetourSync?: CinetourSyncState,
  ) {
    const fade = 1 - smooth(0, 0.78, sunny)
    this.fadeUniform.value = fade
    this.group.visible = fade > 0.01
    for (const u of world.uSpouts.value) u.set(0, 0, 1, 0)
    if (!this.group.visible) return

    const specs = this.cinetourSpecs
    for (let i = 0; i < this.spouts.length; i++) {
      const sp = this.spouts[i]
      let x: number
      if (specs && cinetourSync?.active && i < specs.length) {
        x = stepCinetourSpoutMotion(sp, specs[i], dt, boatPos, boatCourse, cinetourSync).x
      } else {
        sp.phase += sp.driftSpeed * dt
        x = sp.baseX + Math.sin(sp.phase) * sp.driftAmp
        sp.vx = Math.cos(sp.phase) * sp.driftAmp * sp.driftSpeed
      }
      const z = sp.baseZ
      const y = seaHeight(x, z) * 0.35
      sp.position.set(x, y, z)
    }
  }

  sampleForce(boatPos: Vector3, sunny = 0): VortexSample {
    const res: VortexSample = {
      pullX: 0,
      pullZ: 0,
      lift: 0,
      proximity: 0,
      inCore: false,
      spout: null,
    }
    if (sunny > 0.25) return res
    let bestDist = Infinity
    let nearest: WaterspoutInstance | null = null
    for (const sp of this.spouts) {
      const d = Math.hypot(boatPos.x - sp.position.x, boatPos.z - sp.position.z)
      if (d < bestDist) {
        bestDist = d
        nearest = sp
      }
    }
    if (!nearest) return res
    res.spout = nearest
    res.proximity = 1 - smooth(nearest.coreRadius, nearest.outerRadius * 2.2, bestDist)
    if (bestDist >= nearest.outerRadius) return res

    const dx = nearest.position.x - boatPos.x
    const dz = nearest.position.z - boatPos.z
    const inv = 1 / Math.max(0.5, bestDist)
    const rx = dx * inv
    const rz = dz * inv
    const tx = -rz * nearest.spinDir
    const tz = rx * nearest.spinDir
    const strength = (1 - smooth(nearest.coreRadius * 0.7, nearest.outerRadius, bestDist)) * (1 - sunny)
    const pullMag = 14 + 34 * strength
    const swirlMag = 12 + 26 * strength
    res.pullX = (rx * pullMag + tx * swirlMag) * strength
    res.pullZ = (rz * pullMag + tz * swirlMag) * strength
    res.lift = 24 * strength * strength
    res.inCore = bestDist <= nearest.coreRadius
    return res
  }
}
