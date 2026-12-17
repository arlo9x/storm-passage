import {
  BufferGeometry,
  Color,
  DoubleSide,
  Euler,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  Quaternion,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
} from 'three'
import { clamp, damp, smooth, TAU } from '../simulation/math.ts'
import {
  MONSTER_BOIL_END,
  MONSTER_CHOMP_IMPACT,
  MONSTER_CHOMP_START,
  MONSTER_EMERGE_PEAK,
  MONSTER_SUBMERGE_END,
  MONSTER_SUBMERGE_START,
} from '../simulation/voyage.ts'
import type { World } from '../render/world.ts'
import common from '../render/common.glsl?raw'

export type MonsterStage = 'dormant' | 'lurking' | 'boil' | 'emerge' | 'chomp' | 'submerge' | 'gone'

export interface MonsterUpdateResult {
  stage: MonsterStage
  justBreached: boolean
  justChomped: boolean
  justSubmerged: boolean
  shipClamped: boolean
  shipHidden: boolean
  shipLiftY: number
  shipPitchTarget: number
  shipRollTarget: number
  shipClampPos: Vector3
  shipClampQuat: Quaternion
  boilX: number
  boilZ: number
  boilRadius: number
  boilIntensity: number
}

interface RawMeshData {
  positions: number[]
  normals?: number[]
  colors: number[]
  mats: number[] // x: roughness, y: emissive, z: kind (0=shark hide, 1=white shark teeth/bone, 2=crimson gums/mouth, 3=predator eye, 4=bioluminescent gill/vein)
  indices: number[]
}

