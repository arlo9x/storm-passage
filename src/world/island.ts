import {
  AdditiveBlending,
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Euler,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  Matrix4,
  Mesh,
  OctahedronGeometry,
  Points,
  Quaternion,
  ShaderMaterial,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from 'three'
import { clamp, randomStream, smooth, TAU } from '../simulation/math.ts'
import type { World } from '../render/world.ts'
import common from '../render/common.glsl?raw'
import { ISLAND_RADIUS } from '../simulation/voyage.ts'

// Smooth deterministic 2D noise & FBM for organic geological sculpting.
function hash2(ix: number, iz: number): number {
  const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123
  return n - Math.floor(n)
}

function noise2(x: number, z: number): number {
  const ix = Math.floor(x),
    iz = Math.floor(z)
  const fx = x - ix,
    fz = z - iz
  const ux = fx * fx * (3 - 2 * fx)
  const uz = fz * fz * (3 - 2 * fz)
  const a = hash2(ix, iz)
  const b = hash2(ix + 1, iz)
  const c = hash2(ix, iz + 1)
  const d = hash2(ix + 1, iz + 1)
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz
}

function fbm(x: number, z: number): number {
  let v = 0,
    amp = 0.5,
    freq = 1
  for (let i = 0; i < 4; i++) {
    v += amp * (noise2(x * freq, z * freq) * 2 - 1)
    freq *= 2.07
    amp *= 0.48
  }
  return v
}

function islandHeight(x: number, z: number): number {
  const r = Math.hypot(x, z)
  const angle = Math.atan2(z, x)
  // Natural organic coastline with a sheltered sandy landing bay facing +Z.
  const coastNoise =
    0.11 * Math.sin(angle * 3 + 0.45) +
    0.075 * Math.cos(angle * 5 - 1.1) +
    0.055 * fbm(x * 0.045 + 3.1, z * 0.045 - 1.7)
  // Carve a slight crescent bay indentation on the +Z beach side.
  const bayCarve = 0.13 * Math.exp(-Math.pow((angle - Math.PI * 0.5) * 1.8, 2))
  const effRadius = ISLAND_RADIUS * (1 + coastNoise - bayCarve)
  const nr = r / effRadius
  if (nr >= 1.32) return -13

  const dome = Math.max(0, 1 - nr * nr)
  // Gentle sloped beach rising into dramatic twin craggy volcanic hills behind the treasure cove.
  const beachShelf = 7.2 * Math.pow(dome, 1.1)
  const coveFlat = 3.8 * Math.exp(-((x * 0.052) ** 2 + ((z - 16) * 0.062) ** 2))
  const westPeak = 13.8 * Math.exp(-(((x + 15) * 0.055) ** 2 + ((z + 11) * 0.058) ** 2))
  const eastPeak = 11.2 * Math.exp(-(((x - 16) * 0.06) ** 2 + ((z + 7) * 0.062) ** 2))
  const backRidge = 9.2 * Math.exp(-((x * 0.045) ** 2 + ((z + 18) * 0.072) ** 2))
  const microDetail = fbm(x * 0.095, z * 0.095) * (1.4 + 2.4 * smooth(0.18, 0.85, dome))
  const dunes = 0.42 * Math.sin(x * 0.24 + z * 0.19) * smooth(0.05, 0.5, dome)

  let h = beachShelf + westPeak + eastPeak + backRidge - coveFlat + microDetail + dunes
  // Subtle natural rock terrace stepping on steeper flanks
  if (h > 6.5) h += Math.sin(h * 1.15) * 0.26

  if (nr > 0.88) {
    const drop = smooth(0.88, 1.32, nr)
    return h * (1 - drop) - 13 * drop
  }
  return h
}

function mergeParts(
  parts: { geo: BufferGeometry; color: number; metal?: number; emissive?: number; kind?: number; matrix?: Matrix4 }[],
) {
  const positions: number[] = []
  const normals: number[] = []
  const colors: number[] = []
  const mats: number[] = [] // x: metalness, y: emissive, z: kind/sparkleSeed
  const indices: number[] = []
  const c = new Color()
  let seedCounter = 1

  for (const part of parts) {
    const g = part.geo.clone()
    if (part.matrix) g.applyMatrix4(part.matrix)
    if (!g.getAttribute('normal')) g.computeVertexNormals()
    const pos = g.getAttribute('position')
    const norm = g.getAttribute('normal')
    const base = positions.length / 3
    c.setHex(part.color)
    const metal = part.metal ?? 0.04
    const emissive = part.emissive ?? 0
    const zVal = part.kind !== undefined ? part.kind : ((seedCounter++ * 0.6180339) % 1)
    for (let i = 0; i < pos.count; i++) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i))
      normals.push(norm.getX(i), norm.getY(i), norm.getZ(i))
      colors.push(c.r, c.g, c.b)
      mats.push(metal, emissive, zVal)
    }
    const idx = g.getIndex()
    if (idx) {
      for (let i = 0; i < idx.count; i++) indices.push(base + idx.getX(i))
    } else {
      for (let i = 0; i < pos.count; i++) indices.push(base + i)
    }
    g.dispose()
  }

  const out = new BufferGeometry()
  out.setAttribute('position', new Float32BufferAttribute(positions, 3))
  out.setAttribute('normal', new Float32BufferAttribute(normals, 3))
  out.setAttribute('aColor', new Float32BufferAttribute(colors, 3))
  out.setAttribute('aMat', new Float32BufferAttribute(mats, 3))
  out.setIndex(indices)
  return out
}

// High-resolution sculpted radial terrain with per-vertex biome weights (sand, grass, rock, ambient occlusion).
function buildTerrainGeometry() {
  const rings = 72
  const slices = 112
  const maxR = ISLAND_RADIUS * 1.32
  const pos: number[] = []
  const weights: number[] = [] // x: sand, y: grass, z: rock, w: ao
  const idx: number[] = []

  const sampleWeights = (x: number, y: number, z: number): [number, number, number, number] => {
    const hx = islandHeight(x + 0.9, z) - islandHeight(x - 0.9, z)
    const hz = islandHeight(x, z + 0.9) - islandHeight(x, z - 0.9)
    const slope = Math.hypot(hx, hz) * 0.56
    const n = fbm(x * 0.14 + 4.2, z * 0.14 - 2.1)
    const grass = smooth(2.9 + n * 1.1, 6.2 + n * 1.2, y) * (1 - smooth(0.32, 0.68, slope))
    const rock = smooth(0.34 - n * 0.08, 0.72, slope) * smooth(1.1, 3.8, y)
    const sand = clamp(1 - grass * 0.92 - rock * 0.92, 0, 1)
    const sum = Math.max(0.001, sand + grass + rock)
    const ao = clamp(0.68 + 0.32 * smooth(-1.5, 5.5, y) - slope * 0.22, 0.42, 1)
    return [sand / sum, grass / sum, rock / sum, ao]
  }

  const ch = islandHeight(0, 0)
  pos.push(0, ch, 0)
  weights.push(...sampleWeights(0, ch, 0))

  for (let j = 1; j <= rings; j++) {
    const t = j / rings
    const r = maxR * Math.pow(t, 1.12)
    for (let i = 0; i < slices; i++) {
      const a = (i / slices) * TAU
      const x = Math.cos(a) * r
      const z = Math.sin(a) * r
      const y = islandHeight(x, z)
      pos.push(x, y, z)
      weights.push(...sampleWeights(x, y, z))
    }
  }

  for (let i = 0; i < slices; i++) {
    const next = (i + 1) % slices
    idx.push(0, 1 + next, 1 + i)
  }
  for (let j = 1; j < rings; j++) {
    const row0 = 1 + (j - 1) * slices
    const row1 = 1 + j * slices
    for (let i = 0; i < slices; i++) {
      const next = (i + 1) % slices
      idx.push(row0 + i, row0 + next, row1 + i)
      idx.push(row0 + next, row1 + next, row1 + i)
    }
  }

  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3))
  geo.setAttribute('aWeights', new Float32BufferAttribute(weights, 4))
  geo.setIndex(idx)
  geo.computeVertexNormals()
  return geo
}

