import {
  HalfFloatType,
  Mesh,
  ShaderMaterial,
  UnsignedByteType,
  Vector2,
  WebGLRenderer,
  WebGLRenderTarget,
  type Scene,
  type PerspectiveCamera,
} from 'three'
import { clipCamera, fullScreen, type World } from './world.ts'
import film from './film.glsl?raw'

const blur = `
uniform sampler2D source;
uniform vec2 size;
uniform float cut;
void main() {
  vec2 d = .84/size;
  vec3 c = texture2D(source,vUv+d).rgb + texture2D(source,vUv-d).rgb +
           texture2D(source,vUv+vec2(d.x,-d.y)).rgb + texture2D(source,vUv+vec2(-d.x,d.y)).rgb;
  c = min(c*.25,vec3(12.));
  float power = max(max(c.r,c.g),c.b);
  c *= mix(1.,smoothstep(.32,1.48,power),cut);
  gl_FragColor = vec4(c,1.);
}`
export class Lens {
  private renderer: WebGLRenderer
  private world: World
  private frame: WebGLRenderTarget
  private pyramid: WebGLRenderTarget[]
  private bloom: Mesh<import('three').BufferGeometry, ShaderMaterial>
  private final: Mesh
  private wet = { value: 0 }
  private iris = { value: 1 }
  private shadow = 0

  constructor(renderer: WebGLRenderer, world: World, hdr: boolean) {
    this.renderer = renderer
    this.world = world
    const type = hdr ? HalfFloatType : UnsignedByteType
    this.frame = new WebGLRenderTarget(1, 1, { type, depthBuffer: true, samples: 4 })
    this.pyramid = Array.from(
      { length: 5 },
      () => new WebGLRenderTarget(1, 1, { type, depthBuffer: false }),
    )
    this.bloom = fullScreen(blur, {
      source: { value: null },
      size: { value: new Vector2() },
      cut: { value: 0 },
    })
    this.final = fullScreen(film, {
      ...world,
      frame: { value: this.frame.texture },
      tight: { value: this.pyramid[1].texture },
      broad: { value: this.pyramid[3].texture },
      halo: { value: this.pyramid[4].texture },
      uIris: this.iris,
      uWet: this.wet,
    })
  }
  resize(w: number, h: number) {
    this.world.uSize.value.set(w, h)
    this.renderer.setSize(w, h, false)
    this.frame.setSize(w, h)
    for (const dest of this.pyramid) {
      w = Math.max(1, Math.round(w * 0.5))
      h = Math.max(1, Math.round(h * 0.5))
      dest.setSize(w, h)
    }
  }
  render(scene: Scene, camera: PerspectiveCamera, dt: number) {
    const { renderer, world } = this
    const flash = world.uFlash.value
    this.shadow = Math.max(flash, this.shadow * Math.exp(-dt * 2.32))
    this.iris.value = 1 / (1 + 0.265 * this.shadow)
    const sunny = world.uSunny.value
    this.wet.value =
      Math.max(world.uAxis.value.w * (1 - sunny), this.wet.value * Math.exp(-dt * (0.65 + sunny * 3.5))) *
      (1 - sunny * 0.95)
    renderer.setRenderTarget(this.frame)
    renderer.render(scene, camera)
    const uniforms = this.bloom.material.uniforms
    let from = this.frame
    for (const dest of this.pyramid) {
      uniforms.size.value.set(from.width, from.height)
      uniforms.cut.value = from === this.frame ? 1 : 0
      uniforms.source.value = from.texture
      renderer.setRenderTarget(dest)
      renderer.render(this.bloom, clipCamera)
      from = dest
    }
    renderer.setRenderTarget(null)
    renderer.render(this.final, clipCamera)
  }
}