function finalizeGeometry(parts: RawMeshData[]): BufferGeometry {
  const positions: number[] = []
  const colors: number[] = []
  const mats: number[] = []
  const indices: number[] = []

  for (const p of parts) {
    const base = positions.length / 3
    for (let i = 0; i < p.positions.length; i++) positions.push(p.positions[i])
    for (let i = 0; i < p.colors.length; i++) colors.push(p.colors[i])
    for (let i = 0; i < p.mats.length; i++) mats.push(p.mats[i])
    for (let i = 0; i < p.indices.length; i++) indices.push(base + p.indices[i])
  }

  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geo.setAttribute('aColor', new Float32BufferAttribute(colors, 3))
  geo.setAttribute('aMat', new Float32BufferAttribute(mats, 3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

function fromBufferGeo(
  src: BufferGeometry,
  hexColor: number,
  roughness: number,
  emissive: number,
  kind: number,
  matrix?: Matrix4,
): RawMeshData {
  const g = src.clone()
  if (matrix) g.applyMatrix4(matrix)
  const pos = g.getAttribute('position')
  const col = new Color(hexColor)
  const positions: number[] = []
  const colors: number[] = []
  const mats: number[] = []
  const indices: number[] = []

  for (let i = 0; i < pos.count; i++) {
    positions.push(pos.getX(i), pos.getY(i), pos.getZ(i))
    colors.push(col.r, col.g, col.b)
    mats.push(roughness, emissive, kind)
  }
  const idx = g.getIndex()
  if (idx) {
    for (let i = 0; i < idx.count; i++) indices.push(idx.getX(i))
  } else {
    for (let i = 0; i < pos.count; i++) indices.push(i)
  }
  g.dispose()
  return { positions, colors, mats, indices }
}

function mtx(
  px: number,
  py: number,
  pz: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1,
): Matrix4 {
  const m = new Matrix4()
  const q = new Quaternion().setFromEuler(new Euler(rx, ry, rz, 'YXZ'))
  m.compose(new Vector3(px, py, pz), q, new Vector3(sx, sy, sz))
  return m
}

// Smooth color lerp helper for authentic Great White / Megalodon countershading!
function mixHex(aHex: number, bHex: number, t: number, out: Color): Color {
  const ca = new Color(aHex)
  const cb = new Color(bHex)
  return out.copy(ca).lerp(cb, clamp(t, 0, 1))
}

// Build a wide, flat-bladed, razor-sharp TRIANGULAR serrated Megalodon shark tooth pointing along +Y!
function makeSharkTooth(width: number, length: number, thickness: number, curveZ: number): BufferGeometry {
  const geo = new BufferGeometry()
  const rings = 5
  const segs = 8
  const positions: number[] = []
  const indices: number[] = []

  for (let r = 0; r <= rings; r++) {
    const u = r / rings // 0 = gum root, 1 = needle-sharp tip
    const y = u * length
    // Iconic wide triangular Megalodon blade profile with subtle serration notches
    const serrate = u > 0.12 && u < 0.92 ? 1 + ((r % 2) * 0.08 - 0.04) : 1
    const hw = width * 0.5 * Math.pow(1 - u, 0.88) * serrate
    const ht = thickness * 0.5 * Math.pow(1 - u, 0.82)
    const bend = u * u * curveZ

    for (let s = 0; s <= segs; s++) {
      const a = (s / segs) * TAU
      // Sharpen the +/-X blade edges into a true flat-edged triangular blade!
      const ca = Math.cos(a)
      const sa = Math.sin(a)
      const x = Math.sign(ca) * Math.pow(Math.abs(ca), 0.72) * hw
      const z = sa * ht + bend
      positions.push(x, y, z)
    }
  }

  const stride = segs + 1
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const a = r * stride + s
      const b = a + 1
      const c = a + stride
      const d = c + 1
      indices.push(a, c, b, b, c, d)
    }
  }
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

// Build a sleek hydrodynamic swept shark fin (hydrofoil airfoil cross-section!)
// Extends outward along +X (span) from x = 0 to x = span, sweeping back along -Y (downward along body)
// or customized via matrix. Thick rounded leading edge, razor trailing edge, authentic battle-scar notch!
function buildSharkFin(opts: {
  span: number
  baseChord: number
  tipChord: number
  sweepY: number
  sweepZ: number
  thickness: number
  dorsalColor: number
  ventralColor: number
  scarNotch?: boolean
  glowEdge?: boolean
}): RawMeshData {
  const {
    span,
    baseChord,
    tipChord,
    sweepY,
    sweepZ,
    thickness,
    dorsalColor,
    ventralColor,
    scarNotch = true,
    glowEdge = false,
  } = opts
  const spanSegs = 12
  const profSegs = 12
  const positions: number[] = []
  const colors: number[] = []
  const mats: number[] = []
  const indices: number[] = []
  const col = new Color()
  const cDorsal = new Color(dorsalColor)
  const cVentral = new Color(ventralColor)
  const cGlow = new Color(0x36f2e8)

  for (let i = 0; i <= spanSegs; i++) {
    const u = i / spanSegs // 0 = fin root, 1 = swept tip
    const x = u * span
    // Crescent shark-fin sweep & taper
    const chord = (baseChord * (1 - u) + tipChord * u) * (1 - 0.14 * Math.sin(u * Math.PI))
    // Battle-scar notch bitten out of trailing edge around u = 0.55!
    const notch = scarNotch ? 1 - 0.24 * Math.exp(-Math.pow((u - 0.55) / 0.11, 2)) : 1
    const effChord = chord * notch
    const leadY = sweepY * Math.pow(u, 1.35)
    const curveZ = sweepZ * Math.sin(u * Math.PI * 0.72)
    const thick = thickness * Math.pow(1 - u * 0.88, 0.85)

    for (let j = 0; j <= profSegs; j++) {
      const a = (j / profSegs) * TAU
      // Airfoil profile: a=0 is leading edge (+Y), a=PI is razor trailing edge (-Y)
      const tChord = 0.5 - 0.5 * Math.cos(a) // 0 at leading edge, 1 at trailing edge
      const y = leadY - tChord * effChord
      // Teardrop airfoil thickness envelope
      const foil = Math.sin(a) * Math.pow(1 - tChord * 0.75, 0.65)
      const z = curveZ + foil * thick

      positions.push(x, y, z)
      const isVentral = Math.sin(a) > 0
      col.copy(isVentral ? cVentral : cDorsal)
      let emis = 0
      let kind = 0
      if (glowEdge && tChord < 0.14 && u > 0.15 && u < 0.92) {
        col.lerp(cGlow, 0.75)
        emis = 1.65
        kind = 4
      }
      colors.push(col.r, col.g, col.b)
      mats.push(0.2, emis, kind)
    }
  }

  const stride = profSegs + 1
  for (let i = 0; i < spanSegs; i++) {
    for (let j = 0; j < profSegs; j++) {
      const a = i * stride + j
      const b = a + 1
      const c = a + stride
      const d = c + 1
      indices.push(a, b, c, b, d, c)
    }
  }
  return { positions, colors, mats, indices }
}

// Build a sharp bone horn / armored crest spur along +Y with curved blade profile
function makeBoneSpur(radius: number, length: number, curveZ: number): BufferGeometry {
  return makeSharkTooth(radius * 2, length, radius * 1.4, curveZ)
}

// === 1. SLEEK COLOSSAL SHARK TORSO, 5 GLOWING GILL SLITS & HUGE DORSAL FIN ===
function buildSharkTorso(compact: boolean): BufferGeometry {
  const parts: RawMeshData[] = []
  const dorsalSlate = 0x263e50
  const flankSteel = 0x4b687d
  const bellyWhite = 0xdce6ee
  const darkArmor = 0x162530

  // Smooth lofted hydrodynamic Megalodon torso from y = +2.5 down to y = -64
  const rings = compact ? 16 : 22
  const segs = compact ? 18 : 26
  const positions: number[] = []
  const colors: number[] = []
  const mats: number[] = []
  const indices: number[] = []
  const cTmp = new Color()

  for (let r = 0; r <= rings; r++) {
    const u = r / rings // 0 = muscular neck/jaw base (+2.5), 1 = deep underwater torso (-64)
    const y = 2.5 - u * 66.5
    // Thick muscular shark shoulder girth peaking around u = 0.25..0.55, subtly arching forward
    const girth = 1 + 0.24 * Math.sin(u * Math.PI * 0.95) - 0.12 * u * u
    const radX = 11.4 * girth
    const radZ = 10.6 * girth
    const archZ = -Math.sin(u * Math.PI * 0.72) * 5.5

    for (let s = 0; s <= segs; s++) {
      const a = (s / segs) * TAU // a=0 -> +Z (belly), a=PI/2 -> +X (right flank), a=PI -> -Z (dorsal back)
      const sa = Math.sin(a)
      const ca = Math.cos(a)
      // Slightly keel-shaped dorsal spine (-Z) & broad muscular pale belly (+Z)
      const dorsalKeel = ca < 0 ? 1 + 0.14 * Math.pow(-ca, 3) : 1
      const flankRipple =
        Math.abs(sa) > 0.72 && u > 0.06 && u < 0.36
          ? -0.35 * Math.pow(Math.max(0, Math.sin((u - 0.06) * 52)), 4)
          : 0
      const x = sa * (radX + flankRipple)
      const z = archZ + ca * radZ * dorsalKeel

      positions.push(x, y, z)

      // Authentic Great White / Megalodon countershading:
      // Bright ghost-white shark belly (+Z), sharp jagged countershading boundary on flanks, dark steel-blue back (-Z)!
      const zigZag = Math.sin(u * 26 + sa * 5) * 0.08
      const bellyBlend = smooth(-0.18 + zigZag, 0.28 + zigZag, ca)
      const dorsalBlend = smooth(0.35, 0.92, -ca)
      mixHex(flankSteel, bellyWhite, bellyBlend, cTmp)
      if (dorsalBlend > 0.01) cTmp.lerp(new Color(dorsalSlate), dorsalBlend)

      // Subtle glowing abyssal bioluminescent battle-scar veins along upper flanks!
      const scarWave = Math.sin(y * 0.38 + sa * 4.2) * Math.cos(y * 0.21 - ca * 3.1)
      const isVein = u > 0.05 && u < 0.55 && Math.abs(sa) > 0.45 && ca < 0.15 && scarWave > 0.87
      if (isVein) {
        cTmp.setHex(0x28eee4)
        colors.push(cTmp.r, cTmp.g, cTmp.b)
        mats.push(0.14, 1.85, 4)
      } else {
        colors.push(cTmp.r, cTmp.g, cTmp.b)
        mats.push(0.24, 0, 0)
      }
    }
  }

  const stride = segs + 1
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const a = r * stride + s
      const b = a + 1
      const c = a + stride
      const d = c + 1
      indices.push(a, c, b, b, c, d)
    }
  }
  parts.push({ positions, colors, mats, indices })

  // 5 UNMISTAKABLE CURVED SHARK GILL SLITS ON EACH FLANK (±X)!
  // Dark crimson recessed slashes rimmed with glowing abyssal cyan-teal bio-rakers!
  for (const sx of [-1, 1]) {
    for (let g = 0; g < 5; g++) {
      const gy = -3.8 - g * 3.1
      const gz = -1.6 - g * 0.42
      const gx = sx * (11.55 + g * 0.28)
      const gillLen = 5.4 - g * 0.32
      // Dark crimson inner gill slash
      parts.push(
        fromBufferGeo(
          new SphereGeometry(1, 8, 6),
          0x5c0c14,
          0.16,
          0.45,
          2,
          mtx(gx, gy, gz, 0.18, 0, sx * 0.12, 0.55, 0.72, gillLen * 0.5),
        ),
      )
      // Glowing bioluminescent gill-arch trim right behind the dark slash so all 5 shark gills POP clearly!
      parts.push(
        fromBufferGeo(
          new SphereGeometry(1, 8, 6),
          0x2cf0e6,
          0.12,
          2.2,
          4,
          mtx(gx + sx * 0.28, gy - 0.35, gz - 0.18, 0.18, 0, sx * 0.12, 0.26, 0.34, gillLen * 0.46),
        ),
      )
    }
  }

  // COLOSSAL SWEPT SHARK DORSAL FIN jutting ~15m backward off the upper spine (-Z)!
  const dorsalFinRaw = buildSharkFin({
    span: 15.5,
    baseChord: 17.5,
    tipChord: 2.2,
    sweepY: -10.5,
    sweepZ: 0.4,
    thickness: 1.9,
    dorsalColor: dorsalSlate,
    ventralColor: flankSteel,
    scarNotch: true,
    glowEdge: true,
  })
  // Rotate fin so +X (fin span) points toward -Z (straight out the shark's back!), leading edge at +Y!
  const finGeo = finalizeGeometry([dorsalFinRaw])
  const finRot = mtx(0, -10.5, -10.2, 0, Math.PI * 0.5, 0)
  // Re-extract transformed fin with its per-vertex colors & mats intact
  finGeo.applyMatrix4(finRot)
  const fPos = finGeo.getAttribute('position')
  const fCol = finGeo.getAttribute('aColor')
  const fMat = finGeo.getAttribute('aMat')
  const fIdx = finGeo.getIndex()!
  parts.push({
    positions: Array.from(fPos.array),
    colors: Array.from(fCol.array),
    mats: Array.from(fMat.array),
    indices: Array.from(fIdx.array),
  })
  finGeo.dispose()

  // Creative Abyssal Monster Dorsal Bone Spines climbing the shark's upper spine toward the dorsal fin!
  for (let i = 0; i < 6; i++) {
    const sy = -1.5 - i * 4.8
    const sz = -10.8 - Math.sin((i / 5) * Math.PI) * 2.2
    const len = 4.6 + (i % 2) * 1.4
    parts.push(
      fromBufferGeo(
        makeBoneSpur(0.95, len, -1.6),
        darkArmor,
        0.22,
        0,
        0,
        mtx(0, sy, sz, -1.28, 0, 0),
      ),
    )
  }

  // Deep cavernous glowing crimson throat pit directly between the jaws!
  parts.push(
    fromBufferGeo(
      new SphereGeometry(8.2, 14, 10),
      0xb81a24,
      0.14,
      1.65,
      2,
      mtx(0, -0.5, 0.2, 0, 0, 0, 1.04, 0.72, 0.92),
    ),
  )

  return finalizeGeometry(parts)
}