// Sculpted arched feathered palm frond geometry (curved central rachis + angled tapered leaflets).
function makePalmFrondGeometry() {
  const pos: number[] = []
  const idx: number[] = []
  const pairs = 13
  const length = 4.5

  for (let i = 0; i < pairs; i++) {
    const t0 = i / pairs
    const t1 = (i + 1) / pairs
    const z0 = t0 * length
    const z1 = t1 * length
    // Natural graceful arch: rises slightly then droops downward toward tip.
    const y0 = Math.sin(t0 * Math.PI * 0.78) * 0.72 - t0 * t0 * 1.45
    const y1 = Math.sin(t1 * Math.PI * 0.78) * 0.72 - t1 * t1 * 1.45
    const leafSpan = (0.28 + 0.92 * Math.sin(Math.pow(t0, 0.72) * Math.PI)) * 0.95
    const droopY = -0.22 - 0.34 * t0
    const sweepZ = 0.36 * leafSpan

    for (const side of [-1, 1]) {
      const base = pos.length / 3
      const tipX = side * leafSpan
      const tipY = (y0 + y1) * 0.5 + droopY
      const tipZ = (z0 + z1) * 0.5 + sweepZ
      const midX = side * leafSpan * 0.48
      const midY = (y0 + y1) * 0.5 + 0.06
      const midZ = (z0 + z1) * 0.5 + sweepZ * 0.38
      // Two sleek triangles forming a V-arched leaflet blade
      pos.push(
        0, y0, z0,
        midX, midY, midZ,
        0, y1, z1,
        tipX, tipY, tipZ,
      )
      if (side > 0) idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2)
      else idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3)
    }
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

// Sculpted weathered volcanic coastal boulder (organic faceted rock, never a plain sphere).
function makeBoulderGeometry(seed: number) {
  const g = new IcosahedronGeometry(1, 2)
  const pos = g.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      y = pos.getY(i),
      z = pos.getZ(i)
    const n = fbm(x * 1.7 + seed, z * 1.7 - seed) * 0.28 + Math.sin(y * 3.8 + seed) * 0.1
    const flatBottom = y < -0.2 ? 0.65 : 1
    const s = 1 + n
    pos.setXYZ(i, x * s, y * s * flatBottom, z * s)
  }
  g.computeVertexNormals()
  return g
}

function buildFoliageGeometry(seed: number) {
  const rand = randomStream(seed)
  const parts: Parameters<typeof mergeParts>[0] = []
  const m = new Matrix4()
  const q = new Quaternion()
  const e = new Euler()
  const v = new Vector3()
  const s = new Vector3()

  // 16 curved palms framing the cove & rocky ridges.
  const palmSpots: [number, number][] = [
    [-20, 17],
    [-26, 7],
    [-17, -7],
    [-23, -15],
    [-10, -21],
    [5, -23],
    [17, -18],
    [25, -5],
    [22, 11],
    [15, 20],
    [-12, 9],
    [12, 7],
    [-7, -12],
    [10, -10],
    [-28, -5],
    [27, 4],
  ]

  const trunkSeg = new CylinderGeometry(0.21, 0.31, 1.32, 9)
  const frondGeo = makePalmFrondGeometry()
  const coconutGeo = new SphereGeometry(0.23, 8, 7)
  const fernBlade = makePalmFrondGeometry()
  fernBlade.scale(0.42, 0.45, 0.42)

  for (const [px, pz] of palmSpots) {
    const py = islandHeight(px, pz)
    if (py < 1.4) continue
    const leanAngle = Math.atan2(pz, px) + (rand() - 0.5) * 0.75
    const leanDirX = Math.cos(leanAngle)
    const leanDirZ = Math.sin(leanAngle)
    const segs = 8 + Math.floor(rand() * 3)
    const heightScale = 0.88 + rand() * 0.48
    let cx = px,
      cy = py - 0.45,
      cz = pz
    let tilt = 0.06 + rand() * 0.14

    for (let k = 0; k < segs; k++) {
      const t = k / segs
      const segLen = 1.18 * heightScale
      tilt += 0.044 * (1 - t * 0.22)
      const dx = leanDirX * Math.sin(tilt) * segLen
      const dy = Math.cos(tilt) * segLen
      const dz = leanDirZ * Math.sin(tilt) * segLen
      const dir = new Vector3(dx, dy, dz).normalize()
      q.setFromUnitVectors(new Vector3(0, 1, 0), dir)
      const scaleR = (1.18 - t * 0.58) * (k === 0 ? 1.3 : 1)
      v.set(cx + dx * 0.5, cy + dy * 0.5, cz + dz * 0.5)
      s.set(scaleR, heightScale * 0.96, scaleR)
      m.compose(v, q, s)
      // kind = 0 (wood/bark)
      parts.push({ geo: trunkSeg, color: k % 2 === 0 ? 0x6b5039 : 0x573e2a, metal: 0.02, kind: 0, matrix: m.clone() })
      cx += dx
      cy += dy
      cz += dz
    }

    // Coconuts beneath crown
    for (let c = 0; c < 4; c++) {
      const a = (c * TAU) / 4 + rand()
      v.set(cx + Math.cos(a) * 0.34, cy - 0.24, cz + Math.sin(a) * 0.34)
      m.compose(v, new Quaternion(), new Vector3(1, 1.15, 1))
      parts.push({ geo: coconutGeo, color: 0x4e351e, metal: 0.04, kind: 0, matrix: m.clone() })
    }

    // Lush two-tier crown of 12 arched feathered palm fronds!
    for (let tier = 0; tier < 2; tier++) {
      const count = tier === 0 ? 7 : 5
      for (let f = 0; f < count; f++) {
        const a = (f / count) * TAU + tier * 0.45 + (rand() - 0.5) * 0.22
        const pitch = tier === 0 ? 0.12 + rand() * 0.24 : -0.34 + rand() * 0.22
        e.set(pitch, a, (rand() - 0.5) * 0.22, 'YXZ')
        q.setFromEuler(e)
        const fScale = (tier === 0 ? 0.95 : 0.78) + rand() * 0.3
        v.set(cx, cy + 0.14 + tier * 0.18, cz)
        s.set(fScale, fScale, fScale)
        m.compose(v, q, s)
        // kind = 1 (foliage/leaf with wind sway & sunlit translucency)
        parts.push({
          geo: frondGeo,
          color: (f + tier) % 2 === 0 ? 0x2f7432 : 0x448f3c,
          metal: 0.03,
          kind: 1,
          matrix: m.clone(),
        })
      }
    }

    // Tropical fern cluster around the base of each palm tree!
    for (let b = 0; b < 5; b++) {
      const a = (b / 5) * TAU + rand() * 0.5
      e.set(0.1 + rand() * 0.25, a, 0, 'YXZ')
      q.setFromEuler(e)
      v.set(px + Math.cos(a) * 0.6, py + 0.15, pz + Math.sin(a) * 0.6)
      const sc = 0.7 + rand() * 0.55
      s.set(sc, sc, sc)
      m.compose(v, q, s)
      parts.push({ geo: fernBlade, color: 0x26622b, metal: 0.02, kind: 1, matrix: m.clone() })
    }
  }

  // Sculpted weathered coastal boulders & hillside rock outcrops.
  const boulders = [makeBoulderGeometry(1.3), makeBoulderGeometry(4.7), makeBoulderGeometry(8.9)]
  for (let i = 0; i < 34; i++) {
    const a = rand() * TAU
    const r = 13 + rand() * 30
    const bx = Math.cos(a) * r
    const bz = Math.sin(a) * r
    // Keep front landing beach cove clear for the treasure hoard!
    if (bz > 10 && Math.abs(bx) < 14) continue
    const by = islandHeight(bx, bz)
    if (by < -0.4) continue
    e.set(rand() * 0.6, rand() * TAU, rand() * 0.6)
    q.setFromEuler(e)
    const sx = 1.3 + rand() * 2.8
    const sy = 0.9 + rand() * 1.9
    const sz = 1.2 + rand() * 2.6
    v.set(bx, by + sy * 0.22, bz)
    s.set(sx, sy, sz)
    m.compose(v, q, s)
    // kind = 2 (mossy volcanic boulder)
    parts.push({
      geo: boulders[i % boulders.length],
      color: i % 3 === 0 ? 0x525659 : 0x454a4d,
      metal: 0.06,
      kind: 2,
      matrix: m.clone(),
    })
  }

  trunkSeg.dispose()
  frondGeo.dispose()
  coconutGeo.dispose()
  fernBlade.dispose()
  for (const b of boulders) b.dispose()
  return mergeParts(parts)
}

