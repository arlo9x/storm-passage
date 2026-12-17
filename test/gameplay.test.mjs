import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PerspectiveCamera, Vector3 } from 'three'
import { PART_IDS, ShipDamageSystem } from '../src/boat/damage.ts'
import { Vessel } from '../src/simulation/vessel.ts'
import { VoyageManager, VOYAGE_DISTANCE } from '../src/simulation/voyage.ts'
import { WeatherSystem } from '../src/atmosphere/weather.ts'
import { Lightning } from '../src/atmosphere/lightning.ts'
import { Chase } from '../src/simulation/camera.ts'
import {
  CINETOUR_MID_CAPTURE_ID,
  CINETOUR_SPOUT_PATHS,
  CinetourDirector,
  initCinetourSpoutPhase,
  stepCinetourSpoutMotion,
} from '../src/simulation/cinetour.ts'
import { Sea } from '../src/ocean/spectrum.ts'
import { randomStream, smooth, TAU } from '../src/simulation/math.ts'

const levelSea = { height: () => 0 }

test('Ship survives losing individual parts with degraded handling, only destroyed when all parts fail', () => {
  const damage = new ShipDamageSystem()
  const full = damage.getHandlingModifiers()
  assert.equal(full.propulsion, 1)
  assert.equal(full.steering, 1)
  assert.equal(damage.isTotallyDestroyed, false)

  // Destroy mast -> ship still runs, searchlight turns off, not game over!
  const mastHit = damage.applyHit('mast', 200)
  assert.equal(mastHit.newlyDetached, true)
  assert.equal(damage.parts.mast.detached, true)
  assert.equal(damage.isTotallyDestroyed, false)
  assert.equal(damage.getHandlingModifiers().searchlight, 0)

  // Damage stern & portHull -> propulsion/steering drop and vessel lists toward port!
  damage.applyHit('stern', 80, undefined, true)
  damage.applyHit('portHull', 85, undefined, true)
  const degraded = damage.getHandlingModifiers()
  assert.ok(degraded.propulsion < 0.78)
  assert.ok(degraded.steering < 0.82)
  assert.ok(degraded.rollBias < -0.05)
  assert.equal(damage.parts.stern.onFire, true)
  assert.equal(damage.isTotallyDestroyed, false)

  // Destroy every remaining part -> only now is the vessel totally destroyed!
  for (const id of PART_IDS) damage.applyHit(id, 300)
  assert.equal(damage.isTotallyDestroyed, true)
  assert.equal(damage.integrity, 0)
})

test('Waterspout captures vessel, lifts it out of water with controls locked, drops in free-fall, and triggers splashdown damage', () => {
  const boat = new Vessel()
  const damage = new ShipDamageSystem()
  boat.reset(0, -300)

  const mockSpout = {
    id: 0,
    baseX: 0,
    baseZ: -300,
    position: new Vector3(0, 0, -300),
    outerRadius: 56,
    coreRadius: 17,
    height: 148,
    spinDir: 1,
    driftSpeed: 0,
    driftAmp: 0,
    driftPhase: 0,
    mesh: null,
  }

  let enteredCapture = false
  let enteredFall = false
  let maxAltitude = 0
  let splash = null

  for (let i = 0; i < 480; i++) {
    const dt = 1 / 30
    const d = Math.hypot(boat.position.x - mockSpout.position.x, boat.position.z - mockSpout.position.z)
    const vortex = {
      pullX: 0,
      pullZ: 0,
      lift: 20,
      proximity: 1,
      inCore: d <= mockSpout.coreRadius,
      spout: mockSpout,
    }
    boat.step(dt, levelSea, { thrust: 1, turn: 1 }, { vortex })
    if (boat.vortexMode === 'captured') {
      enteredCapture = true
      assert.equal(boat.controlLocked, true)
    }
    if (boat.vortexMode === 'falling') {
      enteredFall = true
      assert.equal(boat.controlLocked, true)
    }
    maxAltitude = Math.max(maxAltitude, boat.position.y)
    if (boat.lastSplashdown) {
      splash = boat.lastSplashdown
      break
    }
  }

  assert.equal(enteredCapture, true, 'Boat should be captured by waterspout core')
  assert.equal(enteredFall, true, 'Boat should transition to free-fall after lifting')
  assert.ok(maxAltitude > 36, `Expected boat lifted > 36m high, reached ${maxAltitude}`)
  assert.ok(splash !== null, 'Expected violent splashdown event on water reentry')
  assert.ok(splash.impactSpeed > 18, `Expected hard splashdown speed > 18 m/s, got ${splash.impactSpeed}`)

  const reports = damage.applySplashdownImpact(splash.impactSpeed, splash.pitch, splash.roll)
  assert.ok(reports.length > 0, 'Splashdown must deform/damage real ship parts')
  assert.ok(damage.integrity < 1)
})