// === 2. ICONIC POINTED MEGALODON SHARK UPPER HEAD, FIERCE EYES & SERRATED TRIANGULAR TEETH ===
function buildSharkUpperJaw(compact: boolean): BufferGeometry {
  const parts: RawMeshData[] = []
  const dorsalSlate = 0x2a4356
  const flankSteel = 0x56748a
  const snoutPale = 0xd6e1ea
  const armorDark = 0x1a2d3a
  const gumCrimson = 0x8f1924
  const palateDeep = 0x520b13
  const toothIvory = 0xf5efe0
  const toothInner = 0xdfd4bc

  // Smooth lofted POINTED SHARK SNOUT vault!
  // Cross-section is an open horseshoe arch from left jaw rim (-X) over dorsal skull (-Z) to right jaw rim (+X),
  // tapering cleanly to a sharp conical Great White / Megalodon shark nose at y = +25.5m!
  const rings = compact ? 11 : 15
  const arcSegs = compact ? 14 : 20
  const positions: number[] = []
  const colors: number[] = []
  const mats: number[] = []
  const indices: number[] = []
  const cTmp = new Color()

  for (let r = 0; r <= rings; r++) {
    const u = r / rings // 0 = jaw hinge, 1 = sharp pointed shark snout tip (+25.8m!)
    const y = u * 25.8
    // Authentic Megalodon head profile: broad cheek-jaws tapering crisply to a conical nose!
    const halfW = 11.6 * Math.pow(1 - u * 0.93, 0.62)
    // Slight aggressive upward shark snout curve
    const ridgeDepth = 10.8 * Math.pow(1 - u * 0.88, 0.58)
    const noseLiftZ = -1.2 - Math.sin(u * Math.PI * 0.85) * 1.4 + u * 2.2

    for (let s = 0; s <= arcSegs; s++) {
      // v = 0 -> left gum rim, 0.5 -> dorsal nose ridge, 1 -> right gum rim
      const v = s / arcSegs
      const ang = (v - 0.5) * Math.PI // -PI/2 .. +PI/2
      const sx = Math.sin(ang)
      const cz = Math.cos(ang) // 1 at top of skull (-Z), 0 at jaw rims

      // Subtle brow ridge flare around u = 0.42..0.62
      const browFlare =
        Math.abs(sx) > 0.58 ? 1 + 0.14 * Math.exp(-Math.pow((u - 0.48) / 0.14, 2)) : 1
      const x = sx * halfW * browFlare
      const z = noseLiftZ - cz * ridgeDepth

      positions.push(x, y, z)

      // Countershading on shark head: dark steel-blue crown, brighter silver-blue cheeks,
      // pale ghost-white underside/rim right above the teeth!
      const cheekPale = smooth(0.42, 0.06, cz)
      mixHex(dorsalSlate, flankSteel, smooth(0.85, 0.25, cz), cTmp)
      cTmp.lerp(new Color(snoutPale), cheekPale * 0.88)
      colors.push(cTmp.r, cTmp.g, cTmp.b)
      mats.push(0.2, 0, 0)
    }
  }

  const stride = arcSegs + 1
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < arcSegs; s++) {
      const a = r * stride + s
      const b = a + 1
      const c = a + stride
      const d = c + 1
      indices.push(a, b, c, b, d, c)
    }
  }
  parts.push({ positions, colors, mats, indices })

  // Underside pale conical snout cap & inner crimson palate roof (closes the hollow mouth cleanly!)
  const palPos: number[] = []
  const palCol: number[] = []
  const palMat: number[] = []
  const palIdx: number[] = []
  for (let r = 0; r <= rings; r++) {
    const u = r / rings
    const y = u * 25.4
    const halfW = 10.9 * Math.pow(1 - u * 0.93, 0.62)
    const rimZ = -1.2 - Math.sin(u * Math.PI * 0.85) * 1.4 + u * 2.2
    const vaultZ = rimZ - 3.6 * Math.sin(u * Math.PI * 0.9) * (1 - u * 0.55)
    for (let s = 0; s <= 10; s++) {
      const v = s / 10
      const ang = (v - 0.5) * Math.PI
      const x = Math.sin(ang) * halfW
      const z = rimZ + (vaultZ - rimZ) * Math.cos(ang)
      palPos.push(x, y, z)
      // Pale white snout underside in front of the teeth (u > 0.78), vivid crimson gums & dark palate inside!
      const isSnoutUnder = u > 0.8
      if (isSnoutUnder) {
        cTmp.setHex(snoutPale)
        palCol.push(cTmp.r, cTmp.g, cTmp.b)
        palMat.push(0.22, 0, 0)
      } else {
        const gumEdge = smooth(0.35, 0.95, Math.abs(Math.sin(ang)))
        mixHex(palateDeep, gumCrimson, gumEdge, cTmp)
        palCol.push(cTmp.r, cTmp.g, cTmp.b)
        palMat.push(0.14, u < 0.42 ? (0.42 - u) * 1.6 : 0.14, 2)
      }
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < 10; s++) {
      const a = r * 11 + s
      const b = a + 1
      const c = a + 11
      const d = c + 1
      palIdx.push(a, c, b, b, c, d)
    }
  }
  parts.push({ positions: palPos, colors: palCol, mats: palMat, indices: palIdx })

  // EXPOSED CRIMSON SHARK GUM ARCH + 2 TERRIFYING ROWS OF GIANT TRIANGULAR SERRATED MEGALODON TEETH!
  // Notice the teeth sit slightly inset behind the overhanging pointed shark snout (u = 0.08..0.80) —
  // THAT overhanging snout above the tooth-arc is THE unmistakable signature of a Great White / Megalodon!
  const toothPairs = compact ? 10 : 13
  for (let i = 0; i < toothPairs; i++) {
    const u = 0.09 + (i / (toothPairs - 1)) * 0.71
    const y = u * 25.0
    const halfW = 10.6 * Math.pow(1 - u * 0.9, 0.62)
    const rimZ = -1.1 - Math.sin(u * Math.PI * 0.85) * 1.2 + u * 2.1
    // Front Megalodon teeth near the snout apex are HUGE broad white triangles (~4.6m tall × 2.3m wide!)
    const sizeCurve = 0.55 + 0.58 * smooth(0.08, 0.75, u)
    const tLen = 4.4 * sizeCurve
    const tWid = 2.15 * sizeCurve

    for (const sx of [-1, 1]) {
      // Point teeth across the mouth toward +Z & slightly downward/inward
      const rx = 1.38 - u * 0.25
      const rz = sx * 0.18
      const ry = -sx * (0.28 + u * 0.42)
      parts.push(
        fromBufferGeo(
          makeSharkTooth(tWid, tLen, 0.58, 0.55),
          toothIvory,
          0.16,
          0.08,
          1,
          mtx(sx * halfW * 0.94, y, rimZ + 0.25, rx, ry, rz),
        ),
      )
      // Inner backup shark tooth row (real sharks have multiple rows!)
      if (i % 2 === 1 && u < 0.72) {
        parts.push(
          fromBufferGeo(
            makeSharkTooth(tWid * 0.74, tLen * 0.72, 0.46, 0.4),
            toothInner,
            0.2,
            0.04,
            1,
            mtx(sx * halfW * 0.78, y - 0.5, rimZ - 1.35, rx * 0.94, ry, sx * 0.24),
          ),
        )
      }
    }
  }
  // Center front Megalodon incisors right under the pointed snout!
  for (const ox of [-2.4, -0.85, 0.85, 2.4]) {
    const big = Math.abs(ox) < 1.5
    parts.push(
      fromBufferGeo(
        makeSharkTooth(big ? 2.45 : 2.1, big ? 5.2 : 4.5, 0.64, 0.65),
        toothIvory,
        0.15,
        0.09,
        1,
        mtx(ox, 20.6 - Math.abs(ox) * 0.35, -0.05, 1.46, -ox * 0.08, 0),
      ),
    )
  }

  // SHARK NOSTRILS (nares) recessed on the pale underside of the overhanging snout!
  for (const sx of [-1, 1]) {
    parts.push(
      fromBufferGeo(
        new SphereGeometry(0.68, 8, 6),
        0x0d151c,
        0.2,
        0,
        0,
        mtx(sx * 2.8, 22.4, -0.35, 0, 0, 0, 0.65, 1.25, 0.45),
      ),
    )
  }

  // FIERCE PREDATOR SHARK EYES + CREATIVE ARMORED DEMON-SHARK BROW CRESTS & CHEEK HORNS!
  for (const sx of [-1, 1]) {
    // Swept-back armored bone brow crest horn (creative monstrous Megalodon silhouette!)
    parts.push(
      fromBufferGeo(
        makeBoneSpur(1.45, 7.6, -2.2),
        armorDark,
        0.22,
        0,
        0,
        mtx(sx * 7.8, 14.2, -7.2, -1.18, sx * 0.32, -sx * 0.42),
      ),
    )
    // Secondary swept cheek-blade horn near jaw corner
    parts.push(
      fromBufferGeo(
        makeBoneSpur(1.25, 6.8, -1.8),
        armorDark,
        0.22,
        0,
        0,
        mtx(sx * 10.6, 5.2, -5.8, -1.12, sx * 0.45, -sx * 0.65),
      ),
    )
    // Glowing abyssal cheek-scar streak right beneath the brow horn
    parts.push(
      fromBufferGeo(
        new SphereGeometry(1, 8, 6),
        0x2af0e6,
        0.12,
        2.3,
        4,
        mtx(sx * 9.5, 10.4, -5.8, -0.35, 0, sx * 0.22, 0.32, 3.2, 0.36),
      ),
    )

    // Iconic deep-set glossy black-rimmed shark eye with blazing glowing fiery-amber/gold iris!
    parts.push(
      fromBufferGeo(
        new SphereGeometry(1.85, 12, 10),
        0x080c10,
        0.06,
        0,
        0,
        mtx(sx * 8.45, 13.4, -5.05, 0, 0, 0, 0.72, 1.12, 1.05),
      ),
    )
    // Glowing blazing amber-orange predator iris protruding cleanly for 3/4 & side readability!
    parts.push(
      fromBufferGeo(
        new SphereGeometry(1.45, 12, 10),
        0xff6e14,
        0.06,
        3.6,
        3,
        mtx(sx * 9.05, 13.4, -4.9, 0, 0, 0, 0.62, 1.02, 0.92),
      ),
    )
    // Sharp vertical shark slit pupil
    parts.push(
      fromBufferGeo(
        new SphereGeometry(0.95, 8, 8),
        0x040203,
        0.04,
        0,
        0,
        mtx(sx * 9.65, 13.4, -4.85, 0, 0, 0, 0.25, 1.25, 0.42),
      ),
    )
  }

  // Creative razor bone nasal crest spines along the top of the Megalodon skull (-Z)
  for (let i = 0; i < 4; i++) {
    const sy = 5.5 + i * 4.4
    const sz = -10.4 + i * 1.45
    parts.push(
      fromBufferGeo(
        makeBoneSpur(0.88 - i * 0.1, 4.4 - i * 0.45, -1.4),
        armorDark,
        0.22,
        0,
        0,
        mtx(0, sy, sz, -1.18, 0, 0),
      ),
    )
  }

  return finalizeGeometry(parts)
}

