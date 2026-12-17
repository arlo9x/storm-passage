import { test } from 'node:test'
import assert from 'node:assert/strict'
import { N, Sea } from '../src/ocean/spectrum.ts'
import { Chase } from '../src/simulation/camera.ts'
import { Vessel } from '../src/simulation/vessel.ts'
import { Wash } from '../src/ocean/wake.ts'
import { Vector3, Vector4 } from 'three'

const levelSea = { height: () => 0 }

test('Camera zoom ratio, wheel/pinch scaling, and reset remain consistent', () => {
  const camera = new Chase()
  const initial = camera.zoomRatio
  assert.ok(initial > 0.45 && initial < 0.7)
  camera.zoomRatio = -0.2
  assert.equal(camera.zoomRatio, 0)
  camera.zoomRatio = 0.73
  assert.ok(Math.abs(camera.zoomRatio - 0.73) < 1e-12)
  camera.zoomRatio = 1.2
  assert.ok(Math.abs(camera.zoomRatio - 1) < 1e-12)
  camera.reset()
  assert.equal(camera.zoomRatio, initial)
})

test('Cubic sampling wraps both axes and matches the shader basis at a crest', () => {
  const { swell } = new Sea()
  const span = swell.band.span
  const halfCell = span / (2 * N)
  swell.data[0] = 9
  assert.ok(Math.abs(swell.smoothHeight(0, 0) - 4) < 1e-9)
  assert.ok(Math.abs(swell.smoothHeight(span, -span) - 4) < 1e-9)
  assert.equal(swell.smoothHeight(halfCell, 0), swell.smoothHeight(-halfCell, 0))
  for (let i = 1; i < swell.data.length; i += 4) swell.data[i] = halfCell
  assert.ok(Math.abs(swell.smoothHeight(halfCell, 0) - 4) < 1e-9)
})

test('Wash stays behind in world space, then clears when the propeller stops', () => {
  const boat = new Vessel()
  const wash = new Wash()
  const pos = new Vector3()
  const world = { uStern: { value: pos }, uAxis: { value: new Vector4(1, 0, 8, 0) } }
  const pic = wash.texture.image
  const strength = (x, z) => {
    const i = Math.floor((x - wash.origin.x) * pic.width * wash.invSize)
    const j = Math.floor((z - wash.origin.y) * pic.height * wash.invSize)
    return pic.data[(j * pic.width + i) * 4]
  }
  wash.update(0, boat, world)
  assert.ok(strength(0, 8) > 100)
  assert.equal(strength(0, -12), 0)
  pos.set(8, 0, -12)
  world.uAxis.value.set(0, 1, 8, 0)
  wash.update(1, boat, world)
  assert.ok(strength(0, 8) > 50 && strength(8, -12) > 180)
  boat.speed = 0
  wash.update(14, boat, world)
  assert.ok(pic.data.every((v) => v === 0))
})

test('Wave difficulty escalates with voyage progress and calms smoothly on sunny victory', () => {
  const sea = new Sea()
  const rms = (band) => {
    const heights = band.data.filter((_, i) => i % 4 === 0)
    return Math.sqrt(heights.reduce((sum, h) => sum + h * h, 0) / heights.length)
  }
  sea.update(1.5, 1 / 60, 0, 0)
  const startRms = rms(sea.swell)
  sea.update(1.5, 1 / 60, 1, 0)
  const hardRms = rms(sea.swell)
  sea.update(1.5, 1 / 60, 1, 1)
  const calmRms = rms(sea.swell)

  assert.ok(hardRms > startRms * 1.4, `Expected harder waves (${hardRms}) > start (${startRms})`)
  assert.ok(calmRms < startRms * 0.2, `Expected calm victory sea (${calmRms}) << storm (${startRms})`)

  // Monster breach zone coordinates update cleanly without flattening storm waves.
  sea.setMonster(12, -1210, 44, 1.4)
  assert.equal(sea.monsterX, 12)
  assert.equal(sea.monsterZ, -1210)
  assert.equal(sea.monsterRadius, 44)
  assert.equal(sea.monsterBoil, 1.4)
})