test('VoyageManager tracks goal distance, triggers Sea Monster ambush & fade-to-black ending, and resets cleanly', () => {
  const voyage = new VoyageManager()
  const weather = new WeatherSystem()
  const pos = new Vector3(0, 0, 0)

  voyage.update(0.1, pos, false)
  assert.equal(voyage.phase, 'playing')
  assert.equal(Math.round(voyage.distanceToGoal), VOYAGE_DISTANCE)
  assert.equal(voyage.inFinalHundred, false)

  // Inside final 100m
  pos.set(0, 0, -1130)
  voyage.update(0.1, pos, false)
  assert.equal(voyage.inFinalHundred, true)
  assert.equal(voyage.phase, 'playing')

  // Reach ambush zone -> Sea Monster erupts!
  pos.set(0, 0, -1188)
  const res = voyage.update(0.1, pos, false)
  assert.equal(res.justTriggeredMonster, true)
  assert.equal(voyage.phase, 'monster')
  assert.equal(voyage.fadeToBlack, 0)

  // Advance ~5.0 seconds through fast shark fin stalk, breach, chomp, submerge, and fade-to-black:
  // Storm stays active (never turns sunny), fade reaches 1, and replay button appears!
  for (let i = 0; i < 150; i++) {
    voyage.update(1 / 30, pos, false)
    weather.update(10 + i / 30, 1 / 30, voyage.progress, voyage.sunny, 0)
  }
  assert.equal(voyage.sunny, 0, 'Storm should stay dark and raging during monster finale')
  assert.ok(weather.rainDensity > 0.4, `Expected storm rain to persist (${weather.rainDensity})`)
  assert.ok(voyage.fadeToBlack > 0.95, `Expected fade to black near 1 (${voyage.fadeToBlack})`)
  assert.equal(voyage.showEndScreen, true)

  voyage.reset()
  assert.equal(voyage.phase, 'playing')
  assert.equal(voyage.sunny, 0)
  assert.equal(voyage.fadeToBlack, 0)
  assert.equal(voyage.showEndScreen, false)
})

test('Lightning strikes frequently inside camera FOV with balanced lower ship-hit rate', () => {
  const world = {
    uLight: { value: new Vector3(0, 0.2, -1).normalize() },
    uBolt: { value: new Vector3() },
    uFlash: { value: 0 },
  }
  const storm = new Lightning(world, true, 12345)
  const eye = new Vector3(0, 8, -378)
  const camFwd = new Vector3(0.45, -0.05, -0.89).normalize()
  const boatPos = new Vector3(0, 0, -400)
  const targets = [
    { id: 'mast', worldPos: new Vector3(0, 6, -400), localPos: new Vector3(0, 6, 0), weight: 2 },
    { id: 'cabin', worldPos: new Vector3(0, 3, -400), localPos: new Vector3(0, 3, 0), weight: 1 },
  ]
  let totalStrikes = 0
  let shipHits = 0
  let randomInView = 0
  let randomTotal = 0
  const fwdXZ = new Vector3(camFwd.x, 0, camFwd.z).normalize()
  const toBolt = new Vector3()

  for (let i = 0; i < 6000; i++) {
    const res = storm.update(i * 0.1, eye, camFwd, boatPos, targets, 0.5, 0)
    if (res.thunderDelay > 0) {
      totalStrikes++
      if (res.hitPartId) {
        shipHits++
      } else {
        randomTotal++
        toBolt.copy(storm.mesh.position).sub(boatPos)
        toBolt.y = 0
        toBolt.normalize()
        if (toBolt.dot(fwdXZ) > 0.75) randomInView++
      }
    }
  }
  assert.ok(totalStrikes > 180, `Expected frequent lightning (>180 strikes), got ${totalStrikes}`)
  const ratio = shipHits / totalStrikes
  assert.ok(
    ratio > 0.08 && ratio < 0.28,
    `Expected balanced lower ship-hit rate (8%..28%), got ${(ratio * 100).toFixed(1)}%`,
  )
  assert.equal(randomInView, randomTotal, 'All random storm strikes should appear within the camera FOV')
})