// === 3. WHITE-BELLIED MEGALODON LOWER JAW, TONGUE & TRIANGULAR SHARK TEETH ===
function buildSharkLowerJaw(compact: boolean): BufferGeometry {
  const parts: RawMeshData[] = []
  const bellyWhite = 0xdce6ee
  const chinSilver = 0xa9bcc9
  const armorDark = 0x1a2d3a
  const gumCrimson = 0x8f1924
  const tongueRed = 0x73141f
  const toothIvory = 0xf5efe0
  const toothInner = 0xdfd4bc

  // Smooth lofted pale ghost-white shark mandible (y = 0 -> +20.2m)
  const rings = compact ? 10 : 13
  const arcSegs = compact ? 14 : 18
  const positions: number[] = []
  const colors: number[] = []
  const mats: number[] = []
  const indices: number[] = []
  const cTmp = new Color()

  for (let r = 0; r <= rings; r++) {
    const u = r / rings
    const y = u * 20.2
    const halfW = 10.6 * Math.pow(1 - u * 0.86, 0.64)
    const chinDepth = 8.4 * Math.pow(1 - u * 0.82, 0.58)
    const rimZ = 1.1 + Math.sin(u * Math.PI * 0.82) * 1.1 - u * 1.2

    for (let s = 0; s <= arcSegs; s++) {
      const v = s / arcSegs
      const ang = (v - 0.5) * Math.PI
      const sx = Math.sin(ang)
      const cz = Math.cos(ang)
      const x = sx * halfW
      const z = rimZ + cz * chinDepth
      positions.push(x, y, z)
      // Bright ghost-white shark chin & throat for crystal-clear silhouette contrast!
      mixHex(chinSilver, bellyWhite, smooth(0.15, 0.72, cz), cTmp)
      colors.push(cTmp.r, cTmp.g, cTmp.b)
      mats.push(0.22, 0, 0)
    }
  }
  const stride = arcSegs + 1
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < arcSegs; s++) {
      const a = r * stride + s
      const b = a + 1
      const c = a + stride
      const d = c + 1
      indices.push(a, c, b, b, c, d)
    }
  }
  parts.push({ positions, colors, mats, indices })

  // Inner crimson floor of mouth
  const floorPos: number[] = []
  const floorCol: number[] = []
  const floorMat: number[] = []
  const floorIdx: number[] = []
  for (let r = 0; r <= rings; r++) {
    const u = r / rings
    const y = u * 19.6
    const halfW = 9.8 * Math.pow(1 - u * 0.86, 0.64)
    const rimZ = 1.1 + Math.sin(u * Math.PI * 0.82) * 1.1 - u * 1.2
    const pocketZ = rimZ + 2.8 * Math.sin(u * Math.PI * 0.9) * (1 - u * 0.45)
    for (let s = 0; s <= 10; s++) {
      const v = s / 10
      const ang = (v - 0.5) * Math.PI
      floorPos.push(Math.sin(ang) * halfW, y, rimZ + (pocketZ - rimZ) * Math.cos(ang))
      const edge = smooth(0.35, 0.95, Math.abs(Math.sin(ang)))
      mixHex(0x4b0a12, gumCrimson, edge, cTmp)
      floorCol.push(cTmp.r, cTmp.g, cTmp.b)
      floorMat.push(0.14, u < 0.45 ? (0.45 - u) * 1.4 : 0.14, 2)
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < 10; s++) {
      const a = r * 11 + s
      const b = a + 1
      const c = a + 11
      const d = c + 1
      floorIdx.push(a, b, c, b, d, c)
    }
  }
  parts.push({ positions: floorPos, colors: floorCol, mats: floorMat, indices: floorIdx })

  // Muscular dark-crimson shark tongue inside lower jaw
  for (let i = 0; i < 5; i++) {
    const u = i / 4
    parts.push(
      fromBufferGeo(
        new SphereGeometry(1, 8, 6),
        tongueRed,
        0.14,
        0.24 * (1 - u * 0.5),
        2,
        mtx(0, 3.0 + u * 11.5, 2.3 - u * 0.6, 0, 0, 0, 4.2 * (1 - u * 0.45), 2.8, 1.9 * (1 - u * 0.3)),
      ),
    )
  }

  // Matching horseshoe arc of GIANT BRIGHT-WHITE TRIANGULAR SERRATED MEGALODON TEETH!
  const toothPairs = compact ? 9 : 12
  for (let i = 0; i < toothPairs; i++) {
    const u = 0.1 + (i / (toothPairs - 1)) * 0.82
    const y = u * 19.8
    const halfW = 9.7 * Math.pow(1 - u * 0.85, 0.64)
    const rimZ = 1.0 + Math.sin(u * Math.PI * 0.82) * 1.0 - u * 1.15
    const sizeCurve = 0.52 + 0.55 * smooth(0.1, 0.85, u)
    const tLen = 4.0 * sizeCurve
    const tWid = 1.9 * sizeCurve

    for (const sx of [-1, 1]) {
      const rx = -(1.38 - u * 0.22)
      const rz = sx * 0.18
      const ry = sx * (0.28 + u * 0.38)
      parts.push(
        fromBufferGeo(
          makeSharkTooth(tWid, tLen, 0.54, -0.5),
          toothIvory,
          0.16,
          0.08,
          1,
          mtx(sx * halfW * 0.94, y, rimZ - 0.25, rx, ry, rz),
        ),
      )
      if (i % 2 === 1 && u < 0.78) {
        parts.push(
          fromBufferGeo(
            makeSharkTooth(tWid * 0.72, tLen * 0.7, 0.44, -0.35),
            toothInner,
            0.2,
            0.04,
            1,
            mtx(sx * halfW * 0.78, y - 0.4, rimZ + 1.25, rx * 0.94, ry, sx * 0.24),
          ),
        )
      }
    }
  }
  // Front chin mega-teeth!
  for (const ox of [-2.2, -0.75, 0.75, 2.2]) {
    const big = Math.abs(ox) < 1.4
    parts.push(
      fromBufferGeo(
        makeSharkTooth(big ? 2.25 : 1.9, big ? 4.8 : 4.1, 0.6, -0.6),
        toothIvory,
        0.15,
        0.09,
        1,
        mtx(ox, 19.6 - Math.abs(ox) * 0.3, 0.1, -1.46, ox * 0.08, 0),
      ),
    )
  }

  // Creative armored bone keel spurs under the shark's chin (+Z)
  for (let i = 0; i < 3; i++) {
    parts.push(
      fromBufferGeo(
        makeBoneSpur(0.85 - i * 0.12, 3.8 - i * 0.5, 1.2),
        armorDark,
        0.22,
        0,
        0,
        mtx(0, 5.2 + i * 4.5, 8.2 - i * 1.4, 1.22, 0, 0),
      ),
    )
  }

  return finalizeGeometry(parts)
}

