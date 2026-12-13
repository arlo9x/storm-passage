import { fittings } from './details.ts'
import { hullShadows } from './shadows.ts'
import shadows from './shadow.glsl?raw'
import {
  BufferGeometry,
  Euler,
  Group,
  Matrix3,
  Mesh,
  Quaternion,
  ShaderMaterial,
  Vector3,
  type WebGLRenderer,
} from 'three'
import type { Vessel } from '../simulation/vessel.ts'
import type { World } from '../render/world.ts'
import type { Sea } from '../ocean/spectrum.ts'
import common from '../render/common.glsl?raw'
import finish from './finish.glsl?raw'
import { Yard } from './yard.ts'
import { hull } from './hull.ts'
import { cabin, rigging, rotatingRadar, wiperBlade } from './cabin.ts'
import { PART_IDS, type PartId, type ShipDamageSystem } from './damage.ts'
import { randomStream } from '../simulation/math.ts'

const BOAT_VERTEX = `
  uniform mat3 toHull;
  uniform vec3 uHull;
  uniform float uPartDamage, uDetached;
  uniform vec3 uHitLocal;
  attribute vec3 albedo, surface;
  varying vec3 vTint, vFinish, vNormal, vWorld, vLocal, vAxis;
  void main() {
    vTint = albedo;
    vFinish = surface;
    vec3 p = position;
    vec3 n = normal;
    // Physical vertex crumpling and buckling around the impact/strike location.
    if (uPartDamage > .005) {
      vec3 delta = p - uHitLocal;
      float d = length(delta);
      float zone = exp(-d * d * .42) * uPartDamage;
      float buckle = sin(p.x * 6.3 + p.z * 5.1) * cos(p.y * 7.2 - p.z * 4.4);
      vec3 inward = -normalize(p + vec3(0., -.8, 0.) + .001);
      p += inward * zone * .38 + vec3(buckle * .16, -abs(buckle) * .14, buckle * .14) * zone;
      n = normalize(n + vec3(buckle * .55, .28 * zone, -buckle * .45) * zone);
    }
    vNormal = mat3(modelMatrix) * n;
    vWorld = (modelMatrix * vec4(p, 1.)).xyz;
    vLocal = mix(toHull * (vWorld - uHull), p, uDetached);
    vAxis = mix(toHull * vNormal, n, uDetached);
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.);
  }`

interface DebrisPiece {
  mesh: Group
  velocity: Vector3
  angularVel: Vector3
  age: number
  splashed: boolean
  pivotLocal: Vector3
}