test('Monster finale camera swings to dramatic 3/4 broadside vantage framing the breach', () => {
  const boat = new Vessel()
  const cam = new Chase()
  boat.reset(0, -1188)
  cam.update(boat, levelSea, 1 / 30, null)
  const initialDist = cam.camera.position.distanceTo(boat.position)

  const anchor = new Vector3(0, 0, -1195)
  for (let i = 0; i < 90; i++) {
    cam.update(boat, levelSea, 1 / 30, {
      anchor,
      yaw: 0,
      baseWaterY: 0,
      phaseTime: i / 30,
    })
  }
  const monsterDist = cam.camera.position.distanceTo(anchor)
  assert.ok(monsterDist > initialDist * 2.0, `Expected wide 3/4 monster framing (${monsterDist} vs ${initialDist})`)
  assert.ok(cam.camera.position.x > 30, `Expected broadside +X camera offset, got x=${cam.camera.position.x}`)
  assert.ok(cam.camera.position.z < anchor.z - 4, `Expected unobstructed -Z front-3/4 camera side, got z=${cam.camera.position.z}`)
  assert.ok(cam.camera.position.y > 10, `Expected elevated sea clearance, got y=${cam.camera.position.y}`)
})

test('Camera aligns gently via shortest angle after multi-turn waterspout spin and splashdown', () => {
  const boat = new Vessel()
  const cam = new Chase()
  boat.reset(0, -300)
  cam.update(boat, levelSea, 1 / 30, false)

  // Simulate multi-revolution spin (e.g., 4.3 full turns) while airborne, then splash down!
  boat.heading = Math.PI * 8.6
  boat.vortexMode = 'water'

  let totalAngleTurned = 0
  let prevAngle = Math.atan2(
    cam.camera.position.x - boat.position.x,
    cam.camera.position.z - boat.position.z,
  )
  for (let i = 0; i < 120; i++) {
    cam.update(boat, levelSea, 1 / 30, false)
    const ang = Math.atan2(
      cam.camera.position.x - boat.position.x,
      cam.camera.position.z - boat.position.z,
    )
    let step = ang - prevAngle
    while (step > Math.PI) step -= Math.PI * 2
    while (step < -Math.PI) step += Math.PI * 2
    totalAngleTurned += Math.abs(step)
    prevAngle = ang
  }
  assert.ok(
    totalAngleTurned <= Math.PI + 0.08,
    `Expected camera to take shortest gentle turn (<= pi), but spun ${totalAngleTurned.toFixed(2)} rad`,
  )
})

