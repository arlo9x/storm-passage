import { TAU } from '../simulation/math.ts'
import {
  black,
  bronze,
  enamel,
  hot,
  iron,
  orange,
  rope,
  rubber,
  steel,
  trim,
  Yard,
  type Finish,
  type Pt,
} from './yard.ts'

const beam = (z: number) =>
  2.18 - 0.123 * Math.max(z / 6.26, 0) ** 3 - 2.105 * Math.max(-z / 6.76, 0) ** 2.73
const freeboard = (z: number) => 1.46 - 0.035 * z + 0.86 * Math.max(-z / 6.76, 0) ** 2.4
const deck: Finish = [0x363c3e, 0.47, 0.32]
const red: Finish = [0x63231c, 0.66, 0.12]
const stainless: Finish = [0xb4bec3, 0.24, 0.89]
const knot: Finish = [0x6a593c, 0.69, 0.02]

export function hull(y: Yard) {
  const frame = (s: number, z: number, w: number, h: number): Pt => {
    const below = Math.max(0, 1 - h)
    return [
      s * beam(z) * w,
      freeboard(z) * h,
      z +
        Math.max(-z / 6.76, 0) ** 5 * below * 1.04 -
        Math.max(z / 6.26, 0) ** 3 * Math.max(0, 0.31 - h) * 0.37,
    ]
  }
  const stations = Array.from({ length: 41 }, (_, i) => -6.76 + i * (13.02 / 40))
  // Waterline, flare, quarter panels and the reinforced keel.
  const levels: [number, number, Finish][] = [
    [1, 1, enamel],
    [1, 0.86, enamel],
    [0.977, 0.716, enamel],
    [0.969, 0.622, trim],
    [0.935, 0.24, enamel],
    [0.91, 0.13, iron],
    [0.86, -0.11, enamel],
    [0.65, -0.42, red],
    [0.11, -0.82, red],
    [0, -0.846, iron],
  ]
  for (const s of [-1, 1]) {
    let prev = stations.map((z) => frame(s, z, 1, 1))
    for (let j = 1; j < levels.length; j++) {
      const [w, h, f] = levels[j]
      const next = stations.map((z) => frame(s, z, w, h))
      if (j <= 3) {
        // Segment upper freeboard bulwark into bow, midship (port/stbd), and stern sections
        // so each hull section can deform, char, and blow apart independently.
        for (const [a, b] of [
          [0, 12],
          [11, 30],
          [29, 41],
        ]) {
          y.panel(prev.slice(a, b), next.slice(a, b), f, s === 1)
        }
      } else {
        y.panel(prev, next, f, s === 1)
      }
      prev = next
    }
    for (const [h, r] of [
      [0.91, 0.095],
      [0.8, 0.03],
      [0.218, 0.037],
      [0.998, 0.035],
    ]) {
      const path = stations.map((z) => frame(s, z, 0.94 + 0.06 * h, h))
      if (h >= 0.8) {
        for (const [a, b] of [
          [0, 12],
          [11, 30],
          [29, 41],
        ]) {
          y.wire(path.slice(a, b), r, h === 0.998 ? steel : rubber, 18, false, 8)
        }
      } else {
        y.wire(path, r, rubber, 54, false, 8)
      }
    }
    // Visible fasteners and joins interrupt the long painted surfaces.
    for (let z = -6.25; z < 6.15; z += 0.58) {
      const p = frame(s, z, 0.985, 0.754)
      y.sphere(p, [0.018, 0.019, 0.019], steel)
    }
    for (let i = 0; i < 7; i++) {
      const z = 5.42 - i * 1.6
      const x = s * beam(z)
      const a = freeboard(z)
      y.rod([x * 0.966, a * 0.56, z], [x, a * 0.88, z], 0.008, iron)
      y.box([x * 0.988, a * 0.85, z + 0.12], [0.039, 0.065, 0.203], black)
    }
  }
  const topR = stations.map((z) => frame(1, z, 1, 1))
  const topL = stations.map((z) => frame(-1, z, 1, 1))
  y.panel(topL, topR, deck, true)
  for (const z of [-6.76, 6.26]) {
    const a = levels.map(([w, h]) => frame(-1, z, w, h))
    const b = levels.map(([w, h]) => frame(1, z, w, h))
    y.panel(a, b, enamel, z === 6.26)
  }
  y.rod([0, -1.2, 5.57], [0, -1.75, -4.84], 0.16, red, 0.095)
  y.wire(
    [
      [0, 2.56, -6.775],
      [0, 0.9, -6.12],
      [0, -0.1, -5.61],
      [0, -1.62, -4.84],
    ],
    0.073,
    rubber,
  )
  for (const z of [2.23, 3.16, 4.09, 5.02, 5.95]) {
    y.rod([-beam(z), freeboard(z) + 0.004, z], [beam(z), freeboard(z) + 0.004, z], 0.009, iron)
  }
  for (const s of [-1, 1]) {
    y.box([s * 0.88, 1.355, 4.15], [1.55, 0.047, 1.28], iron, 0.021, [0.035, 0, 0])
    y.box([s * 0.88, 1.381, 4.15], [1.49, 0.025, 1.218], deck, 0.01, [0.035, 0, 0])
    y.box([s * 0.88, 1.402, 4.59], [0.28, 0.02, 0.082], black)
    y.rod([s * 0.88 - 0.1, 1.427, 4.59], [s * 0.88 + 0.1, 1.427, 4.59], 0.018, stainless)
  }
  // Guard rails are bent to follow the rising sheer line.
  for (const s of [-1, 1]) {
    const stanchions: Pt[] = []
    for (const z of [-6.46, -5.42, -4.26, -3.05, -1.65, -0.32, 1.02, 2.31, 3.58, 4.9, 6.05]) {
      const x = s * (beam(z) - 0.103),
        h = freeboard(z)
      y.rod([x, h, z], [x, h + 0.96, z], 0.027, steel)
      y.rod([x, h - 0.02, z], [x, h + 0.095, z], 0.055, iron)
      y.rod([x, h + 0.08, z], [x, h + 0.1, z], 0.059, stainless)
      stanchions.push([x, h + 0.957, z])
    }
    y.wire(stanchions, 0.032, stainless, 54)
    y.wire(
      stanchions.map((p) => [p[0], p[1] - 0.487, p[2]]),
      0.021,
      steel,
      48,
    )
    const last = stanchions[stanchions.length - 1]
    const x = s === 1 ? 0.89 : 0.16
    y.wire(
      [
        last,
        [s * 1.819, 2.207, 6.155],
        [s * x, 2.207, 6.155],
        [s * (x - 0.07), 2.14, 6.155],
        [s * (x - 0.07), 1.24, 6.155],
      ],
      0.031,
      steel,
      24,
    )
    y.rod([s * 1.951, 1.737, 6.155], [s * (x - 0.07), 1.737, 6.155], 0.021, steel)
    y.box([s * 1.39, 1.35, 5.84], [0.48, 0.12, 0.24], iron, 0.037)
    for (const dx of [-0.124, 0.124]) {
      const tx = s * 1.39 + dx
      y.rod([tx, 1.37, 5.84], [tx, 1.6, 5.84], 0.065, iron, 0.062, 12)
      y.rod([tx, 1.586, 5.84], [tx, 1.622, 5.84], 0.092, steel, 0.09, 12)
    }
    // Suspended rubber fenders, tied off at the upper rail.
    for (const z of [1.54, 2.72]) {
      const x = s * (beam(z) + 0.18),
        h = freeboard(z)
      const cy = h - (z < 2 ? 0.159 : 0.293) + s * 0.034
      y.wire(
        [
          [x - s * 0.28, h + 0.95, z - 0.24],
          [x - s * 0.21, h + 0.89, z - 0.156],
          [x, cy + 0.481, z],
          [x, cy + 0.266, z],
        ],
        0.019,
        black,
      )
      y.rod([x, cy, z], [x, cy + 0.474, z], 0.057, rubber)
      y.sphere([x, cy, z], [0.263, 0.433, 0.265], rubber)
      y.rod([x, cy + 0.331, z], [x, cy + 0.402, z], 0.073, iron)
    }
    for (const z of [2.16, 3.63]) {
      const x = s * (beam(z) - 0.1)
      const h = freeboard(z) + 0.957
      const slack = z > 3 ? 0.117 : -0.019
      for (let j = 0; j < (z > 3 ? 7 : 5); j++) {
        const loop: Pt[] = []
        for (let i = 0; i < 20; i++) {
          const a = (TAU * i) / 20
          const phase = a * 2 + j * 0.82 + z * s
          const reach = (1 - Math.cos(a)) * 0.5
          loop.push([
            x + s * (0.084 + 0.024 * j + 0.046 * Math.cos(phase)),
            h + 0.045 - (0.782 + 0.027 * j + slack) * reach + 0.031 * Math.sin(phase),
            z +
              (0.143 + 0.015 * j + 0.127 * reach) * Math.sin(a) +
              0.053 * Math.cos(phase) +
              reach * slack,
          ])
        }
        y.wire(loop, 0.028, j % 3 === 0 ? knot : rope, 28, true, 6)
      }
      for (const side of [-1, 1]) {
        const b = z + side * 0.105
        y.wire(
          [
            [x + s * 0.212, h - 0.13, b],
            [x + s * 0.217, h + 0.094, b],
            [x, h + 0.087, b],
            [x - s * 0.064, h, b],
            [x + s * 0.012, h - 0.114, b],
            [x + s * 0.104, h - 0.149, b],
          ],
          0.022,
          knot,
          19,
          true,
        )
      }
      y.wire(
        [
          [x, h - 0.19, z + 0.34],
          [x, h + 0.065, z + 0.32],
          [x + s * 0.098, h + 0.064, z + 0.22],
          [x + s * 0.174, h - 0.352, z + 0.223],
          [x + s * 0.203, h - 0.754 - slack, z + 0.192],
          [x + s * 0.216, h - 0.941 - slack, z - 0.035],
          [x + s * 0.16, h - 0.816 - slack, z - 0.246],
        ],
        0.022,
        rope,
      )
    }
    // Corner bumpers and underwater exhaust fittings at the transom.
    y.box([s * 1.9, 0.711, 6.285], [0.259, 1.35, 0.245], rubber, 0.102, [0, 0, -s * 0.095])
    y.rod([s * 0.86, 0.046, 6.141], [s * 0.86, 0.046, 6.38], 0.162, steel, 0.168, 14)
    y.rod([s * 0.86, 0.046, 6.382], [s * 0.86, 0.046, 6.399], 0.116, black, 0.116, 14)
    y.box([s * 1.02, 0.53, 6.268], [0.343, 0.127, 0.088], iron, 0.026)
    y.box([s * 1.02, 0.53, 6.319], [0.24, 0.071, 0.027], hot, 0.012)
    // Twin deck floods on short supports with protective visors.
    y.rod([s * 1.36, 1.3, 4.54], [s * 1.36, 2.56, 4.54], 0.032, steel)
    y.rod([s * 1.36, 2.34, 4.54], [s * 2.029, 2.26, 4.54], 0.023, steel)
    y.rod([s * 1.36, 1.343, 4.54], [s * 1.36, 1.438, 4.54], 0.078, iron)
    y.box([s * 1.36, 2.601, 4.494], [0.292, 0.183, 0.169], iron, 0.032, [0.52, 0, 0])
    y.box([s * 1.36, 2.559, 4.585], [0.238, 0.122, 0.035], hot, 0.012, [0.52, 0, 0])
  }
  y.wire(
    [
      [-0.26, 3.48, -6.46],
      [-0.131, 3.56, -6.667],
      [0.131, 3.56, -6.667],
      [0.26, 3.48, -6.46],
    ],
    0.033,
    stainless,
  )
  // Boarding ladder and life ring.
  for (const dx of [0.78, 1.31]) {
    y.wire(
      [
        [dx, 1.22, 5.975],
        [dx, 1.47, 6.12],
        [dx, 1.475, 6.394],
        [dx, 1.354, 6.485],
        [dx, 0.013, 6.383],
      ],
      0.028,
      steel,
    )
    y.rod([dx, 0.42, 6.21], [dx, 0.42, 6.43], 0.028, steel)
  }
  for (let i = 0; i < 5; i++)
    y.rod(
      [0.77, 1.19 - 0.257 * i, 6.482 - 0.019 * i],
      [1.32, 1.19 - 0.257 * i, 6.482 - 0.019 * i],
      0.033,
      steel,
    )
  const center: Pt = [-1.172, 1.965, 6.232]
  y.ring(center, 0.31, 0.089, orange)
  const cord: Pt[] = []
  for (let i = 0; i < 4; i++) {
    const k = (i * TAU) / 4 + 0.52
    y.ring(center, 0.31, 0.091, trim, [0, 0, k], 0.264)
    for (const a of [k, k + 0.261]) {
      const p: Pt = [center[0] + 0.31 * Math.cos(a), center[1] + 0.31 * Math.sin(a), center[2]]
      y.ring(p, 0.092, 0.005, bronze, [Math.PI / 2, k, 0])
    }
  }
  for (let i = 0; i < 32; i++) {
    const a = (i * TAU) / 32,
      r = 0.404 + 0.024 * Math.cos(4 * a)
    cord.push([center[0] + r * Math.cos(a), center[1] + r * Math.sin(a), center[2]])
  }
  y.wire(cord, 0.012, rope, 40, true)
}