// Trapezoidal gold bullion bar (wider base, beveled top face) — authentic stacked gold bar!
function makeGoldBarGeometry() {
  const hw = 0.24,
    hl = 0.48,
    tw = 0.17,
    tl = 0.39,
    h = 0.22
  const verts = [
    // bottom
    -hw, 0, -hl, hw, 0, -hl, hw, 0, hl, -hw, 0, hl,
    // top
    -tw, h, -tl, tw, h, -tl, tw, h, tl, -tw, h, tl,
  ]
  const faces = [
    [4, 7, 6, 5], // top
    [0, 1, 2, 3], // bottom
    [0, 4, 5, 1], // back
    [2, 6, 7, 3], // front
    [1, 5, 6, 2], // right
    [3, 7, 4, 0], // left
  ]
  const pos: number[] = []
  const idx: number[] = []
  for (const f of faces) {
    const base = pos.length / 3
    for (const vi of f) pos.push(verts[vi * 3], verts[vi * 3 + 1], verts[vi * 3 + 2])
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }
  const out = new BufferGeometry()
  out.setAttribute('position', new Float32BufferAttribute(pos, 3))
  out.setIndex(idx)
  out.computeVertexNormals()
  return out
}

// Chunky, craggy raw gold nugget.
function makeGoldNuggetGeometry(seed: number) {
  const g = new IcosahedronGeometry(0.46, 1)
  const pos = g.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      y = pos.getY(i),
      z = pos.getZ(i)
    const n = 1 + fbm(x * 3.2 + seed, z * 3.2 - seed) * 0.34 + Math.sin(y * 5 + seed) * 0.14
    pos.setXYZ(i, x * n * 1.15, y * n * 0.78, z * n)
  }
  g.computeVertexNormals()
  return g
}

// Authentic brilliant-cut faceted diamond geometry (octagonal crown + flat table + pointed pavilion).
function makeDiamondGeometry() {
  const sides = 8
  const pos: number[] = []
  const idx: number[] = []
  const rGirdle = 0.44
  const rTable = 0.27
  const yTable = 0.24
  const yTip = -0.52

  const pushTri = (a: [number, number, number], b: [number, number, number], c: [number, number, number]) => {
    const base = pos.length / 3
    pos.push(...a, ...b, ...c)
    idx.push(base, base + 1, base + 2)
  }

  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * TAU
    const a1 = ((i + 1) / sides) * TAU
    const g0: [number, number, number] = [Math.cos(a0) * rGirdle, 0, Math.sin(a0) * rGirdle]
    const g1: [number, number, number] = [Math.cos(a1) * rGirdle, 0, Math.sin(a1) * rGirdle]
    const t0: [number, number, number] = [Math.cos(a0) * rTable, yTable, Math.sin(a0) * rTable]
    const t1: [number, number, number] = [Math.cos(a1) * rTable, yTable, Math.sin(a1) * rTable]
    // Top flat table
    pushTri([0, yTable, 0], t1, t0)
    // Angled crown facets
    pushTri(t0, t1, g1)
    pushTri(t0, g1, g0)
    // Lower pointed pavilion facets
    pushTri(g0, g1, [0, yTip, 0])
  }
  const out = new BufferGeometry()
  out.setAttribute('position', new Float32BufferAttribute(pos, 3))
  out.setIndex(idx)
  out.computeVertexNormals()
  return out
}