function runCinetourSimulation(useRealStormSea) {
  const boat = new Vessel()
  const damage = new ShipDamageSystem()
  const voyage = new VoyageManager()
  const weather = new WeatherSystem()
  const sea = useRealStormSea ? new Sea() : levelSea
  const director = new CinetourDirector()
  const cam = new PerspectiveCamera(46, 16 / 9, 0.11, 2400)

  const spouts = CINETOUR_SPOUT_PATHS.map((spec) => {
    const phase = initCinetourSpoutPhase(spec)
    return {
      id: spec.id,
      baseX: spec.baseX,
      baseZ: spec.baseZ,
      position: new Vector3(spec.baseX + Math.sin(phase) * spec.driftAmp, 0, spec.baseZ),
      vx: Math.cos(phase) * spec.driftAmp * spec.driftSpeed,
      outerRadius: 50 * spec.scale + 10,
      coreRadius: 15 * spec.scale + 3,
      height: 178,
      spinDir: spec.id % 2 === 0 ? 1 : -1,
      driftSpeed: spec.driftSpeed,
      driftAmp: spec.driftAmp,
      driftPhase: phase,
      phase,
      mesh: null,
    }
  })
  const mockSpoutSystem = {
    spouts,
    clearCinetourLayout() {},
  }

  boat.reset(0, 0)
  boat.speed = 38
  damage.cinetourSafeMode = true
  director.start(new Vector3(4, 3, -18))

  let strikesHit = 0
  let minX = Infinity
  let maxX = -Infinity
  let maxCamY = -Infinity
  let minCamY = Infinity
  let maxAltitude = 0
  let reachedMonsterEnd = false
  let captureZ = null
  let splashDistFromSpout3 = 0
  let maxWaveSideOffset = 0
  const passedSpouts = new Map()
  let prevBoatZ = boat.position.z

  const dt = 1 / 30
  for (let frame = 0; frame < 2600; frame++) {
    const t = frame * dt
    const helm = director.sampleHelm(dt, boat, mockSpoutSystem, voyage)

    if (useRealStormSea) {
      weather.update(t, dt, voyage.progress, voyage.sunny, sea.surge)
      sea.rogue.update(
        t,
        dt,
        boat.position.x,
        boat.position.z,
        voyage.distanceToGoal,
        voyage.sunny,
        voyage.phase === 'monster',
      )
      sea.update(t, dt, voyage.progress, voyage.sunny)
    }

    const sync = director.getSyncState(boat)
    for (let i = 0; i < spouts.length; i++) {
      const sp = spouts[i]
      const { x } = stepCinetourSpoutMotion(sp, CINETOUR_SPOUT_PATHS[i], dt, boat.position, boat.course, sync)
      sp.position.set(x, 0, sp.baseZ)
    }

    let nearest = null
    let bestDist = Infinity
    for (const sp of spouts) {
      const d = Math.hypot(boat.position.x - sp.position.x, boat.position.z - sp.position.z)
      if (d < bestDist) {
        bestDist = d
        nearest = sp
      }
    }
    let vortex = { pullX: 0, pullZ: 0, lift: 0, proximity: 0, inCore: false, spout: nearest }
    if (nearest && bestDist < nearest.outerRadius && voyage.sunny < 0.25) {
      const inv = 1 / Math.max(0.5, bestDist)
      const rx = (nearest.position.x - boat.position.x) * inv
      const rz = (nearest.position.z - boat.position.z) * inv
      const tx = -rz * nearest.spinDir
      const tz = rx * nearest.spinDir
      const s = 1 - smooth(nearest.coreRadius * 0.7, nearest.outerRadius, bestDist)
      vortex = {
        pullX: (rx * (14 + 34 * s) + tx * (12 + 26 * s)) * s,
        pullZ: (rz * (14 + 34 * s) + tz * (12 + 26 * s)) * s,
        lift: 24 * s * s,
        proximity: 1,
        inCore: bestDist <= nearest.coreRadius,
        spout: nearest,
      }
    }

    const wasWater = boat.vortexMode === 'water'
    boat.step(dt, sea, helm, {
      wind: useRealStormSea ? weather.wind : undefined,
      headCurrent: useRealStormSea ? 0.55 + voyage.progress * 0.95 : 0.55,
      handling: damage.getHandlingModifiers(),
      vortex,
    })
    if (wasWater && boat.vortexMode === 'captured' && captureZ === null) {
      captureZ = boat.position.z
    }
    maxAltitude = Math.max(maxAltitude, boat.position.y)

    if (boat.vortexMode === 'water') {
      minX = Math.min(minX, boat.position.x)
      maxX = Math.max(maxX, boat.position.x)
      // Record exact crossing geometry for every non-capture slalom waterspout!
      for (const spec of CINETOUR_SPOUT_PATHS) {
        if (spec.crossDir === 0 || spec.id === CINETOUR_MID_CAPTURE_ID) continue
        if (!passedSpouts.has(spec.id) && prevBoatZ > spec.baseZ && boat.position.z <= spec.baseZ) {
          const sp = spouts[spec.id]
          passedSpouts.set(spec.id, {
            shipX: boat.position.x,
            spoutX: sp.position.x,
            spoutVx: sp.vx,
            clearance: Math.abs(boat.position.x - sp.position.x),
            oppositeSide: (boat.position.x - sp.position.x) * Math.sign(sp.vx) < 0,
          })
        }
      }
      prevBoatZ = boat.position.z
    }

    if (boat.lastSplashdown) {
      const sp3 = spouts[CINETOUR_MID_CAPTURE_ID]
      splashDistFromSpout3 = Math.hypot(
        boat.position.x - sp3.position.x,
        boat.position.z - sp3.position.z,
      )
      damage.applySplashdownImpact(
        boat.lastSplashdown.impactSpeed,
        boat.lastSplashdown.pitch,
        boat.lastSplashdown.roll,
      )
    }

    const strike = director.pollScriptedStrike(boat, voyage)
    if (strike) {
      strikesHit++
      damage.applyHit(strike.partId, strike.damage, undefined, true)
    }

    assert.equal(damage.isTotallyDestroyed, false, 'Ship must never be totally destroyed during Cinetour!')
    voyage.update(dt, boat.position, damage.isTotallyDestroyed)
    director.updateCamera(cam, boat, sea, voyage, dt)

    assert.ok(Number.isFinite(cam.position.x) && Number.isFinite(cam.position.y) && Number.isFinite(cam.position.z))
    maxCamY = Math.max(maxCamY, cam.position.y)
    minCamY = Math.min(minCamY, cam.position.y)
    if (voyage.phase === 'playing' && voyage.distanceToGoal <= 70 && voyage.distanceToGoal >= 28) {
      const dx = cam.position.x - boat.position.x
      const dz = cam.position.z - boat.position.z
      const sideProj = Math.abs(dx * Math.cos(boat.heading) + dz * Math.sin(boat.heading))
      maxWaveSideOffset = Math.max(maxWaveSideOffset, sideProj)
    }

    if (voyage.phase === 'monster' && voyage.showEndScreen) {
      reachedMonsterEnd = true
      break
    }
  }

  return {
    reachedMonsterEnd,
    strikesHit,
    vortexCaptures: director.stats.vortexCaptures,
    captureZ,
    maxAltitude,
    minX,
    maxX,
    maxCamY,
    minCamY,
    splashDistFromSpout3,
    maxWaveSideOffset,
    passedSpouts,
  }
}

