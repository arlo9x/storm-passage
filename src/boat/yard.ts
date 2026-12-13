import {
  BoxGeometry,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  Euler,
  Float32BufferAttribute,
  Matrix4,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector3,
} from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

export type Pt = [number, number, number]
export type Finish = readonly [number, number, number, number?]
export const black: Finish = [0x131820, 0.54, 0.13]
export const rubber: Finish = [0x15181c, 0.63, 0.07]
export const enamel: Finish = [0x192c41, 0.33, 0.24]
export const steel: Finish = [0x8898a2, 0.3, 0.8]
export const iron: Finish = [0x303841, 0.39, 0.69]
export const trim: Finish = [0xc1c1b6, 0.38, 0.27]
export const orange: Finish = [0xdd5119, 0.34, 0.13]
export const bronze: Finish = [0x8f6232, 0.34, 0.69]
export const rope: Finish = [0xb3b49d, 0.89, 0]
export const hot: Finish = [0xffb656, 0.23, 0.04, 14]

export type PartClassifier = (cx: number, cy: number, cz: number) => Yard

// Batch fixed fittings into indexed BufferGeometries. Supports routing primitives
// into modular destructible sub-part yards by centroid when a classifier is active.
export class Yard {
  private xyz: number[] = []
  private normals: number[] = []
  private color: number[] = []
  private material: number[] = []
  private indices: number[] = []
  classifier: PartClassifier | null = null

  private appendGeometry(g: BufferGeometry, finish: Finish) {
    const pos = g.getAttribute('position')
    const normal = g.getAttribute('normal')
    const base = this.xyz.length / 3
    const c = new Color(finish[0])
    for (let i = 0; i < pos.count; i++) {
      this.xyz.push(pos.getX(i), pos.getY(i), pos.getZ(i))
      this.normals.push(normal.getX(i), normal.getY(i), normal.getZ(i))
      this.color.push(c.r, c.g, c.b)
      this.material.push(finish[1], finish[2], finish[3] ?? 0)
    }
    const index = g.getIndex()
    if (index) {
      for (let i = 0; i < index.count; i++) this.indices.push(base + index.getX(i))
    } else {
      for (let i = 0; i < pos.count; i++) this.indices.push(base + i)
    }
  }

  private add(g: BufferGeometry, finish: Finish, p?: Pt, q?: Quaternion, scale?: Pt) {
    if (p)
      g.applyMatrix4(
        new Matrix4().compose(
          new Vector3(...p),
          q ?? new Quaternion(),
          new Vector3(...(scale ?? [1, 1, 1])),
        ),
      )
    let target: Yard = this
    if (this.classifier) {
      const pos = g.getAttribute('position')
      let cx = 0,
        cy = 0,
        cz = 0
      for (let i = 0; i < pos.count; i++) {
        cx += pos.getX(i)
        cy += pos.getY(i)
        cz += pos.getZ(i)
      }
      const inv = 1 / Math.max(1, pos.count)
      target = this.classifier(cx * inv, cy * inv, cz * inv)
    }
    target.appendGeometry(g, finish)
    g.dispose()
  }

  box(p: Pt, size: Pt, finish: Finish, rounding = 0, rotate: Pt = [0, 0, 0]) {
    const g = rounding > 0 ? new RoundedBoxGeometry(...size, 1, rounding) : new BoxGeometry(...size)
    this.add(g, finish, p, new Quaternion().setFromEuler(new Euler(...rotate, 'YXZ')))
  }

  rod(a: Pt, b: Pt, radius: number, finish: Finish, tip = radius, steps = 8) {
    const v = new Vector3(...b).sub(new Vector3(...a))
    const length = v.length()
    if (length < 0.00001) return
    const q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), v.normalize())
    const p: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
    this.add(new CylinderGeometry(tip, radius, length, steps), finish, p, q)
  }

  wire(
    path: Pt[],
    radius: number,
    finish: Finish,
    segments = path.length * 3,
    closed = false,
    sides = 6,
  ) {
    const curve = new CatmullRomCurve3(
      path.map((pt) => new Vector3(...pt)),
      closed,
    )
    this.add(new TubeGeometry(curve, segments, radius, sides, closed), finish)
  }

  sphere(p: Pt, size: Pt, finish: Finish) {
    this.add(new SphereGeometry(1, 16, 10), finish, p, undefined, size)
  }

  ring(p: Pt, r: number, section: number, finish: Finish, rotate: Pt = [0, 0, 0], arc = Math.PI * 2) {
    this.add(
      new TorusGeometry(r, section, 10, Math.max(5, Math.ceil(5.5 * arc)), arc),
      finish,
      p,
      new Quaternion().setFromEuler(new Euler(...rotate)),
    )
  }

  panel(a: Pt[], b: Pt[], finish: Finish, flip = false) {
    const g = new BufferGeometry()
    const pos: number[] = []
    const idx: number[] = []
    for (let i = 0; i < a.length; i++) {
      pos.push(...a[i], ...b[i])
      if (i) {
        const k = (i - 1) * 2
        if (flip) idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3)
        else idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2)
      }
    }
    g.setAttribute('position', new Float32BufferAttribute(pos, 3))
    g.setIndex(idx)
    g.computeVertexNormals()
    this.add(g, finish)
  }

  get vertexCount() {
    return this.xyz.length / 3
  }

  finish() {
    const result = new BufferGeometry()
    result.setAttribute('position', new Float32BufferAttribute(this.xyz, 3))
    result.setAttribute('normal', new Float32BufferAttribute(this.normals, 3))
    result.setAttribute('albedo', new Float32BufferAttribute(this.color, 3))
    result.setAttribute('surface', new Float32BufferAttribute(this.material, 3))
    result.setIndex(this.indices)
    return result
  }
}
