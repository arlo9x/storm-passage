import {
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  ShaderMaterial,
} from 'three'
import type { World } from '../render/world.ts'
import { randomStream } from '../simulation/math.ts'
import common from '../render/common.glsl?raw'

// Drops are distributed in a moving volume driven directly by uWind and uRainDensity.
export function rain(world: World, compact: boolean) {
  const geom = new InstancedBufferGeometry()
  const rand = randomStream(676)
  const count = compact ? 24000 : 44000
  geom.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3))
  geom.setIndex([0, 1, 2, 2, 1, 3])
  const seeds = new Float32Array(count * 4)
  for (let i = 0; i < seeds.length; i++) seeds[i] = rand()
  geom.setAttribute('seed', new InstancedBufferAttribute(seeds, 4))
  geom.instanceCount = count
  const mesh = new Mesh(
    geom,
    new ShaderMaterial({
      uniforms: world,
      transparent: true,
      depthWrite: false,
      vertexShader:
        common +
        `
      attribute vec4 seed;
      varying vec2 line;
      varying vec4 tint;
      void main(){
        float visible = smoothstep(seed.w * .72, seed.w * .72 + .22, uRainDensity);
        if (uRainDensity <= .01 || visible <= .01) {
          gl_Position = vec4(2., 2., 2., 1.);
          line = vec2(0.);
          tint = vec4(0.);
          return;
        }
        vec3 extent=vec3(54.,31.,54.);
        vec3 fall=vec3(uWind.x * (1.15 + seed.w*.35), -21. - seed.w*7.5, uWind.z * (1.1 + seed.w*.35));
        vec3 delta = seed.xyz*extent + fall*uTime - cameraPosition;
        delta.x += sin(uTime*1.3+seed.z*5.)*.65;
        vec3 center=mod(delta,extent)-extent*.5;
        vec3 world=cameraPosition+center;
        vec3 pos=mat3(viewMatrix)*center;
        vec3 vel=mat3(viewMatrix)*fall;
        float d=-pos.z;
        float duration=.0065 + seed.w*seed.w*.009;
        vec2 hat = normalize(vec2(vel.y,-vel.x)+.0001);
        vec3 p = pos + vel * (position.y*duration*.5);
        float pixel = max(.01,d)/(uSize.y*projectionMatrix[1][1]);
        float radius = max(.0021,pixel*(.95+seed.w*.7));
        p.xy+=hat*position.x*radius;
        line=position.xy;
        float alpha=smoothstep(.98,3.34,d)*(1.-smoothstep(16.,26.,length(center)))*visible;
        float lit = exp(-.64*min(length(world-uDeckL),length(world-uDeckR))) * max(uLightState.z, uLightState.w);
        float fireLit = uFirePower * exp(-.45 * length(world - uFirePos));
        tint = vec4(vec3(.36,.48,.66)*(.62+uFlash*1.28)+vec3(2.7,1.2,.3)*lit + vec3(2.8,1.1,.25)*fireLit,
          alpha*(.045+.12*seed.w*seed.w)*(.65+uStorm*.58)*min(1.5, uRainDensity));
        tint.rgb+=searchlight(world)*searchColor*5.32;
        gl_Position = projectionMatrix*vec4(p,1.);
      }`,
      fragmentShader: `
      varying vec2 line;
      varying vec4 tint;
      void main(){
        float alpha=(1.-abs(line.x))*(1.-line.y*line.y);
        gl_FragColor=vec4(tint.rgb,tint.a*alpha);
      }`,
    }),
  )
  mesh.frustumCulled = false
  mesh.renderOrder = 5
  return mesh
}