test('Final Mega-Wave forms gradually from afar, grows smoothly on approach, peaks inside 100m, and calms on victory', () => {
  const sea = new Sea()
  sea.rogue.reset(0, -1200)
  // Very far (>600m): completely dormant
  sea.rogue.update(5, 1 / 30, 0, -400, 800, 0)
  assert.equal(sea.rogue.active, false)
  assert.equal(sea.rogue.amplitude, 0)

  // Approaching from 360m -> builds up smoothly and visibly well before 100m!
  for (let i = 0; i < 60; i++) sea.rogue.update(6 + i / 30, 1 / 30, 0, -840, 360, 0)
  const midAmp = sea.rogue.amplitude
  assert.ok(midAmp > 6 && midAmp < 28, `Expected gradual mid-distance wave (6..28m), got ${midAmp}`)

  // Closer at 180m -> grows significantly taller!
  for (let i = 0; i < 60; i++) sea.rogue.update(8 + i / 30, 1 / 30, 0, -1020, 180, 0)
  const nearAmp = sea.rogue.amplitude
  assert.ok(nearAmp > midAmp * 1.25, `Expected near wave (${nearAmp}) taller than mid (${midAmp})`)

  // Entering final 100m -> rolls head-on (+Z) and peaks at colossal height!
  let peakAmp = 0
  let prevDist = Infinity
  for (let i = 0; i < 150; i++) {
    sea.rogue.update(10 + i / 30, 1 / 30, 0, -1115, 85, 0)
    assert.equal(sea.rogue.active, true)
    assert.ok(sea.rogue.distance < prevDist)
    prevDist = sea.rogue.distance
    peakAmp = Math.max(peakAmp, sea.rogue.amplitude)
  }
  assert.ok(peakAmp > 38, `Expected huge final wave (>38m), got ${peakAmp}`)

  // Sunny victory collapses the mega-wave cleanly
  for (let i = 0; i < 60; i++) sea.rogue.update(16 + i / 30, 1 / 30, 0, -1195, 5, 1)
  assert.ok(sea.rogue.amplitude < 0.5)
})

test('Responsive steering and full normal throttle reaches high max speed without Shift', () => {
  const boat = new Vessel()
  boat.reset(0, 0)
  for (let i = 0; i < 320; i++) {
    boat.step(1 / 60, levelSea, { thrust: 1, turn: 0 })
  }
  // Full normal throttle now achieves the former Shift-Boost top speed (~52 m/s)!
  assert.ok(boat.speed > 48, `Expected full throttle top speed > 48 m/s, got ${boat.speed}`)

  // Agile left/right steering
  const left = new Vessel(),
    right = new Vessel()
  left.reset(0, 0)
  right.reset(0, 0)
  for (let i = 0; i < 90; i++) {
    left.step(1 / 60, levelSea, { thrust: 1, turn: -1 })
    right.step(1 / 60, levelSea, { thrust: 1, turn: 1 })
  }
  assert.ok(left.heading < -1.1 && right.heading > 1.1)
})

test('Storm waves keep hull finite and camera above water with level horizon', () => {
  const sea = new Sea()
  const boat = new Vessel()
  const orbit = new Chase()
  const up = new Vector3()
  boat.reset(0, 0)
  for (let frame = 0; frame < 420; frame++) {
    const t = 2.3 + frame / 30
    sea.update(t, 1 / 30, 0.75, 0)
    boat.step(1 / 30, sea, { thrust: 1, turn: Math.sin(0.03 * frame) * 0.4 })
    orbit.update(boat, sea, 1 / 30, null)
    const c = orbit.camera
    assert.ok(c.position.y > sea.height(c.position.x, c.position.z) + 0.8)
    assert.ok(Math.abs(up.set(1, 0, 0).applyQuaternion(c.quaternion).y) < 1e-6)
    assert.ok(Number.isFinite(boat.position.y))
  }
})