test('Cinetour weaves opposite every waterspout, gets caught once at mid-map, and ends with the Sea Monster chomp (flat & real storm sea)', () => {
  for (const useRealStormSea of [false, true]) {
    const label = useRealStormSea ? 'real storm sea' : 'flat sea'
    const res = runCinetourSimulation(useRealStormSea)

    assert.equal(res.reachedMonsterEnd, true, `[${label}] Cinetour must reach the Sea Monster finale`)
    assert.equal(res.strikesHit, 2, `[${label}] Expected 2 scripted lightning hits, got ${res.strikesHit}`)
    assert.equal(res.vortexCaptures, 1, `[${label}] Expected exactly 1 mid-map waterspout capture, got ${res.vortexCaptures}`)
    assert.ok(
      res.captureZ !== null && res.captureZ <= -540 && res.captureZ >= -650,
      `[${label}] Expected capture near mid-map (-650..-540), got z=${res.captureZ}`,
    )
    assert.ok(
      res.splashDistFromSpout3 > 65,
      `[${label}] Expected vessel flung far clear of capturing spout (>65m), landed ${res.splashDistFromSpout3.toFixed(1)}m away`,
    )
    assert.ok(
      res.maxWaveSideOffset > 20,
      `[${label}] Expected camera to swing sideways broadside when sliding down final wave (>20m), got ${res.maxWaveSideOffset.toFixed(1)}m`,
    )
    assert.ok(res.maxAltitude > 36, `[${label}] Expected high tornado lift (>36m), got ${res.maxAltitude.toFixed(1)}m`)
    assert.ok(res.minX < -28 && res.maxX > 28, `[${label}] Expected clear left-right slalom weave (minX=${res.minX.toFixed(0)}, maxX=${res.maxX.toFixed(0)})`)
    assert.ok(Math.max(Math.abs(res.minX), Math.abs(res.maxX)) < 110, `[${label}] Expected ship inside central corridor`)
    assert.ok(res.maxCamY > 28, `[${label}] Expected high aerial camera (>28m), got ${res.maxCamY}`)
    assert.ok(res.minCamY < 5.0, `[${label}] Expected low water-level camera (<5m), got ${res.minCamY}`)

    for (const [id, info] of res.passedSpouts.entries()) {
      assert.equal(
        info.oppositeSide,
        true,
        `[${label}] Spout #${id}: ship must pass OPPOSITE to spout velocity (shipX=${info.shipX.toFixed(1)}, spoutX=${info.spoutX.toFixed(1)}, vx=${info.spoutVx.toFixed(1)})`,
      )
    }
    assert.equal(res.passedSpouts.size, 6, `[${label}] Expected all 6 non-capture slalom waterspouts passed cleanly`)
  }
})