export function makeBoat(world: World) {
  // Separate Yards for the core watertight keel + 6 individually destructible & detachable parts!
  const coreYard = new Yard()
  const partYards: Record<PartId, Yard> = {
    mast: new Yard(),
    cabin: new Yard(),
    bow: new Yard(),
    portHull: new Yard(),
    stbdHull: new Yard(),
    stern: new Yard(),
  }

  // Build shadow geometry (full assembled hull for shadow maps).
  const shadowYard = new Yard()
  hull(shadowYard)
  cabin(shadowYard)
  fittings(shadowYard)
  rigging(shadowYard)
  const fullGeo = shadowYard.finish()
  const lighting = hullShadows(fullGeo)

  // Route procedural hull & deck components into their corresponding modular part Yards.
  const router = new Yard()
  router.classifier = (cx, cy, cz) => {
    if (cy < 0.72) return coreYard // Keep watertight keel & under-waterline shell in coreHull.
    if (cz < -3.05) return partYards.bow
    if (cz > 3.45) return partYards.stern
    if (cx < -0.55) return partYards.portHull
    if (cx > 0.55) return partYards.stbdHull
    return coreYard
  }
  hull(router)

  router.classifier = (cx, _cy, cz) => {
    if (cz < -3.0) return partYards.bow
    if (cz > 2.35) return partYards.stern
    if (cx < -0.55) return partYards.portHull
    if (cx > 0.55) return partYards.stbdHull
    return partYards.cabin
  }
  fittings(router)

  // Cabin & Rigging map 1-to-1 to their dedicated modular parts.
  cabin(partYards.cabin)
  rigging(partYards.mast)

  const toHull = new Matrix3()
  const makePartMaterial = () =>
    new ShaderMaterial({
      uniforms: {
        ...world,
        ...lighting.uniforms,
        toHull: { value: toHull },
        uPartDamage: { value: 0 },
        uDetached: { value: 0 },
        uHitLocal: { value: new Vector3() },
        uFireGlow: { value: 0 },
      },
      vertexShader: BOAT_VERTEX,
      fragmentShader: common + shadows + finish,
    })

  const group = new Group()
  const debrisGroup = new Group()
  const coreMat = makePartMaterial()
  const coreMesh = new Mesh(coreYard.finish(), coreMat)
  group.add(coreMesh)

  const partGroups = {} as Record<PartId, Group>
  const partGeometries = {} as Record<PartId, BufferGeometry>
  const partMaterials = {} as Record<PartId, ShaderMaterial>

  for (const id of PART_IDS) {
    const geo = partYards[id].finish()
    const mat = makePartMaterial()
    const sub = new Group()
    sub.add(new Mesh(geo, mat))
    partGeometries[id] = geo
    partMaterials[id] = mat
    partGroups[id] = sub
    group.add(sub)
  }

  // Rotating radar is mounted on the mast and breaks off with the mast.
  const radar = new Mesh(rotatingRadar(), partMaterials.mast)
  radar.position.set(0, 6.98, 1.054)
  partGroups.mast.add(radar)

  // Windshield wipers are mounted on the cabin and break off with the cabin.
  const blade = wiperBlade()
  const wipers = [-0.882, 0, 0.882].map((x) => {
    const wiper = new Mesh(blade, partMaterials.cabin)
    wiper.position.set(x, 2.762, -3.329)
    partGroups.cabin.add(wiper)
    return wiper
  })

  const debris: DebrisPiece[] = []
  const rand = randomStream(1337)
  const tmpEuler = new Euler()
  const tmpQuat = new Quaternion()

  function detachPart(id: PartId, vessel: Vessel, damage: ShipDamageSystem) {
    const pg = partGroups[id]
    if (!pg.visible) return
    pg.visible = false

    // Spawn a real 3D physical clone of the destroyed ship part centered around its local pivot!
    const state = damage.parts[id]
    const pivot = state.localCenter.clone()
    const cloneGroup = new Group()
    const mat = partMaterials[id].clone()
    mat.uniforms.uPartDamage.value = 1
    mat.uniforms.uDetached.value = 1
    mat.uniforms.uFireGlow.value = 1.2
    mat.uniforms.uHitLocal.value.copy(state.hitLocal)
    // Re-share world & shadow uniforms references
    for (const key of Object.keys(world)) mat.uniforms[key] = (world as Record<string, unknown>)[key] as { value: unknown }
    for (const key of Object.keys(lighting.uniforms))
      mat.uniforms[key] = (lighting.uniforms as Record<string, unknown>)[key] as { value: unknown }
    mat.uniforms.toHull = { value: toHull }

    const mesh = new Mesh(partGeometries[id], mat)
    mesh.position.copy(pivot).negate()
    cloneGroup.add(mesh)

    if (id === 'mast') {
      const rMesh = new Mesh(radar.geometry, mat)
      rMesh.position.copy(radar.position).sub(pivot)
      rMesh.rotation.copy(radar.rotation)
      cloneGroup.add(rMesh)
    }

    // Place in world space at the exact location of the part on the ship.
    const worldPivot = vessel.local(new Vector3(), pivot.x, pivot.y, pivot.z)
    cloneGroup.position.copy(worldPivot)
    cloneGroup.quaternion.copy(vessel.attitude)

    // Blast velocity: inherit vessel velocity + outward explosion kick away from centerline.
    const outDir = new Vector3(
      pivot.x === 0 ? (rand() - 0.5) * 2.2 : Math.sign(pivot.x) * (1.2 + rand() * 0.9),
      1.1 + rand() * 1.1,
      pivot.z * 0.18 + (rand() - 0.5) * 1.2,
    )
      .normalize()
      .applyQuaternion(vessel.attitude)
    const blastSpeed = 7.5 + rand() * 7.5
    const velocity = vessel.course.clone().addScaledVector(outDir, blastSpeed)
    velocity.y += vessel.heaveVelocity + 4.5 + rand() * 5.5

    const angularVel = new Vector3(
      (rand() - 0.5) * 4.5,
      (rand() - 0.5) * 4.5,
      (rand() - 0.5) * 4.5,
    )

    debrisGroup.add(cloneGroup)
    debris.push({
      mesh: cloneGroup,
      velocity,
      angularVel,
      age: 0,
      splashed: false,
      pivotLocal: pivot,
    })
  }

  function clearDebris() {
    for (const piece of debris) {
      debrisGroup.remove(piece.mesh)
    }
    debris.length = 0
  }

  function reset() {
    clearDebris()
    coreMat.uniforms.uPartDamage.value = 0
    coreMat.uniforms.uFireGlow.value = 0
    for (const id of PART_IDS) {
      partGroups[id].visible = true
      partMaterials[id].uniforms.uPartDamage.value = 0
      partMaterials[id].uniforms.uFireGlow.value = 0
    }
  }

  function updateDebris(dt: number, sea: Sea, onSplash?: (pos: Vector3, speed: number) => void) {
    for (let i = debris.length - 1; i >= 0; i--) {
      const p = debris[i]
      p.age += dt
      const waterY = sea.height(p.mesh.position.x, p.mesh.position.z)
      if (p.mesh.position.y > waterY) {
        p.velocity.y -= 9.81 * dt
        p.velocity.x *= Math.exp(-0.25 * dt)
        p.velocity.z *= Math.exp(-0.25 * dt)
      } else {
        if (!p.splashed) {
          p.splashed = true
          onSplash?.(p.mesh.position, Math.abs(p.velocity.y))
        }
        // Heavy water drag and gradual sinking after splashdown.
        p.velocity.multiplyScalar(Math.exp(-3.4 * dt))
        p.velocity.y -= 1.35 * dt
        p.angularVel.multiplyScalar(Math.exp(-2.8 * dt))
      }
      p.mesh.position.addScaledVector(p.velocity, dt)
      tmpEuler.set(p.angularVel.x * dt, p.angularVel.y * dt, p.angularVel.z * dt)
      tmpQuat.setFromEuler(tmpEuler)
      p.mesh.quaternion.premultiply(tmpQuat)

      if (p.age > 16 || p.mesh.position.y < waterY - 14) {
        debrisGroup.remove(p.mesh)
        debris.splice(i, 1)
      }
    }
  }

  return {
    group,
    debrisGroup,
    detachPart,
    updateDebris,
    reset,
    update(vessel: Vessel, damage: ShipDamageSystem, t: number, renderer: WebGLRenderer) {
      lighting.render(renderer, world, vessel)
      group.position.copy(vessel.position)
      group.quaternion.copy(vessel.attitude)
      group.updateMatrix()
      toHull.setFromMatrix4(group.matrix).transpose()

      // Sync core hull wear & each modular part's visual damage, deformation, and ember glow.
      coreMat.uniforms.uPartDamage.value = (1 - damage.integrity) * 0.65
      coreMat.uniforms.uFireGlow.value = damage.isTotallyDestroyed ? 1.5 : 0

      for (const id of PART_IDS) {
        const st = damage.parts[id]
        partGroups[id].visible = !st.detached
        const mat = partMaterials[id]
        mat.uniforms.uPartDamage.value = st.damage
        mat.uniforms.uHitLocal.value.copy(st.hitLocal)
        mat.uniforms.uFireGlow.value = st.onFire ? st.fireIntensity : 0
      }

      if (!damage.parts.mast.detached) {
        radar.rotation.y = t * (1.65 * (1 - damage.parts.mast.damage * 0.7))
      }
      if (!damage.parts.cabin.detached) {
        for (const wiper of wipers) {
          wiper.rotation.z = 0.383 * Math.cos(t * 4.24 + wiper.position.x * 0.18)
        }
      }
    },
  }
}