// === 4. HIGH-CLARITY STORM-LIT SHARK MATERIAL ===
function makeMonsterMaterial(world: World): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: {
      ...world,
      uMonsterGlow: { value: 1.0 },
    },
    side: DoubleSide,
    vertexShader: `
      attribute vec3 aColor;
      attribute vec3 aMat;
      varying vec3 vColor, vNormal, vWorld, vLocal;
      varying vec3 vMat;
      void main() {
        vColor = aColor;
        vMat = aMat;
        vLocal = position;
        vNormal = normalize(mat3(modelMatrix) * normal);
        vec4 wp = modelMatrix * vec4(position, 1.);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader:
      common +
      `
      uniform float uMonsterGlow;
      varying vec3 vColor, vNormal, vWorld, vLocal;
      varying vec3 vMat;

      void main() {
        vec3 n = normalize(vNormal);
        if (!gl_FrontFacing) n = -n;
        vec3 toEye = cameraPosition - vWorld;
        float dist = length(toEye);
        vec3 view = toEye / max(.001, dist);

        float rough = vMat.x;
        float emis = vMat.y;
        float kind = vMat.z;

        // Sleek wet shark skin dermal denticle & battle-scar micro-relief
        vec3 sp = vLocal * .95;
        float grain = sin(sp.x * 5.2 + sp.y * 4.4) * cos(sp.z * 5.2 - sp.y * 3.8);
        float scar = sin(sp.y * 1.8 + sp.x * 1.3 + sin(sp.z * 1.6) * 2.);
        if (kind < .5) {
          n = normalize(n + vec3(grain * .06, grain * .05, -grain * .06));
        } else if (kind > 1.5 && kind < 2.5) {
          n = normalize(n + vec3(grain * .12, scar * .09, grain * .11));
        }

        float noV = sat(dot(n, view));
        float fresnel = .08 + .92 * fifth(1. - noV);

        // Bright moonlit storm key light + strong upward water-spray bounce so the colossal shark reads CLEARLY!
        vec3 keyDir = normalize(vec3(.42, .68, .55));
        vec3 fillDir = normalize(vec3(-.55, .28, .48));
        float ndl = sat(dot(n, keyDir));
        float ndf = sat(dot(n, fillDir));
        float hemi = n.y * .5 + .5;

        vec3 base = vColor;
        if (kind < .5) {
          // Subtle mottled shark skin variation & glistening wet waterline coat
          base *= .92 + .14 * smoothstep(-.7, .8, scar);
          float wetBand = 1. - smoothstep(-3., 24., vWorld.y);
          rough = mix(rough, .09, wetBand * .75);
        } else if (kind < 1.5) {
          // Gleaming ivory-white Megalodon teeth with bright edge sheen!
          base *= 1.06;
        }

        // High-readability storm lighting: crisp moonlit cyan-silver rim + pale water bounce!
        vec3 stormAmb = mix(vec3(.11, .19, .26), vec3(.28, .40, .52), hemi);
        vec3 rimColor = vec3(.44, .68, .86) + vec3(.08, .32, .36) * uMonsterGlow;
        vec3 halfVec = normalize(keyDir + view);
        float specPow = mix(92., 22., rough);
        float spec = pow(sat(dot(n, halfVec)), specPow) * (1.3 - rough);

        vec3 col = base * (stormAmb * 1.35 + vec3(.66, .80, .96) * ndl * 1.15 + vec3(.32, .46, .58) * ndf * .55);
        col += rimColor * fresnel * (.78 + .42 * (1. - rough));
        col += vec3(.72, .88, 1.0) * spec * (.75 + fresnel);

        // Lightning flash dramatically spotlights the giant wet shark & gleaming white teeth!
        if (uFlash > .005) {
          vec3 boltDir = normalize(uBolt - vWorld);
          float bNdl = sat(dot(n, boltDir) * .65 + .35);
          float bSpec = pow(sat(dot(n, normalize(boltDir + view))), 44.);
          col += whiteFlash * uFlash * (base * bNdl * 1.65 + vec3(1.25) * (bSpec * .95 + fresnel * .85));
        }

        // Ship searchlight & onboard fire reflecting off the shark's belly & teeth!
        float beam = searchlight(vWorld);
        if (beam > .001) {
          vec3 sDir = normalize(uSearch - vWorld);
          float sNdl = sat(dot(n, sDir));
          float sSpec = pow(sat(dot(n, normalize(sDir + view))), 36.);
          col += searchColor * beam * (base * sNdl * 1.7 + vec3(1.) * sSpec * 1.2);
        }
        if (uFirePower > .01) {
          vec3 fDelta = uFirePos - vWorld;
          float fd2 = dot(fDelta, fDelta);
          float fAtt = uFirePower * 42. / (14. + fd2);
          float fNdl = sat(dot(n, normalize(fDelta)) * .65 + .35);
          col += vec3(1.0, .44, .10) * fAtt * (base * fNdl * 1.35 + fresnel * .5);
        }

        // Emissive fierce amber shark eyes, glowing crimson throat, and pulsing bioluminescent gills!
        if (emis > .001) {
          float pulse = kind > 3.5
            ? .75 + .25 * sin(uTime * 4.2 + vLocal.y * .45)
            : (kind > 2.5 ? .92 + .08 * sin(uTime * 8.0) : .85 + .15 * sin(uTime * 4.5));
          col += vColor * emis * pulse * uMonsterGlow;
        }

        // Keep atmospheric mist lighter on the monster so its giant silhouette stays crisp & unmistakable!
        gl_FragColor = vec4(air(col, -view, dist * .36), 1.);
      }
    `,
  })
}

// Colossal Creative Shark-Monster (Abyssal Megalodon Leviathan) that stalks with a giant dorsal fin,
// erupts vertically from beneath the storm waves, opens its razor-toothed shark jaws around the ship,
// chomps it whole, and drags it into the depths!
export class SeaMonster {
  readonly group = new Group()
  private readonly rig = new Group()
  private readonly headPivot = new Group()
  private readonly upperJaw = new Group()
  private readonly lowerJaw = new Group()
  private readonly leftPecFin = new Group()
  private readonly rightPecFin = new Group()
  private readonly stalkerFin = new Group()
  private readonly material: ShaderMaterial

  stage: MonsterStage = 'dormant'
  readonly anchor = new Vector3(0, 0, -1210)
  anchorYaw = 0
  baseWaterY = 0
  private breachTriggered = false
  private chompTriggered = false
  private submergeTriggered = false
  private jawOpen = 0
  private emergenceY = -68
  private lungeTilt = 0

  private readonly clampPos = new Vector3()
  private readonly clampQuat = new Quaternion()
  private readonly tmpEuler = new Euler()
  private readonly shipLocalOffset = new Vector3(0, 10.6, 0.2)

  constructor(world: World, compact = false) {
    this.material = makeMonsterMaterial(world)

    const torsoMesh = new Mesh(buildSharkTorso(compact), this.material)
    const upperMesh = new Mesh(buildSharkUpperJaw(compact), this.material)
    const lowerMesh = new Mesh(buildSharkLowerJaw(compact), this.material)

    this.upperJaw.add(upperMesh)
    this.lowerJaw.add(lowerMesh)
    this.headPivot.add(this.upperJaw, this.lowerJaw)

    // Two colossal wing-like swept Megalodon pectoral fins (spanning ~46m tip-to-tip!)
    const pecFinRaw = buildSharkFin({
      span: 21.5,
      baseChord: 13.5,
      tipChord: 1.8,
      sweepY: -12.8,
      sweepZ: -2.2,
      thickness: 1.55,
      dorsalColor: 0x2a4356,
      ventralColor: 0xdce6ee,
      scarNotch: true,
      glowEdge: true,
    })
    const rightPecGeo = finalizeGeometry([pecFinRaw])
    const rightPecMesh = new Mesh(rightPecGeo, this.material)
    this.rightPecFin.add(rightPecMesh)
    this.rightPecFin.position.set(10.6, -15.5, 1.2)

    const leftPecMesh = new Mesh(rightPecGeo, this.material)
    leftPecMesh.scale.x = -1
    this.leftPecFin.add(leftPecMesh)
    this.leftPecFin.position.set(-10.6, -15.5, 1.2)

    this.rig.add(torsoMesh, this.headPivot, this.leftPecFin, this.rightPecFin)

    // Giant patrolling shark dorsal fin that slices visibly through the boiling waves right before the breach!
    const stalkerGeo = finalizeGeometry([
      buildSharkFin({
        span: 11.5,
        baseChord: 12.8,
        tipChord: 1.6,
        sweepY: -7.2,
        sweepZ: 0.3,
        thickness: 1.35,
        dorsalColor: 0x263e50,
        ventralColor: 0x4b687d,
        scarNotch: true,
        glowEdge: true,
      }),
    ])
    const stalkerMesh = new Mesh(stalkerGeo, this.material)
    // Rotate fin upright: span (+X) -> +Y (up out of water), leading edge (+Y) -> -Z (forward), thickness (±Z) -> ±X!
    stalkerMesh.rotation.order = 'ZYX'
    stalkerMesh.rotation.set(0, -Math.PI * 0.5, Math.PI * 0.5)
    this.stalkerFin.add(stalkerMesh)
    this.stalkerFin.visible = false

    this.group.add(this.rig, this.stalkerFin)
    this.group.visible = false
    this.reset()
  }

  reset() {
    this.stage = 'dormant'
    this.anchor.set(0, 0, -1210)
    this.anchorYaw = 0
    this.baseWaterY = 0
    this.breachTriggered = false
    this.chompTriggered = false
    this.submergeTriggered = false
    this.jawOpen = 0
    this.emergenceY = -68
    this.lungeTilt = 0
    this.group.visible = false
    this.stalkerFin.visible = false
    this.group.position.set(0, -68, -1210)
    this.group.rotation.set(0, 0, 0)
    this.rig.position.set(0, 0, 0)
    this.rig.rotation.set(0, 0, 0)
    this.headPivot.rotation.set(0, 0, 0)
    this.upperJaw.position.set(0, 0, 0)
    this.upperJaw.rotation.set(0, 0, 0)
    this.lowerJaw.position.set(0, 0, 0)
    this.lowerJaw.rotation.set(0, 0, 0)
    this.leftPecFin.rotation.set(0, 0, 0)
    this.rightPecFin.rotation.set(0, 0, 0)
  }

  triggerAmbush(shipPos: Vector3, shipHeading: number, waterY: number) {
    const fwdX = Math.sin(shipHeading)
    const fwdZ = -Math.cos(shipHeading)
    this.anchor.set(shipPos.x + fwdX * 7.5, 0, shipPos.z + fwdZ * 7.5)
    this.anchorYaw = -shipHeading
    this.baseWaterY = waterY
    this.breachTriggered = false
    this.chompTriggered = false
    this.submergeTriggered = false
    this.stage = 'boil'
    this.emergenceY = -58
    this.jawOpen = 0.08
    this.lungeTilt = 0
    this.group.visible = true
    this.stalkerFin.visible = true
    this.group.position.set(this.anchor.x, waterY, this.anchor.z)
    this.group.rotation.set(0, this.anchorYaw, 0)
  }

  update(
    t: number,
    dt: number,
    phase: 'playing' | 'monster' | 'destroyed',
    phaseTime: number,
    distanceToGoal: number,
    shipPos: Vector3,
    waterHeightAtAnchor: number,
  ): MonsterUpdateResult {
    let justBreached = false
    let justChomped = false
    let justSubmerged = false
    let shipClamped = false
    let shipHidden = false
    let shipLiftY = 0
    let shipPitchTarget = 0
    let shipRollTarget = 0
    let boilRadius = 38
    let boilIntensity = 0

    if (phase === 'playing') {
      // As the boat descends the final mega-wave (< 260m), a colossal shark dorsal fin slices across the dark horizon!
      const lurk = smooth(260, 35, distanceToGoal)
      if (lurk > 0.005) {
        this.stage = 'lurking'
        this.anchor.x = damp(this.anchor.x, shipPos.x * 0.55, 1.2, dt)
        this.anchor.z = -1212
        boilRadius = 28 + lurk * 18
        boilIntensity = lurk * 0.7
        this.group.visible = lurk > 0.15
        this.group.position.set(this.anchor.x, waterHeightAtAnchor, this.anchor.z)
        this.rig.position.y = -66
        this.stalkerFin.visible = lurk > 0.18
        // Giant dorsal fin weaving ominously across the bow!
        const swimAng = t * 1.15
        this.stalkerFin.position.set(Math.sin(swimAng) * 26, -3.5 + lurk * 4.8, Math.cos(swimAng) * 14)
        this.stalkerFin.rotation.set(0, -swimAng + Math.PI * 0.5, Math.sin(t * 2.4) * 0.08)
      } else {
        this.stage = 'dormant'
        this.group.visible = false
        this.stalkerFin.visible = false
      }

      return {
        stage: this.stage,
        justBreached,
        justChomped,
        justSubmerged,
        shipClamped,
        shipHidden,
        shipLiftY,
        shipPitchTarget,
        shipRollTarget,
        shipClampPos: this.clampPos,
        shipClampQuat: this.clampQuat,
        boilX: this.anchor.x,
        boilZ: this.anchor.z,
        boilRadius,
        boilIntensity,
      }
    }

    if (phase === 'destroyed') {
      this.group.visible = false
      this.stalkerFin.visible = false
      return {
        stage: 'dormant',
        justBreached,
        justChomped,
        justSubmerged,
        shipClamped,
        shipHidden,
        shipLiftY,
        shipPitchTarget,
        shipRollTarget,
        shipClampPos: this.clampPos,
        shipClampQuat: this.clampQuat,
        boilX: this.anchor.x,
        boilZ: this.anchor.z,
        boilRadius: 30,
        boilIntensity: 0,
      }
    }

    // === PHASE === 'monster': COLOSSAL MEGALODON SHARK FIN CHARGE -> VERTICAL BREACH -> CHOMP -> PLUNGE ===
    this.group.visible = true
    const pt = phaseTime
    this.baseWaterY = damp(this.baseWaterY, waterHeightAtAnchor, 3.0, dt)
    this.group.position.set(this.anchor.x, this.baseWaterY, this.anchor.z)
    this.group.rotation.set(0, this.anchorYaw, 0)

    let jawProtrude = 0
    let finFlare = 0

    if (pt < MONSTER_BOIL_END) {
      // BEAT 1 (0.00s - 0.36s): Fast violent surge & shark dorsal fin slicing right into the bow!
      this.stage = 'boil'
      const p = smooth(0, MONSTER_BOIL_END, pt)
      this.emergenceY = -44 + p * 22 // Rockets upward fast beneath the hull (-44 -> -22)
      this.jawOpen = 0.18 + p * 0.24
      this.lungeTilt = -0.06 * p
      boilRadius = 34 + p * 22
      boilIntensity = 0.8 + p * 1.0
      shipLiftY = p * 4.4
      shipPitchTarget = 0.24 * p
      shipRollTarget = Math.sin(pt * 15) * 0.14 * p

      this.stalkerFin.visible = p < 0.88
      const arc = p * Math.PI * 0.85
      this.stalkerFin.position.set(
        Math.cos(arc) * 18 * (1 - p * 0.6),
        (1 - smooth(0.5, 0.88, p)) * 2.5 - 1.0,
        -14 + p * 18,
      )
      this.stalkerFin.rotation.set(smooth(0.5, 0.88, p) * 0.6, -arc * 0.8, 0.08)
    } else if (pt < MONSTER_CHOMP_START) {
      // BEAT 2 (0.36s - 1.38s): EXPLOSIVE MEGALODON BREACH!
      // Rockets ~32m out of the stormy ocean right beneath the ship with jaws gaping wide!
      this.stage = 'emerge'
      this.stalkerFin.visible = false
      if (!this.breachTriggered) {
        this.breachTriggered = true
        justBreached = true
      }
      const p = clamp((pt - MONSTER_BOIL_END) / (MONSTER_EMERGE_PEAK - MONSTER_BOIL_END), 0, 1)
      const rise = 1 - Math.pow(1 - p, 2.75)
      this.emergenceY = -22 + rise * 28.6 // Jaw hinge reaches +6.6m -> snout towers +32.4m above waves!
      this.jawOpen = 0.42 + smooth(0.02, 0.72, p) * 0.29
      jawProtrude = smooth(0.28, 0.9, p) * 1.35
      finFlare = smooth(0.1, 0.85, p)
      this.lungeTilt = -0.09 + smooth(0.28, 1.0, p) * 0.22
      boilRadius = 54 + rise * 14
      boilIntensity = 1.7 - p * 0.25

      shipLiftY = 4.4 + rise * 11.4
      shipPitchTarget = 0.25 + Math.sin(p * Math.PI) * 0.3
      shipRollTarget = Math.sin(pt * 9.0) * 0.22
    } else if (pt < MONSTER_SUBMERGE_START) {
      // BEAT 3 (1.38s - 2.22s): THE CHOMP!! Giant triangular shark jaws SLAM SHUT onto the ship!
      this.stage = 'chomp'
      this.stalkerFin.visible = false
      const snapP = clamp((pt - MONSTER_CHOMP_START) / (MONSTER_CHOMP_IMPACT - MONSTER_CHOMP_START), 0, 1)
      const snapEase = snapP * snapP * (2.2 - 1.2 * snapP)
      const afterImpact = Math.max(0, pt - MONSTER_CHOMP_IMPACT)

      const shudder = afterImpact > 0 ? Math.sin(afterImpact * 38) * Math.exp(-afterImpact * 5.5) * 0.95 : 0
      this.emergenceY = 6.6 + Math.sin(snapP * Math.PI * 0.65) * 2.0 - afterImpact * 4.5 + shudder
      this.jawOpen = 0.71 * (1 - clamp(snapEase, 0, 1)) + 0.055 * clamp(snapEase, 0, 1)
      jawProtrude = 1.35 * (1 - clamp(snapEase, 0, 1))
      finFlare = 1.0 - afterImpact * 0.35
      this.lungeTilt = 0.13 + snapEase * 0.16 + shudder * 0.05

      if (!this.chompTriggered && pt >= MONSTER_CHOMP_IMPACT) {
        this.chompTriggered = true
        justChomped = true
      }

      shipClamped = pt >= MONSTER_CHOMP_IMPACT - 0.04
      shipLiftY = 15.8
      shipPitchTarget = 0.32
      shipRollTarget = 0.18
      boilRadius = 60
      boilIntensity = 1.55
    } else if (pt < MONSTER_SUBMERGE_END) {
      // BEAT 4 (2.22s - 3.55s): BREACH CRASH & PLUNGE! Giant shark arches forward & dives under with the ship!
      this.stage = 'submerge'
      this.stalkerFin.visible = false
      if (!this.submergeTriggered) {
        this.submergeTriggered = true
        justSubmerged = true
      }
      const p = clamp((pt - MONSTER_SUBMERGE_START) / (MONSTER_SUBMERGE_END - MONSTER_SUBMERGE_START), 0, 1)
      const dive = p * p * (1.85 - 0.85 * p)
      this.emergenceY = 4.08 - dive * 62
      this.jawOpen = 0.055
      finFlare = 0.78 * (1 - p * 0.65)
      this.lungeTilt = 0.3 + dive * 0.42
      shipClamped = true
      shipHidden = this.emergenceY < -19
      boilRadius = 60 - p * 14
      boilIntensity = 1.45 * (1 - p * 0.55)
    } else {
      // BEAT 5 (5.25s+): Vanished beneath the boiling dark sea as the screen fades to black!
      this.stage = 'gone'
      this.stalkerFin.visible = false
      this.emergenceY = -66
      this.group.visible = false
      shipClamped = true
      shipHidden = true
      boilRadius = 44
      boilIntensity = Math.max(0, 0.55 * Math.exp(-(pt - MONSTER_SUBMERGE_END) * 1.2))
    }

    // Apply articulated shark rig transforms!
    this.rig.position.set(0, this.emergenceY, 0)
    this.rig.rotation.set(this.lungeTilt, 0, Math.sin(t * 2.8) * 0.04)

    // Iconic predatory shark lateral head-thrash when chewing/clamping the ship!
    const headThrash =
      this.stage === 'chomp' && this.chompTriggered ? Math.sin(pt * 24) * 0.13 : 0
    this.headPivot.rotation.set(0, headThrash, Math.sin(t * 2.2) * 0.025)

    // Authentic Great White / Megalodon jaw unhinging + forward protrusion!
    this.upperJaw.position.set(0, jawProtrude * 0.85, -jawProtrude * 0.3)
    this.lowerJaw.position.set(0, jawProtrude * 0.65, jawProtrude * 0.35)
    this.upperJaw.rotation.x = -this.jawOpen
    this.lowerJaw.rotation.x = this.jawOpen

    // Sweeping animated pectoral wings flaring dramatically on breach!
    const wingBeat = Math.sin(t * 3.2) * 0.06
    this.rightPecFin.rotation.set(0.18 * finFlare, -0.22 * finFlare + wingBeat, -0.18 + 0.28 * finFlare)
    this.leftPecFin.rotation.set(0.18 * finFlare, 0.22 * finFlare - wingBeat, 0.18 - 0.28 * finFlare)

    // Keep the monster vividly illuminated during emergence & chomp!
    this.material.uniforms.uMonsterGlow.value =
      this.stage === 'emerge' || this.stage === 'chomp' ? 1.6 : 1.05

    // Compute exact world-space clamp transform for the ship locked inside the Megalodon's jaws!
    this.group.updateMatrixWorld(true)
    this.clampPos.copy(this.shipLocalOffset)
    this.headPivot.localToWorld(this.clampPos)
    this.tmpEuler.set(0.28 + this.lungeTilt * 0.85, this.anchorYaw + headThrash * 1.1, 0.22)
    this.clampQuat.setFromEuler(this.tmpEuler)

    return {
      stage: this.stage,
      justBreached,
      justChomped,
      justSubmerged,
      shipClamped,
      shipHidden,
      shipLiftY,
      shipPitchTarget,
      shipRollTarget,
      shipClampPos: this.clampPos,
      shipClampQuat: this.clampQuat,
      boilX: this.anchor.x,
      boilZ: this.anchor.z,
      boilRadius,
      boilIntensity,
    }
  }
}
