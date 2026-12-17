import {
  BufferGeometry,
  DataTexture,
  Float32BufferAttribute,
  FloatType,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  RepeatWrapping,
  RGBAFormat,
  ShaderMaterial,
  UnsignedByteType,
  WebGLRenderTarget,
  type WebGLRenderer,
} from 'three'
import { clipCamera, fullScreen, type World } from '../render/world.ts'
import type { Vessel } from '../simulation/vessel.ts'
import { N, Sea, type WaveBand } from './spectrum.ts'
import { Wash } from './wake.ts'
import common from '../render/common.glsl?raw'
import vertex from './surface.vert.glsl?raw'
import fragment from './surface.frag.glsl?raw'

const wake = `
vec3 wakeField(sampler2D field, vec2 uv) {
  vec2 d = abs(uv - .5);
  return texture2D(field,uv).rgb * (1.-smoothstep(.402,.497,max(d.x,d.y)));
}`

function polarGrid(slices: number, rings: number) {
  const geometry = new BufferGeometry()
  const coords: number[] = []
  const indices: number[] = []
  for (let j = 0; j <= rings; j++) {
    const t = j / rings
    const r = 29 * t + 47 * t * t + 1650 * t ** 9
    for (let i = 0; i <= slices; i++) {
      const u = (2 * i) / slices - 1
      const theta = u * (1.59 + (Math.PI - 1.59) * u ** 6)
      coords.push(r * Math.sin(theta), 0, -r * Math.cos(theta))
      if (i < slices && j < rings) {
        const a = (slices + 1) * j + i,
          b = a + slices + 1
        indices.push(a, a + 1, b, a + 1, b + 1, b)
      }
    }
  }
  geometry.setAttribute('position', new Float32BufferAttribute(coords, 3))
  geometry.setIndex(indices)
  return geometry
}

const derivative = `
uniform sampler2D field;
uniform float spacing;
void main() {
  vec2 d = vec2(1.0/128.0,0.);
  vec4 p = texture2D(field, vUv);
  vec3 dx = texture2D(field,vUv+d.xy).grb - texture2D(field,vUv-d.xy).grb;
  vec3 dz = texture2D(field,vUv+d.yx).grb - texture2D(field,vUv-d.yx).grb;
  dx *= .5/spacing;
  dz *= .5/spacing;
  dx.x += 1.;
  dz.z += 1.;
  vec3 norm = cross(dz,dx);
  float jac = norm.y;
  vec2 slope = norm.xz / max(.24, jac);
  gl_FragColor = vec4(clamp(slope * .31 + .5, 0., 1.), clamp(.94-jac*.63,0.,1.),p.a);
}`

function makeBand(b: WaveBand, linear: boolean, hdr: boolean) {
  const pixels = linear ? b.data : new Uint8Array(N * N * 4)
  const displacement = new DataTexture(pixels, N, N, RGBAFormat, linear ? FloatType : UnsignedByteType)
  displacement.minFilter = displacement.magFilter = LinearFilter
  displacement.wrapS = displacement.wrapT = RepeatWrapping
  const normals = new WebGLRenderTarget(N, N, {
    type: hdr ? HalfFloatType : UnsignedByteType,
    depthBuffer: false,
    wrapS: RepeatWrapping,
    wrapT: RepeatWrapping,
    minFilter: LinearMipmapLinearFilter,
    magFilter: LinearFilter,
    generateMipmaps: true,
  })
  const span = b.band.span
  const scale = b.band.rms * 16
  const pass = fullScreen(derivative, {
    field: { value: displacement },
    spacing: { value: span / N / (linear ? 1 : scale) },
  })
  function upload(renderer: WebGLRenderer) {
    if (!linear) {
      for (let i = 0; i < pixels.length; i++) {
        const f = i % 4 === 3 ? b.data[i] : b.data[i] / scale + 0.5
        pixels[i] = Math.min(255, Math.max(0, 255 * f))
      }
    }
    displacement.needsUpdate = true
    renderer.setRenderTarget(normals)
    renderer.render(pass, clipCamera)
  }
  return { upload, displacement, scale, normals: normals.texture, span }
}

export class Ocean {
  readonly sea = new Sea()
  readonly wash = new Wash()
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>
  private bands: ReturnType<typeof makeBand>[]
  private world: World

  constructor(renderer: WebGLRenderer, world: World, hdr: boolean, compact: boolean) {
    this.world = world
    const linear = renderer.extensions.has('OES_texture_float_linear')
    this.bands = this.sea.bands.map((b) => makeBand(b, linear, hdr))
    const [a, b, c] = this.bands
    const uniforms = {
      ...world,
      uSw: { value: a.displacement },
      uCh: { value: b.displacement },
      uRi: { value: c.displacement },
      uN0: { value: a.normals },
      uN1: { value: b.normals },
      uN2: { value: c.normals },
      uWash: { value: this.wash.texture },
      uOrigin: { value: this.wash.origin },
      uInvSize: { value: this.wash.invSize },
    }
    const shader = new ShaderMaterial({
      uniforms,
      defines: {
        SPAN0: a.span.toFixed(5),
        SPAN1: b.span.toFixed(5),
        SPAN2: c.span.toFixed(5),
        ...(linear ? {} : { ENCODED: 1, SCALES: `vec3(${a.scale},${b.scale},${c.scale})` }),
      },
      vertexShader: common + wake + vertex,
      fragmentShader: common + wake + fragment,
    })
    this.mesh = new Mesh(compact ? polarGrid(336, 208) : polarGrid(512, 320), shader)
    this.mesh.frustumCulled = false
  }

  upload(renderer: WebGLRenderer, boat: Vessel, t: number) {
    const r = this.sea.rogue
    this.world.uWave.value.set(r.x, r.z, r.nx, r.nz)
    this.world.uRidge.value.set(r.distance, r.amplitude, r.phase, 0)
    this.world.uMonster.value.set(
      this.sea.monsterX,
      this.sea.monsterZ,
      this.sea.monsterRadius,
      this.sea.monsterBoil,
    )
    this.wash.update(t, boat, this.world)
    for (const band of this.bands) band.upload(renderer)
  }
}
