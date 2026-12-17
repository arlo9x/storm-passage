import { Scene, Vector3, WebGLRenderer } from 'three'
import { StormAudio } from './atmosphere/audio.ts'
import { Lightning, type LightningTarget } from './atmosphere/lightning.ts'
import { rain } from './atmosphere/rain.ts'
import { makeSky } from './atmosphere/sky.ts'
import { Spray } from './atmosphere/spray.ts'
import { WaterspoutSystem } from './atmosphere/waterspout.ts'
import { WeatherSystem } from './atmosphere/weather.ts'
import { makeBoat } from './boat/boat.ts'
import { PART_IDS, ShipDamageSystem, type PartId } from './boat/damage.ts'
import { BoatEffects } from './boat/effects.ts'
import { Ocean } from './ocean/grid.ts'
import { Lens } from './render/post.ts'
import { loadMaps, placeLights, worldUniforms } from './render/world.ts'
import { Chase } from './simulation/camera.ts'
import { CinetourDirector } from './simulation/cinetour.ts'
import { Controls } from './simulation/controls.ts'
import { Vessel } from './simulation/vessel.ts'
import { GOAL_CENTER_X, GOAL_CENTER_Z, GOAL_RADIUS, VoyageManager } from './simulation/voyage.ts'
import { SeaMonster } from './world/monster.ts'
import { GameHud } from './ui/hud.ts'

declare function loadingProgress(percent: number): void
const loading = document.getElementById('loading')!
const meter = document.getElementById('progress')!
meter.dataset.started = 'true'
loadingProgress(100)

function showError(error: unknown) {
  console.error(error)
  meter.hidden = true
  document.getElementById('retry')!.hidden = false
}

function reveal(hud: GameHud) {
  hud.reveal()
  loading.classList.add('ready')
  loading.setAttribute('aria-hidden', 'true')
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) loading.remove()
  else window.setTimeout(() => loading.remove(), 350)
}