function buildTreasureGeometry(seed: number) {
  const rand = randomStream(seed)
  const parts: Parameters<typeof mergeParts>[0] = []
  const m = new Matrix4()
  const q = new Quaternion()
  const e = new Euler()
  const v = new Vector3()
  const s = new Vector3()

  // Crisp individual 3D treasure primitives — ZERO yellow dirt blobs!
  const goldBarGeo = makeGoldBarGeometry()
  const nuggetGeos = [makeGoldNuggetGeometry(1.7), makeGoldNuggetGeometry(5.3)]
  const diamondGeo = makeDiamondGeometry()
  const coinGeo = new CylinderGeometry(0.26, 0.26, 0.07, 12)
  const coinStackGeo = new CylinderGeometry(0.26, 0.27, 0.42, 12)
  const chestBody = new BoxGeometry(2.5, 1.18, 1.52)
  const barrelLid = new CylinderGeometry(0.76, 0.76, 2.54, 16, 1, false, 0, Math.PI)
  barrelLid.rotateZ(Math.PI / 2)
  barrelLid.rotateX(Math.PI)
  const strapBand = new BoxGeometry(0.18, 1.24, 1.6)
  const lidStrap = new TorusGeometry(0.77, 0.055, 6, 14, Math.PI)
  lidStrap.rotateY(Math.PI / 2)
  const lockPlate = new BoxGeometry(0.32, 0.36, 0.1)
  const crownRingGeo = new TorusGeometry(0.45, 0.1, 8, 16)
  crownRingGeo.rotateX(Math.PI / 2)
  const gobletGeo = new CylinderGeometry(0.25, 0.11, 0.66, 12)
  const mirrorFrameGeo = new TorusGeometry(0.85, 0.14, 10, 24)
  mirrorFrameGeo.scale(0.74, 1.18, 1)
  const mirrorPlateGeo = new CylinderGeometry(0.82, 0.82, 0.06, 24)
  mirrorPlateGeo.rotateX(Math.PI / 2)
  mirrorPlateGeo.scale(0.74, 1.18, 1)
  const mirrorHandleGeo = new CylinderGeometry(0.11, 0.15, 0.85, 10)
  const pearlGeo = new SphereGeometry(0.14, 8, 6)
  const gemGeo = new OctahedronGeometry(0.36, 0)

  const goldBright = 0xffd754
  const goldRich = 0xf2b51d
  const goldPale = 0xffe894
  const woodDark = 0x452814
  const wroughtIron = 0x2b2d30
  const brass = 0xd9a133
  const diamondWhite = 0xe8f9ff
  const diamondIce = 0xb8f2ff
  const mirrorSilver = 0xf0f6ff
  const gemColors = [0xff1744, 0x00e676, 0x2979ff, 0xe040fb] // Ruby, Emerald, Sapphire, Amethyst

  // Helper: place an ornate leaning Golden Mirror (gương vàng) with reflective glass & filigree top!
  const addGoldenMirror = (mx: number, mz: number, yaw: number, scale = 1.15) => {
    const my = islandHeight(mx, mz) + 0.95 * scale
    e.set(-0.22, yaw, (rand() - 0.5) * 0.18, 'YXZ')
    q.setFromEuler(e)
    // Gold ornamental frame
    v.set(mx, my, mz)
    s.setScalar(scale)
    m.compose(v, q, s)
    parts.push({ geo: mirrorFrameGeo, color: goldBright, metal: 0.99, emissive: 0.28, kind: 0.1, matrix: m.clone() })
    // Reflective mirror surface (kind = 3 -> mirror shader!)
    parts.push({ geo: mirrorPlateGeo, color: mirrorSilver, metal: 1.0, emissive: 0.18, kind: 3.0, matrix: m.clone() })
    // Top decorative crown jewel on the mirror frame
    const topOff = new Vector3(0, 1.12 * scale, 0).applyQuaternion(q)
    v.set(mx + topOff.x, my + topOff.y, mz + topOff.z)
    m.compose(v, q, new Vector3(0.55 * scale, 0.55 * scale, 0.55 * scale))
    parts.push({ geo: diamondGeo, color: diamondWhite, metal: 0.2, emissive: 1.35, kind: 2.0, matrix: m.clone() })
    // Decorative handle / stand
    const botOff = new Vector3(0, -1.2 * scale, 0).applyQuaternion(q)
    v.set(mx + botOff.x, my + botOff.y, mz + botOff.z)
    m.compose(v, q, s)
    parts.push({ geo: mirrorHandleGeo, color: goldRich, metal: 0.98, emissive: 0.22, kind: 0.1, matrix: m.clone() })
  }

  // Helper: build a neat gleaming pyramid stack of solid Gold Bars (thỏi vàng xếp chồng)!
  const addGoldBarPyramid = (px: number, pz: number, yaw: number, scale = 1.2) => {
    const baseY = islandHeight(px, pz) - 0.02
    e.set(0, yaw, 0)
    q.setFromEuler(e)
    const rows = [
      { y: 0, xs: [-0.52, 0, 0.52] },
      { y: 0.21, xs: [-0.26, 0.26] },
      { y: 0.42, xs: [0] },
    ]
    for (const row of rows) {
      for (const ox of row.xs) {
        const off = new Vector3(ox * scale, row.y * scale, 0).applyQuaternion(q)
        v.set(px + off.x, baseY + off.y, pz + off.z)
        s.setScalar(scale)
        m.compose(v, q, s)
        parts.push({
          geo: goldBarGeo,
          color: rand() < 0.5 ? goldBright : goldRich,
          metal: 0.99,
          emissive: 0.34,
          kind: 0.15,
          matrix: m.clone(),
        })
      }
    }
  }

  // Helper: place an ornate jewel-studded Golden Crown (vương miện châu báu).
  const addCrown = (cx: number, cy: number, cz: number, yaw: number, scale = 1.1) => {
    e.set((rand() - 0.5) * 0.25, yaw, (rand() - 0.5) * 0.25)
    q.setFromEuler(e)
    v.set(cx, cy + 0.12 * scale, cz)
    s.setScalar(scale)
    m.compose(v, q, s)
    parts.push({ geo: crownRingGeo, color: goldBright, metal: 0.99, emissive: 0.38, kind: 0.15, matrix: m.clone() })
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * TAU
      const off = new Vector3(Math.cos(a) * 0.44 * scale, 0.28 * scale, Math.sin(a) * 0.44 * scale).applyQuaternion(q)
      v.set(cx + off.x, cy + off.y, cz + off.z)
      m.compose(v, q, new Vector3(0.32 * scale, 0.38 * scale, 0.32 * scale))
      parts.push({
        geo: diamondGeo,
        color: k % 2 === 0 ? diamondWhite : gemColors[k % gemColors.length],
        metal: 0.2,
        emissive: 1.5,
        kind: 2.0,
        matrix: m.clone(),
      })
    }
  }

  // 1. Place 8 ornate Open Pirate Treasure Chests packed with real stacked Gold Bars, Coins, Diamonds & Jewels!
  const chests: [number, number, number][] = [
    [0, 17.8, 0.05],
    [-5.2, 16.2, 0.38],
    [5.4, 16.5, -0.42],
    [-9.8, 14.5, 0.64],
    [9.6, 14.8, -0.58],
    [-3.1, 9.2, 0.24],
    [3.4, 9.6, -0.28],
    [-6.0, 21.8, 0.48],
  ]

  for (const [cx, cz, yaw] of chests) {
    const cy = islandHeight(cx, cz) + 0.54
    e.set(0, yaw, 0)
    q.setFromEuler(e)
    // Oak chest body
    v.set(cx, cy, cz)
    m.compose(v, q, new Vector3(1, 1, 1))
    parts.push({ geo: chestBody, color: woodDark, metal: 0.06, emissive: 0, kind: 0, matrix: m.clone() })
    // Forged iron & brass vertical straps
    for (const bx of [-0.98, 0, 0.98]) {
      const off = new Vector3(bx, 0, 0).applyQuaternion(q)
      v.set(cx + off.x, cy, cz + off.z)
      m.compose(v, q, new Vector3(1, 1, 1))
      parts.push({ geo: strapBand, color: bx === 0 ? brass : wroughtIron, metal: 0.85, emissive: 0.08, kind: 0.1, matrix: m.clone() })
    }
    const lockOff = new Vector3(0, 0.3, 0.78).applyQuaternion(q)
    v.set(cx + lockOff.x, cy + lockOff.y, cz + lockOff.z)
    m.compose(v, q, new Vector3(1, 1, 1))
    parts.push({ geo: lockPlate, color: brass, metal: 0.92, emissive: 0.2, kind: 0.1, matrix: m.clone() })

    // Propped-open curved barrel lid + iron lid bands
    const hingeOff = new Vector3(0, 0.59, -0.76).applyQuaternion(q)
    const lidQ = q.clone().multiply(new Quaternion().setFromEuler(new Euler(-1.14, 0, 0)))
    const lidCenter = new Vector3(0, 0.0, 0.76).applyQuaternion(lidQ)
    const lx = cx + hingeOff.x + lidCenter.x
    const ly = cy + hingeOff.y + lidCenter.y
    const lz = cz + hingeOff.z + lidCenter.z
    m.compose(new Vector3(lx, ly, lz), lidQ, new Vector3(1, 1, 1))
    parts.push({ geo: barrelLid, color: woodDark, metal: 0.06, emissive: 0, kind: 0, matrix: m.clone() })
    for (const bx of [-0.98, 0.98]) {
      const bo = new Vector3(bx, 0, 0).applyQuaternion(lidQ)
      m.compose(new Vector3(lx + bo.x, ly + bo.y, lz + bo.z), lidQ, new Vector3(1, 1, 1))
      parts.push({ geo: lidStrap, color: wroughtIron, metal: 0.85, emissive: 0, kind: 0.1, matrix: m.clone() })
    }

    // Pack the inside & rim of each chest with real Gold Bars, Coin Stacks, Nuggets, Diamonds & Rubies!
    for (let b = 0; b < 6; b++) {
      const off = new Vector3(-0.78 + (b % 3) * 0.76, 0.44 + Math.floor(b / 3) * 0.22, (rand() - 0.5) * 0.5).applyQuaternion(q)
      v.set(cx + off.x, cy + off.y, cz + off.z)
      const bq = q.clone().multiply(new Quaternion().setFromEuler(new Euler((rand() - 0.5) * 0.2, (rand() - 0.5) * 0.6, 0)))
      m.compose(v, bq, new Vector3(0.95, 0.95, 0.95))
      parts.push({ geo: goldBarGeo, color: goldBright, metal: 0.99, emissive: 0.42, kind: 0.15, matrix: m.clone() })
    }
    for (let c = 0; c < 10; c++) {
      const off = new Vector3((rand() - 0.5) * 2.0, 0.54 + rand() * 0.28, (rand() - 0.5) * 0.95).applyQuaternion(q)
      v.set(cx + off.x, cy + off.y, cz + off.z)
      m.compose(v, new Quaternion().setFromEuler(new Euler(rand() * 0.4, rand() * TAU, rand() * 0.4)), new Vector3(0.9, 0.9, 0.9))
      parts.push({ geo: c < 5 ? coinStackGeo : coinGeo, color: goldPale, metal: 0.99, emissive: 0.45, kind: 0.15, matrix: m.clone() })
    }
    for (let g = 0; g < 8; g++) {
      const off = new Vector3((rand() - 0.5) * 1.9, 0.68 + rand() * 0.34, (rand() - 0.5) * 0.88).applyQuaternion(q)
      v.set(cx + off.x, cy + off.y, cz + off.z)
      const isDiamond = g < 4
      m.compose(v, new Quaternion().setFromEuler(new Euler((rand() - 0.5) * 0.6, rand() * TAU, (rand() - 0.5) * 0.6)), new Vector3(0.85, 0.85, 0.85))
      parts.push({
        geo: isDiamond ? diamondGeo : gemGeo,
        color: isDiamond ? (g % 2 === 0 ? diamondWhite : diamondIce) : gemColors[g % gemColors.length],
        metal: 0.22,
        emissive: 1.65,
        kind: 2.0,
        matrix: m.clone(),
      })
    }
  }

  // 2. Place gleaming Gold Bullion Pyramids (cục vàng / thỏi vàng xếp chồng) directly on the sand!
  const pyramids: [number, number, number, number][] = [
    [-2.4, 18.6, 0.3, 1.45],
    [2.8, 18.4, -0.4, 1.5],
    [0.2, 13.8, 0.15, 1.65],
    [-7.6, 15.6, 0.7, 1.35],
    [7.4, 15.4, -0.65, 1.4],
    [-1.2, 21.2, 0.5, 1.25],
    [4.4, 20.4, -0.3, 1.3],
    [0.4, 6.2, 0.1, 1.55],
    [-5.8, 11.4, 0.9, 1.3],
    [5.8, 11.8, -0.8, 1.35],
  ]
  for (const [px, pz, yaw, sc] of pyramids) addGoldBarPyramid(px, pz, yaw, sc)

  // 3. Place Ornate Golden Mirrors (gương vàng) leaning proudly among the chests & treasure!
  const mirrors: [number, number, number, number][] = [
    [-1.6, 16.5, 0.28, 1.35],
    [2.1, 16.4, -0.35, 1.3],
    [-7.1, 14.0, 0.55, 1.25],
    [7.2, 14.2, -0.52, 1.25],
    [0.0, 8.2, 0.08, 1.5],
    [-4.1, 20.6, 0.42, 1.15],
  ]
  for (const [mx, mz, yaw, sc] of mirrors) addGoldenMirror(mx, mz, yaw, sc)

  // 4. Scatter hundreds of individual Gold Nuggets, Gold Bars, Coin Stacks, Brilliant Diamonds, Rubies, Emeralds, Crowns, Chalices & Pearl Necklaces directly across the natural sandy beach!
  const scatterZones: [number, number, number, number][] = [
    [0, 16.5, 11.5, 135],
    [-7.5, 14.2, 6.5, 55],
    [7.5, 14.5, 6.5, 55],
    [0, 8.8, 8.5, 75],
    [0.5, 22.0, 7.5, 55],
  ]

  for (const [zx, zz, radius, count] of scatterZones) {
    for (let i = 0; i < count; i++) {
      const a = rand() * TAU
      const r = Math.sqrt(rand()) * radius
      const ix = zx + Math.cos(a) * r
      const iz = zz + Math.sin(a) * r
      const iy = islandHeight(ix, iz)
      if (iy < 0.35) continue

      const roll = rand()
      if (roll < 0.24) {
        // Chunky Raw Gold Nugget (cục vàng thô)
        const sc = 0.65 + rand() * 1.15
        e.set(rand() * TAU, rand() * TAU, rand() * TAU)
        q.setFromEuler(e)
        v.set(ix, iy + 0.18 * sc, iz)
        s.setScalar(sc)
        m.compose(v, q, s)
        parts.push({
          geo: nuggetGeos[i % nuggetGeos.length],
          color: rand() < 0.5 ? goldBright : goldRich,
          metal: 0.99,
          emissive: 0.36,
          kind: 0.15,
          matrix: m.clone(),
        })
      } else if (roll < 0.44) {
        // Individual Gold Bullion Bar (thỏi vàng)
        const sc = 0.85 + rand() * 0.75
        e.set((rand() - 0.5) * 0.35, rand() * TAU, (rand() - 0.5) * 0.35)
        q.setFromEuler(e)
        v.set(ix, iy + 0.04, iz)
        s.setScalar(sc)
        m.compose(v, q, s)
        parts.push({ geo: goldBarGeo, color: goldBright, metal: 0.99, emissive: 0.35, kind: 0.15, matrix: m.clone() })
      } else if (roll < 0.64) {
        // Brilliant-Cut Sparkling Diamond (kim cương) or Precious Gemstone (hồng ngọc / lục bảo / lam ngọc)
        const isDiamond = rand() < 0.52
        const sc = 0.75 + rand() * 1.15
        e.set((rand() - 0.5) * 0.8, rand() * TAU, (rand() - 0.5) * 0.8)
        q.setFromEuler(e)
        v.set(ix, iy + 0.28 * sc, iz)
        s.setScalar(sc)
        m.compose(v, q, s)
        parts.push({
          geo: isDiamond ? diamondGeo : gemGeo,
          color: isDiamond
            ? rand() < 0.6
              ? diamondWhite
              : diamondIce
            : gemColors[Math.floor(rand() * gemColors.length)],
          metal: 0.2,
          emissive: isDiamond ? 1.7 : 1.55,
          kind: 2.0,
          matrix: m.clone(),
        })
      } else if (roll < 0.84) {
        // Gold Coin or Coin Stack (tiền vàng)
        const stacked = rand() < 0.45
        const sc = 0.8 + rand() * 0.9
        e.set(stacked ? (rand() - 0.5) * 0.18 : (rand() - 0.5) * 0.4, rand() * TAU, (rand() - 0.5) * 0.18)
        q.setFromEuler(e)
        v.set(ix, iy + (stacked ? 0.18 : 0.04) * sc, iz)
        s.setScalar(sc)
        m.compose(v, q, s)
        parts.push({
          geo: stacked ? coinStackGeo : coinGeo,
          color: rand() < 0.5 ? goldPale : goldBright,
          metal: 0.99,
          emissive: 0.42,
          kind: 0.15,
          matrix: m.clone(),
        })
      } else if (roll < 0.91) {
        // Golden Chalice / Goblet (cốc vàng châu báu)
        const sc = 0.95 + rand() * 0.6
        e.set(rand() < 0.4 ? 1.35 : 0.08, rand() * TAU, (rand() - 0.5) * 0.2)
        q.setFromEuler(e)
        v.set(ix, iy + 0.26 * sc, iz)
        s.setScalar(sc)
        m.compose(v, q, s)
        parts.push({ geo: gobletGeo, color: goldPale, metal: 0.99, emissive: 0.4, kind: 0.15, matrix: m.clone() })
      } else if (roll < 0.96) {
        // Jewelled Golden Crown (vương miện vàng nạm kim cương)
        addCrown(ix, iy, iz, rand() * TAU, 0.95 + rand() * 0.55)
      } else {
        // Pearl & Gold Necklace loop lying on the sand (chuỗi ngọc trai châu báu)
        const loopR = 0.55 + rand() * 0.35
        for (let p = 0; p < 10; p++) {
          const pa = (p / 10) * TAU
          const px = ix + Math.cos(pa) * loopR
          const pz = iz + Math.sin(pa) * loopR
          v.set(px, islandHeight(px, pz) + 0.1, pz)
          m.compose(v, new Quaternion(), new Vector3(1, 1, 1))
          parts.push({
            geo: pearlGeo,
            color: p % 3 === 0 ? goldBright : 0xfff5e6,
            metal: p % 3 === 0 ? 0.98 : 0.35,
            emissive: 0.55,
            kind: 0.2,
            matrix: m.clone(),
          })
        }
      }
    }
  }

  goldBarGeo.dispose()
  for (const ng of nuggetGeos) ng.dispose()
  diamondGeo.dispose()
  coinGeo.dispose()
  coinStackGeo.dispose()
  chestBody.dispose()
  barrelLid.dispose()
  strapBand.dispose()
  lidStrap.dispose()
  lockPlate.dispose()
  crownRingGeo.dispose()
  gobletGeo.dispose()
  mirrorFrameGeo.dispose()
  mirrorPlateGeo.dispose()
  mirrorHandleGeo.dispose()
  pearlGeo.dispose()
  gemGeo.dispose()
  return mergeParts(parts)
}

function buildSparkleParticles(seed: number, count: number) {
  const rand = randomStream(seed)
  const geo = new BufferGeometry()
  const pos = new Float32Array(count * 3)
  const params = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const a = rand() * TAU
    const r = Math.pow(rand(), 0.78) * 22
    const x = Math.cos(a) * r
    const z = Math.sin(a) * r + 10
    const y = Math.max(1.2, islandHeight(x, z)) + 0.5 + rand() * 11
    pos[i * 3] = x
    pos[i * 3 + 1] = y
    pos[i * 3 + 2] = z
    params[i * 3] = rand() * TAU
    params[i * 3 + 1] = 1.4 + rand() * 3.2
    params[i * 3 + 2] = 0.7 + rand() * 1.5
  }
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3))
  geo.setAttribute('aSpark', new Float32BufferAttribute(params, 3))
  return geo
}

export class TreasureIsland {
  readonly group = new Group()
  readonly center = new Vector3(0, 0, -1248)
  readonly radius = ISLAND_RADIUS
  private readonly beaconOpacity = { value: 1 }

  constructor(world: World, centerX = 0, centerZ = -1248, compact = false) {
    this.center.set(centerX, 0, centerZ)
    this.group.position.copy(this.center)

    // 1. Photorealistic PBR Terrain with multi-scale procedural texture & screen-space normal bump!
    const terrainMat = new ShaderMaterial({
      uniforms: world,
      vertexShader: `
        attribute vec4 aWeights;
        varying vec4 vWeights;
        varying vec3 vNormal, vWorld, vLocal;
        void main() {
          vWeights = aWeights;
          vLocal = position;
          vNormal = normalize(mat3(modelMatrix) * normal);
          vec4 w = modelMatrix * vec4(position, 1.);
          vWorld = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader:
        common +
        `
        uniform sampler2D uSteel, uFoam;
        varying vec4 vWeights;
        varying vec3 vNormal, vWorld, vLocal;

        vec3 coat(vec3 n, vec3 v, vec3 l, vec3 base, vec3 f0, float rough) {
          vec3 h = normalize(l + v);
          float nl = sat(dot(n, l));
          float nv = max(.02, dot(v, n));
          float nh = sat(dot(n, h));
          float a2 = sq(rough * rough);
          float D = a2 / (3.14159 * sq((nh * a2 - nh) * nh + 1.0) + .000002);
          float gv = nl * sqrt(nv * nv * (1. - a2) + a2);
          float gl = nv * sqrt(nl * nl * (1. - a2) + a2);
          vec3 F = mix(f0, vec3(1.), fifth(1. - sat(dot(h, l))));
          vec3 spec = F * (.5 * D) / (gv + gl + .0001);
          return (base * .68 + spec / (1. + spec * .45)) * nl;
        }

        void main() {
          vec3 n = normalize(vNormal);
          vec3 toEye = cameraPosition - vWorld;
          float dist = length(toEye);
          vec3 eye = toEye / max(.001, dist);

          // Multi-scale triplanar-inspired noise from existing tileable textures (uSteel + uFoam).
          vec2 uvXZ = vLocal.xz;
          vec2 uvCliff = abs(n.x) > abs(n.z) ? vLocal.zy : vLocal.xy;
          float macro = texture2D(uFoam, uvXZ * .032).r;
          float grain = texture2D(uSteel, uvXZ * .28).r;
          float micro = texture2D(uSteel, uvXZ * 1.15).r;
          float cliffStrata = texture2D(uSteel, uvCliff * vec2(.11, .34)).r;
          float cliffFine = texture2D(uFoam, uvCliff * .18).r;

          float sandW = vWeights.x;
          float grassW = vWeights.y;
          float rockW = vWeights.z;
          float ao = vWeights.w;

          // Wet shoreline sand zone glistening right above sea level.
          float wet = 1. - smoothstep(.1, 1.85 + macro * .45, vLocal.y);
          float sandRipple = .5 + .5 * sin(uvXZ.y * 2.2 + uvXZ.x * .6 + macro * 5.2);
          vec3 drySand = mix(vec3(.68, .55, .34), vec3(.84, .71, .47), .38 + .42 * grain + .2 * sandRipple);
          vec3 wetSand = vec3(.29, .22, .13) * (.75 + .45 * micro);
          vec3 sandCol = mix(drySand, wetSand, wet);

          // Rich variegated tropical grass & forest floor moss.
          vec3 grassCol = mix(vec3(.11, .26, .09), vec3(.22, .41, .14), .35 + .45 * macro + .25 * micro);
          grassCol = mix(grassCol, vec3(.26, .34, .12), smoothstep(.55, .88, grain) * .45);

          // Stratified coastal volcanic rock with dark crevices & subtle moss on upward ledges.
          vec3 rockCol = mix(vec3(.14, .15, .16), vec3(.31, .30, .27), cliffStrata * .75 + cliffFine * .35);
          float moss = smoothstep(.55, .88, n.y) * smoothstep(.35, .75, macro);
          rockCol = mix(rockCol, vec3(.14, .25, .11), moss * .65);

          vec3 base = sandCol * sandW + grassCol * grassW + rockCol * rockW;
          float rough = mix(.82, .22, wet * sandW) * sandW + .86 * grassW + .76 * rockW;

          // Screen-space derivative relief normal bump for crisp sand ripples, rock strata & turf grain!
          float relief = sandW * (.018 * sandRipple + .022 * micro * (1. - wet * .6))
                       + grassW * (.048 * micro + .032 * macro)
                       + rockW * (.145 * cliffStrata + .065 * cliffFine);
          vec3 dx = dFdx(vWorld), dy = dFdy(vWorld);
          vec3 r1 = cross(dy, n), r2 = cross(n, dx);
          float det = dot(dx, r1);
          vec3 perturb = (dFdx(relief) * r1 + dFdy(relief) * r2) / max(.0000001, abs(det));
          n = normalize(n - sign(det) * clamp(perturb, vec3(-.32), vec3(.32)));

          vec3 f0 = mix(vec3(.032), vec3(.085), wet * sandW);
          vec3 lDir = normalize(mix(uLight, sunDir, uSunny));
          vec3 skyAmb = mix(vec3(.075, .115, .175), vec3(.32, .45, .62), uSunny) * (.45 + .55 * n.y);
          vec3 lCol = mix(vec3(.38, .50, .68), sunColor * 1.18, uSunny);

          vec3 col = base * skyAmb * ao + lCol * coat(n, eye, lDir, base, f0, rough) * (.35 + .65 * ao);
          // Wet sand specular sky reflection
          if (wet * sandW > .02) {
            float fres = fifth(1. - sat(dot(n, eye)));
            col += mix(vec3(.12, .18, .25), vec3(.45, .66, .88), uSunny) * fres * wet * sandW * .65;
          }
          // Warm golden light bounced from the treasure piles onto the surrounding beach.
          float gDist = length(vLocal.xz - vec2(0., 12.5));
          float goldBounce = exp(-gDist * .065) * (.48 + .35 * uSunny);
          col += base * vec3(1.15, .78, .24) * goldBounce;
          col += whiteFlash * uFlash * coat(n, eye, uBolt, base, f0, max(.35, rough)) * 1.4;

          gl_FragColor = vec4(air(col, -eye, dist * .82), 1.);
        }`,
    })
    const terrain = new Mesh(buildTerrainGeometry(), terrainMat)
    terrain.frustumCulled = false

    // 2. Realistic Palm Trees, Feathered Fronds & Mossy Coastal Boulders
    const foliageMat = new ShaderMaterial({
      uniforms: world,
      side: DoubleSide,
      vertexShader: `
        uniform float uTime;
        uniform vec3 uWind;
        attribute vec3 aColor, aMat;
        varying vec3 vColor, vMat, vNormal, vWorld, vLocal;
        void main() {
          vColor = aColor;
          vMat = aMat;
          vLocal = position;
          vec3 p = position;
          // Sway palm trunks & flutter feathered fronds organically in the wind!
          if (aMat.z < 1.5) {
            float swayHeight = max(0., p.y - 2.6);
            float gust = sin(uTime * 2.5 + p.x * .35 + p.z * .28) * .5 + .5;
            float flutter = aMat.z > .5 ? sin(uTime * 6.5 + p.x * 1.9 + p.z * 1.7) * .16 : 0.;
            p.x += (uWind.x * swayHeight * .017 + flutter) * (.55 + .55 * gust);
            p.z += (uWind.z * swayHeight * .017 + flutter * .7) * (.55 + .55 * gust);
            p.y += flutter * .35;
          }
          vNormal = normalize(mat3(modelMatrix) * normal);
          vec4 w = modelMatrix * vec4(p, 1.);
          vWorld = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader:
        common +
        `
        uniform sampler2D uSteel, uFoam;
        varying vec3 vColor, vMat, vNormal, vWorld, vLocal;
        void main() {
          vec3 n = normalize(vNormal);
          if (!gl_FrontFacing) n = -n;
          vec3 toEye = cameraPosition - vWorld;
          float dist = length(toEye);
          vec3 eye = toEye / max(.001, dist);
          vec3 lDir = normalize(mix(uLight, sunDir, uSunny));

          float kind = vMat.z;
          vec3 colBase = vColor;
          float grain = texture2D(uSteel, vLocal.xy * .65 + vLocal.zy * .65).r;

          if (kind < .5) {
            // Ringed fibrous palm bark texture
            float rings = .78 + .28 * sin(vLocal.y * 13.5 + grain * 2.4);
            colBase *= rings * (.72 + .48 * grain);
          } else if (kind < 1.5) {
            // Feathered leaf rib variation + sunlit chlorophyll variation
            float vein = .82 + .32 * grain;
            colBase *= vein;
          } else {
            // Weathered coastal boulder texture with moss on top
            float rockTex = texture2D(uFoam, vLocal.xz * .22 + vLocal.y * .15).r;
            colBase *= .62 + .65 * rockTex;
            float moss = smoothstep(.52, .86, n.y) * smoothstep(.35, .75, grain);
            colBase = mix(colBase, vec3(.14, .26, .11), moss * .68);
          }

          float ndl = sat(dot(n, lDir));
          // Backlit subsurface scattering glow through sunlit palm fronds!
          float sss = (kind > .5 && kind < 1.5)
            ? pow(sat(dot(-eye, lDir)), 3.) * (.25 + .75 * uSunny) * .62
            : 0.;
          vec3 amb = mix(vec3(.09, .14, .21), vec3(.34, .47, .58), uSunny) * (.48 + .52 * n.y);
          vec3 direct = mix(vec3(.34, .46, .62), sunColor * 1.15, uSunny) * ndl;
          vec3 col = colBase * (amb + direct) + vec3(.36, .62, .16) * sss;
          col += colBase * whiteFlash * uFlash * (.35 + .55 * sat(dot(n, uBolt)));
          gl_FragColor = vec4(air(col, -eye, dist * .8), 1.);
        }`,
    })
    const foliage = new Mesh(buildFoliageGeometry(9001), foliageMat)
    foliage.frustumCulled = false

    // 3. Individual 3D Gold Bars, Nuggets, Diamonds, Jewels, Golden Mirrors & Pirate Chests!
    const treasureMat = new ShaderMaterial({
      uniforms: world,
      vertexShader: `
        attribute vec3 aColor, aMat;
        varying vec3 vColor, vMat, vNormal, vWorld, vLocal;
        void main() {
          vColor = aColor;
          vMat = aMat;
          vLocal = position;
          vNormal = normalize(mat3(modelMatrix) * normal);
          vec4 w = modelMatrix * vec4(position, 1.);
          vWorld = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader:
        common +
        `
        uniform sampler2D uSteel;
        varying vec3 vColor, vMat, vNormal, vWorld, vLocal;
        void main() {
          vec3 n = normalize(vNormal);
          vec3 toEye = cameraPosition - vWorld;
          float dist = length(toEye);
          vec3 eye = toEye / max(.001, dist);
          float metal = vMat.x;
          float emis = vMat.y;
          float kind = vMat.z;

          vec3 lDir = normalize(mix(uLight, sunDir, uSunny));
          vec3 h = normalize(lDir + eye);
          float ndl = sat(dot(n, lDir));
          float nv = max(.02, dot(n, eye));
          float nh = sat(dot(n, h));
          vec3 refl = reflect(-eye, n);

          vec3 env = mix(
            vec3(.09, .14, .21) + vec3(.38, .28, .12) * smoothstep(-.1, .55, refl.y),
            vec3(.38, .62, .86) + sunColor * glint(refl, sunDir, 28.) * 1.45,
            uSunny
          );

          vec3 col;
          if (kind > 2.5) {
            // Polished Golden Mirror glass plate — crisp sky & sun mirror reflection!
            float fres = .55 + .45 * fifth(1. - nv);
            float glare = glint(refl, lDir, 90.) * 2.4 + glint(refl, sunDir, 180.) * 3.8 * uSunny;
            col = env * fres * vec3(1.06, 1.02, .92) + sunColor * glare + vec3(.22, .25, .28) * (.3 + .5 * uSunny);
            col += whiteFlash * uFlash * 1.3;
          } else if (kind > 1.5) {
            // Brilliant-cut Diamonds & Precious Gemstones — sharp faceted crystal fire & sparkle!
            float fire = pow(nh, 84.) * 3.4 + pow(sat(dot(refl, lDir)), 48.) * 2.2;
            float sparkle = pow(sat(sin(uTime * 6.2 + vLocal.x * 9. + vLocal.z * 8. + dot(n, eye) * 14.)), 7.);
            float rim = fifth(1. - nv);
            col = vColor * (.42 + .85 * ndl + .48 * emis)
                + mix(vColor, vec3(1.8, 2.0, 2.3), .65) * (fire + rim * 1.15)
                + vec3(2.8, 2.9, 3.2) * sparkle * (.85 + .95 * uSunny);
            col += whiteFlash * uFlash * 1.15;
          } else {
            // Solid metallic gold bars, nuggets, coins, crowns, mirror frames, or wooden chests.
            float rough = mix(.66, .16, metal);
            float a2 = sq(rough * rough);
            float D = a2 / (3.14159 * sq((nh * a2 - nh) * nh + 1.0) + .000002);
            vec3 f0 = mix(vec3(.04), vColor * 1.06, metal);
            vec3 F = mix(f0, vec3(1.), fifth(1. - sat(dot(h, lDir))));
            vec3 spec = F * (.42 * D) / (1. + D * .06) * (.48 + 1.25 * uSunny);
            float grain = texture2D(uSteel, vLocal.xz * .95 + vLocal.y * .85).r;
            float glintPulse = pow(sat(sin(uTime * 4.8 + vLocal.x * 5.2 + vLocal.z * 4.7)), 8.) * metal;
            vec3 diff = vColor * (1. - metal * .72) * (.76 + .38 * grain);
            col = diff * (mix(.36, .66, uSunny) + ndl * mix(.75, 1.38, uSunny))
                + env * f0 * (.52 + .55 * fifth(1. - nv))
                + spec * mix(vec3(1.15, .95, .58), sunColor * 1.45, uSunny)
                + vColor * emis * (.35 + .55 * glintPulse + .28 * uSunny)
                + vec3(2.4, 2.0, 1.05) * glintPulse * (.55 + .85 * uSunny);
            col += whiteFlash * uFlash * (.2 + .9 * metal) * ndl;
          }

          gl_FragColor = vec4(air(col, -eye, dist * .56), 1.);
        }`,
    })
    const treasure = new Mesh(buildTreasureGeometry(7777), treasureMat)
    treasure.frustumCulled = false

    // 4. Subtle twinkling gold sparkles drifting above the hoard
    const sparkleMat = new ShaderMaterial({
      uniforms: world,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      vertexShader: `
        uniform float uTime;
        uniform vec2 uSize;
        attribute vec3 aSpark;
        varying float vTwinkle;
        void main() {
          vec3 p = position;
          p.y += sin(uTime * aSpark.y * .55 + aSpark.x) * 1.4;
          p.x += cos(uTime * aSpark.y * .35 + aSpark.x) * .7;
          vec4 mv = modelViewMatrix * vec4(p, 1.);
          float d = max(1., -mv.z);
          float pulse = .5 + .5 * sin(uTime * aSpark.y * 2.1 + aSpark.x * 3.);
          vTwinkle = pow(pulse, 2.4) * (1. - smoothstep(420., 1350., d));
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(aSpark.z * uSize.y * projectionMatrix[1][1] * .24 / d, 2.2, 34.);
        }`,
      fragmentShader: `
        varying float vTwinkle;
        void main() {
          vec2 p = gl_PointCoord - .5;
          float r = length(p);
          float core = exp(-r * r * 28.);
          float star = exp(-abs(p.x) * 30. - abs(p.y) * 5.) + exp(-abs(p.y) * 30. - abs(p.x) * 5.);
          float glow = core + star * .45;
          vec3 col = vec3(2.3, 1.8, .6) * glow * vTwinkle;
          gl_FragColor = vec4(col, clamp(glow * vTwinkle, 0., 1.));
        }`,
    })
    const sparkles = new Points(buildSparkleParticles(5555, compact ? 130 : 240), sparkleMat)
    sparkles.frustumCulled = false
    sparkles.renderOrder = 4

    // 5. Tall Golden Sky Beacon guiding the player visually from >1,200m without needing HUD text!
    const beaconGeo = new CylinderGeometry(20, 8.5, 290, 28, 1, true)
    beaconGeo.translate(0, 145, 0)
    const beaconMat = new ShaderMaterial({
      uniforms: { ...world, uBeacon: this.beaconOpacity },
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      blending: AdditiveBlending,
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vNormal, vWorld;
        void main() {
          vUv = uv;
          vNormal = normalize(mat3(modelMatrix) * normal);
          vec4 w = modelMatrix * vec4(position, 1.);
          vWorld = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: `
        uniform float uTime, uSunny, uBeacon;
        varying vec2 vUv;
        varying vec3 vNormal, vWorld;
        void main() {
          vec3 eye = normalize(cameraPosition - vWorld);
          float edge = pow(abs(dot(normalize(vNormal), eye)), 1.6);
          float vertical = smoothstep(0., .08, vUv.y) * (1. - smoothstep(.35, 1., vUv.y));
          float band = .8 + .2 * sin(vUv.y * 16. - uTime * 2.2 + vUv.x * 6.283);
          vec3 col = mix(vec3(1.5, 1.08, .32), vec3(1.8, 1.52, .85), uSunny);
          float alpha = edge * vertical * band * uBeacon * (.44 * (1. - uSunny * .82));
          gl_FragColor = vec4(col * alpha, alpha);
        }`,
    })
    const beacon = new Mesh(beaconGeo, beaconMat)
    beacon.position.set(0, 4, 12)
    beacon.frustumCulled = false
    beacon.renderOrder = 4

    this.group.add(terrain, foliage, treasure, sparkles, beacon)
  }

  update(distanceToGoal: number, sunny: number) {
    const nearFade = 0.22 + 0.78 * smooth(30, 180, distanceToGoal)
    this.beaconOpacity.value = clamp(nearFade * (1 - sunny * 0.85), 0, 1)
  }
}