async function launch() {
  const canvas = document.querySelector('canvas')!
  const renderer = new WebGLRenderer({
    canvas,
    alpha: false,
    antialias: false,
    powerPreference: 'high-performance',
  })
  const compact = matchMedia('(pointer:coarse)').matches
  const hdr =
    renderer.extensions.has('EXT_color_buffer_float') ||
    renderer.extensions.has('EXT_color_buffer_half_float')

  const maps = loadMaps()
  const sound = new StormAudio()
  const world = worldUniforms(await maps)
  const ocean = new Ocean(renderer, world, hdr, compact)
  const vessel = new Vessel()
  const damage = new ShipDamageSystem()
  const boat = makeBoat(world)
  const effects = new BoatEffects(world, compact)
  const spray = new Spray(world, compact)
  const weather = new WeatherSystem()
  const voyage = new VoyageManager()
  const monster = new SeaMonster(world, compact)
  ocean.sea.setMonster(0, -1212, 36, 0)
  ocean.sea.rogue.reset(GOAL_CENTER_X, GOAL_CENTER_Z + GOAL_RADIUS)

  const options = new URLSearchParams(location.search)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const flashes = !reduced && options.get('lightning') !== 'off'
  let seed = crypto.getRandomValues(new Uint32Array(1))[0]
  const storm = new Lightning(world, flashes, seed ^ 0x243f6a88)
  const waterspouts = new WaterspoutSystem(world, seed ^ 0x51a7c3, compact)
  const camera = new Chase()
  const cinetour = new CinetourDirector()
  const post = new Lens(renderer, world, hdr)
  const controls = new Controls(canvas, camera, sound, storm)

  const scene = new Scene()
  scene.add(
    makeSky(world),
    ocean.mesh,
    monster.group,
    boat.group,
    boat.debrisGroup,
    waterspouts.group,
    spray.group,
    effects.group,
    storm.group,
    rain(world, compact),
  )

  const startTime = 2.3
  let time = startTime
  let last = 0
  let megaWaveRumble = 0
  let monsterFlash = 0
  const tmpPt = new Vector3()
  const splashPt = new Vector3()
  const camFwd = new Vector3()
  const targetPool: LightningTarget[] = PART_IDS.map((id) => ({
    id,
    worldPos: new Vector3(),
    localPos: damage.parts[id].localCenter.clone(),
    weight: damage.parts[id].lightningWeight,
  }))

  let hud!: GameHud

  function resetSceneState(runSeed: number) {
    voyage.reset()
    damage.reset()
    weather.reset()
    monster.reset()
    vessel.reset(voyage.start.x, voyage.start.z)
    boat.reset()
    boat.group.visible = true
    effects.clear()
    spray.resetSurface()
    ocean.sea.setMonster(0, -1212, 36, 0)
    ocean.sea.rogue.reset(GOAL_CENTER_X, GOAL_CENTER_Z + GOAL_RADIUS)
    waterspouts.reset(runSeed ^ 0x51a7c3)
    storm.reset(time - startTime)
    monsterFlash = 0
    camera.camera.up.set(0, 1, 0)
    camera.reset()
    camera.resize(Math.max(1, innerWidth) / Math.max(1, innerHeight))
    controls.unpause()
    hud.reset()
    world.uSunny.value = 0
    world.uFade.value = 0
    world.uRainDensity.value = 1
    world.uFirePower.value = 0
    world.uLightState.value.set(1, 1, 1, 1)
    ocean.sea.update(time, 0.05, 0, 0)
    vessel.step(0.05, ocean.sea, { thrust: 0, turn: 0 })
    camera.update(vessel, ocean.sea, 0.05, null)
  }

  function restartVoyage() {
    seed = (seed + 0x9e3779b9) >>> 0
    cinetour.stop(waterspouts)
    damage.cinetourSafeMode = false
    hud.setCinetourPlaying(false)
    resetSceneState(seed)
    canvas.focus({ preventScroll: true })
  }

  function startCinetour() {
    sound.unlock()
    resetSceneState(0x517cc1b7)
    damage.cinetourSafeMode = true
    // Deterministic hand-choreographed waterspout & ship slalom paths along the central corridor
    waterspouts.setupCinetourLayout()
    vessel.speed = 38
    cinetour.start(camera.camera.position)
    hud.setCinetourPlaying(true)
    canvas.focus({ preventScroll: true })
  }

  // Pressing Esc during Cinetour cleanly returns manual control to the player.
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && cinetour.active) {
      cinetour.stop(waterspouts)
      damage.cinetourSafeMode = false
      hud.setCinetourPlaying(false)
      camera.camera.up.set(0, 1, 0)
      camera.resize(Math.max(1, innerWidth) / Math.max(1, innerHeight))
    }
  })

  hud = new GameHud(restartVoyage, startCinetour)

  function resize() {
    const w = Math.max(1, innerWidth),
      h = Math.max(1, innerHeight)
    const scale = Math.min(devicePixelRatio, Math.sqrt((compact ? 1.31e6 : 2.53e6) / (w * h)))
    post.resize(Math.round(w * scale), Math.round(h * scale))
    camera.resize(w / h)
  }
  window.addEventListener('resize', resize)
  resize()

  vessel.reset(voyage.start.x, voyage.start.z)
  for (let i = 6; i > 0; i--) ocean.sea.update(startTime - 0.6 - i * 0.18, 0.18, 0, 0)
  for (let i = 10; i >= 0; i--) {
    const t = startTime - i * 0.05
    ocean.sea.update(t, 0.05, 0, 0)
    vessel.step(0.05, ocean.sea, { thrust: 0, turn: 0 })
    camera.update(vessel, ocean.sea, 0.05, null)
    spray.update(vessel, ocean.sea, camera.camera.position, t, 0.05, 1)
  }

  function addGlobalShake(amount: number) {
    camera.addShake(amount)
    cinetour.addShake(amount)
  }

  function triggerPartDetachment(partId: PartId, t: number) {
    const st = damage.parts[partId]
    const wPos = vessel.local(new Vector3(), st.localCenter.x, st.localCenter.y, st.localCenter.z)
    boat.detachPart(partId, vessel, damage)
    effects.burstExplosion(wPos, vessel.course, 1.35, t)
    addGlobalShake(1.3)
    sound.playExplosion(1.3)
  }

  function tick(ms: number) {
    const first = last === 0
    const delta = first ? 1 / 60 : Math.max(0, Math.min(0.067, (ms - last) * 0.001))
    last = ms
    if (first || controls.needsDraw) {
      const dt = controls.paused ? 0 : delta
      let thunderDelay = 0

      if (first || dt > 0) {
        time += dt
        world.uTime.value = time
        const helm = cinetour.active
          ? cinetour.sampleHelm(dt, vessel, waterspouts, voyage)
          : controls.sample()

        const outcome = voyage.update(dt, vessel.position, damage.isTotallyDestroyed)
        if (outcome.justTriggeredMonster) {
          const waterY = ocean.sea.height(vessel.position.x, vessel.position.z)
          monster.triggerAmbush(vessel.position, vessel.heading, waterY)
          addGlobalShake(1.15)
          spray.burstSplash(monster.anchor, 2.2, time)
        } else if (outcome.justLost) {
          effects.burstExplosion(vessel.position.clone().add(new Vector3(0, 2, 0)), vessel.course, 2.0, time)
          addGlobalShake(2.2)
          sound.playExplosion(1.9)
        }

        const sunny = voyage.sunny
        world.uSunny.value = sunny
        world.uFade.value = voyage.fadeToBlack

        weather.update(time, dt, voyage.progress, sunny, ocean.sea.surge)
        world.uWind.value.copy(weather.wind)
        world.uRainDensity.value = weather.rainDensity
        world.uStorm.value = weather.stormIntensity

        megaWaveRumble = ocean.sea.rogue.update(
          time - startTime,
          dt,
          vessel.position.x,
          vessel.position.z,
          voyage.distanceToGoal,
          sunny,
          voyage.phase === 'monster',
        )
        ocean.sea.update(time, dt, voyage.progress, sunny)

        const anchorWaterY = ocean.sea.height(monster.anchor.x, monster.anchor.z)
        const mState = monster.update(
          time,
          dt,
          voyage.phase,
          voyage.phaseTime,
          voyage.distanceToGoal,
          vessel.position,
          anchorWaterY,
        )
        ocean.sea.setMonster(mState.boilX, mState.boilZ, mState.boilRadius, mState.boilIntensity)

        if (mState.justBreached) {
          sound.playMonsterEmerge()
          addGlobalShake(1.85)
          if (flashes) monsterFlash = 1.45
          // Colossal breaching water curtain bursting around the Leviathan!
          for (let i = 0; i < 4; i++) {
            const ang = (i * Math.PI) / 2 + 0.4
            splashPt.set(
              monster.anchor.x + Math.cos(ang) * 14,
              anchorWaterY + 1.5,
              monster.anchor.z + Math.sin(ang) * 14,
            )
            spray.burstSplash(splashPt, 2.1, time)
          }
        }
        if (mState.justChomped) {
          sound.playMonsterChomp()
          addGlobalShake(2.6)
          if (flashes) monsterFlash = 1.8
          effects.burstExplosion(mState.shipClampPos, vessel.course, 2.15, time)
          spray.burstSplash(mState.shipClampPos, 2.35, time)
          // Crunch and fling intact ship superstructure parts flying outward from the monster's jaws!
          for (const id of ['mast', 'cabin', 'bow', 'stern'] as PartId[]) {
            if (!damage.parts[id].detached) {
              damage.parts[id].detached = true
              damage.parts[id].damage = 1
              boat.detachPart(id, vessel, damage)
            }
          }
        }
        if (mState.justSubmerged) {
          sound.playMonsterSubmerge()
          addGlobalShake(1.25)
          splashPt.set(monster.anchor.x, anchorWaterY + 1.0, monster.anchor.z)
          spray.burstSplash(splashPt, 2.4, time)
        }

        waterspouts.update(
          time,
          dt,
          (x, z) => ocean.sea.height(x, z),
          sunny,
          camera.camera.position,
          vessel.position,
          vessel.course,
          world,
          cinetour.getSyncState(vessel),
        )
        const vortex = waterspouts.sampleForce(vessel.position, sunny)
        const vortexCaptured = vessel.vortexMode !== 'water'

        const handling = damage.getHandlingModifiers()
        vessel.step(dt, ocean.sea, helm, {
          wind: weather.wind,
          headCurrent: 0.7 + voyage.progress * 2.4,
          handling,
          vortex,
          sinking: voyage.phase === 'destroyed',
          monster:
            voyage.phase === 'monster'
              ? {
                  anchorX: monster.anchor.x,
                  anchorZ: monster.anchor.z,
                  clamped: mState.shipClamped,
                  liftY: mState.shipLiftY,
                  pitchTarget: mState.shipPitchTarget,
                  rollTarget: mState.shipRollTarget,
                  clampPos: mState.shipClampPos,
                  clampQuat: mState.shipClampQuat,
                }
              : undefined,
        })

        if (vortexCaptured) addGlobalShake(0.65)
        else if (vortex.proximity > 0.55) addGlobalShake(vortex.proximity * 0.25)

        if (vessel.lastSplashdown) {
          const splash = vessel.lastSplashdown
          spray.burstSplash(splash.position, 1.85, time)
          effects.burstExplosion(splash.position, vessel.course, 0.9, time)
          addGlobalShake(2.1)
          sound.playSplashdown(1.6)
          const reports = damage.applySplashdownImpact(
            splash.impactSpeed,
            splash.pitch,
            splash.roll,
          )
          for (const rep of reports) {
            if (rep.newlyDetached) triggerPartDetachment(rep.partId, time)
          }
        }

        const activeTargets: LightningTarget[] = []
        for (const t of targetPool) {
          const st = damage.parts[t.id as PartId]
          if (st.detached) continue
          vessel.local(t.worldPos, st.localCenter.x, st.localCenter.y, st.localCenter.z)
          activeTargets.push(t)
        }

        camera.camera.getWorldDirection(camFwd)
        let strikeRes = storm.update(
          time - startTime,
          camera.camera.position,
          camFwd,
          vessel.position,
          voyage.phase === 'playing' ? activeTargets : [],
          voyage.progress,
          sunny,
          true,
        )

        // Dramatic lightning backlight flash illuminating the giant shark clearly on breach & chomp!
        if (mState.stage === 'emerge' && flashes) {
          monsterFlash = Math.max(monsterFlash, 0.52)
        }
        if (monsterFlash > 0.005) {
          monsterFlash *= Math.exp(-dt * 2.8)
          world.uFlash.value = Math.max(world.uFlash.value, monsterFlash)
          // Position lightning light source on the camera-front side of the monster so it illuminates the face, teeth & belly!
          const cs = Math.cos(monster.anchorYaw)
          const sn = Math.sin(monster.anchorYaw)
          world.uBolt.value.set(
            monster.anchor.x + cs * 36 - sn * 24,
            monster.baseWaterY + 46,
            monster.anchor.z - sn * 36 - cs * 24,
          )
        }

        // Fire the 2 guaranteed dramatic lightning strikes during Cinetour (plus natural random strikes can also ignite fires!)
        if (cinetour.active && activeTargets.length > 0 && voyage.phase === 'playing') {
          const scripted = cinetour.pollScriptedStrike(vessel, voyage)
          if (scripted) {
            const chosen =
              activeTargets.find((t) => t.id === scripted.partId) ?? activeTargets[0]
            strikeRes = storm.triggerDirectStrike(time - startTime, chosen)
            const rep = damage.applyHit(chosen.id as PartId, scripted.damage, chosen.localPos, true)
            effects.burstExplosion(chosen.worldPos, vessel.course, 1.45, time)
            addGlobalShake(1.65)
            sound.playExplosion(1.35)
            if (rep.newlyDetached) triggerPartDetachment(rep.partId, time)
          } else if (strikeRes.hitPartId && strikeRes.hitWorldPos && strikeRes.hitLocalPos) {
            const hitId = strikeRes.hitPartId as PartId
            const rep = damage.applyHit(hitId, 38, strikeRes.hitLocalPos, true)
            effects.burstExplosion(strikeRes.hitWorldPos, vessel.course, 1.2, time)
            addGlobalShake(1.4)
            sound.playExplosion(1.2)
            if (rep.newlyDetached) triggerPartDetachment(rep.partId, time)
          }
        } else if (
          voyage.phase === 'playing' &&
          strikeRes.hitPartId &&
          strikeRes.hitWorldPos &&
          strikeRes.hitLocalPos
        ) {
          const hitId = strikeRes.hitPartId as PartId
          const strikeDamage = 44 + voyage.progress * 24
          const rep = damage.applyHit(hitId, strikeDamage, strikeRes.hitLocalPos, true)
          effects.burstExplosion(strikeRes.hitWorldPos, vessel.course, 1.25, time)
          addGlobalShake(1.55)
          sound.playExplosion(1.25)
          if (rep.newlyDetached) triggerPartDetachment(rep.partId, time)
        } else if (strikeRes.nearMiss) {
          addGlobalShake(0.55)
        }
        thunderDelay = strikeRes.thunderDelay

        const burnedOff = damage.update(dt, weather.rainDensity, vessel.impact, sunny)
        for (const id of burnedOff) triggerPartDetachment(id, time)

        let brightestFire = 0
        let fireAnchor: Vector3 | null = null
        let totalFire = 0
        if (!mState.shipHidden) {
          for (const id of PART_IDS) {
            const st = damage.parts[id]
            if (st.detached || (st.damage <= 0.15 && !st.onFire)) continue
            vessel.local(tmpPt, st.hitLocal.x, st.hitLocal.y, st.hitLocal.z)
            effects.emitPartDamage(tmpPt, vessel.course, st.damage, st.fireIntensity, time, dt)
            totalFire += st.fireIntensity
            if (st.fireIntensity > brightestFire) {
              brightestFire = st.fireIntensity
              fireAnchor = tmpPt.clone()
            }
          }
        }
        effects.finishFrame(dt, fireAnchor, Math.min(1.3, totalFire), time)
        world.uFirePos.value.copy(effects.fireLightPos)
        world.uFirePower.value = effects.fireLightPower

        boat.updateDebris(dt, ocean.sea, (pos, spd) => {
          spray.burstSplash(pos, Math.min(1.2, spd * 0.08), time)
        })

        const updatedHandling = damage.getHandlingModifiers()
        const lightsAlive = mState.shipHidden ? 0 : 1
        world.uLightState.value.set(
          updatedHandling.searchlight * lightsAlive,
          updatedHandling.cabinLight * lightsAlive,
          updatedHandling.deckPortLight * lightsAlive,
          updatedHandling.deckStbdLight * lightsAlive,
        )

        boat.group.visible = !mState.shipHidden
        boat.update(vessel, damage, time, renderer)
        placeLights(world, vessel)
        ocean.upload(renderer, vessel, time)

        spray.update(vessel, ocean.sea, camera.camera.position, time, dt, weather.rainDensity)
        sound.update(
          time,
          vessel,
          {
            storm: weather.stormIntensity,
            rainDensity: weather.rainDensity,
            gustStrength: weather.gustStrength,
            megaWaveRumble: Math.max(megaWaveRumble, mState.boilIntensity * 0.85),
            vortexIntensity: vortexCaptured ? 1 : vortex.proximity,
            fireIntensity: totalFire,
            sunny,
            fadeToBlack: voyage.fadeToBlack,
          },
          thunderDelay,
          camera.camera,
          storm.mesh.position,
        )

        hud.update(voyage, cinetour.active)
      }

      const monsterCam =
        voyage.phase === 'monster'
          ? {
              anchor: monster.anchor,
              yaw: monster.anchorYaw,
              baseWaterY: monster.baseWaterY,
              phaseTime: voyage.phaseTime,
            }
          : null

      if (cinetour.active) {
        cinetour.updateCamera(camera.camera, vessel, ocean.sea, voyage, delta, monsterCam)
      } else {
        camera.update(vessel, ocean.sea, delta, monsterCam)
      }
      post.render(scene, camera.camera, dt)
    }
    requestAnimationFrame(tick)
  }

  requestAnimationFrame((ms) => {
    try {
      tick(ms)
      reveal(hud)
    } catch (error) {
      showError(error)
    }
  })
}

launch().catch(showError)
