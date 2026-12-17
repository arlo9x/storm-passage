import { clamp, damp, smooth } from '../simulation/math.ts'

// Final Mega-Wave challenge: forms early on the horizon (from ~520m out) and
// rises smoothly and steadily as the player approaches, reaching its colossal
// peak inside the final 100m before Treasure Island.
export class RogueWave {
  x = 0
  z = -1200
  // Normal points toward -Z so d < 0 is the steep breaking face facing +Z (oncoming boat).
  nx = 0
  nz = -1
  distance = -40
  amplitude = 0
  phase = 0
  active = false
  triggered = false
  private peak = 48
  private travelSpeed = 13.5

  reset(islandX = 0, islandShoreZ = -1200) {
    this.x = islandX
    this.z = islandShoreZ
    this.nx = 0
    this.nz = -1
    this.distance = -36
    this.amplitude = 0
    this.phase = 0
    this.active = false
    this.triggered = false
  }

  update(
    t: number,
    dt: number,
    boatX: number,
    boatZ: number,
    distanceToGoal: number,
    calm = 0,
    collapse = false,
  ) {
    this.phase = t * 0.48
    if (calm > 0.01 || collapse) {
      const rate = collapse ? 3.6 : 2.6 + calm * 5
      this.amplitude *= Math.exp(-dt * rate)
      if (this.amplitude < 0.05) {
        this.amplitude = 0
        this.active = false
      }
      return 0
    }

    // Begin forming early (~540m from island) so the player sees the giant wall looming
    // in the distance and steadily towering higher as they approach the final 100m!
    const earlyBuild = smooth(540, 95, distanceToGoal)
    if (earlyBuild <= 0.001) {
      this.amplitude = damp(this.amplitude, 0, 2.5, dt)
      this.active = this.amplitude > 0.2
      this.distance = -32
      return 0
    }

    this.active = true
    this.x = damp(this.x, boatX * 0.25, 0.5, dt)

    if (distanceToGoal > 125) {
      // While approaching from 540m -> 125m, the colossal wave swells steadily right in front
      // of the island's outer approach (~32m..68m offshore) so it visibly looms larger & larger!
      const loomingOffset = -32 - 34 * smooth(420, 125, distanceToGoal)
      this.distance = damp(this.distance, loomingOffset, 1.4, dt)
      const targetAmp = this.peak * (0.14 + 0.54 * earlyBuild)
      this.amplitude = damp(this.amplitude, targetAmp, 1.8, dt)
    } else {
      // Entering the final ~125m -> 100m zone: unleash the towering mega-wave rolling head-on (+Z)!
      this.triggered = true
      this.distance -= this.travelSpeed * dt

      // Smooth rise to full colossal height across the 100m zone, then gentle decay once well past the boat.
      const crestGrowth = smooth(-20, -68, this.distance)
      const crestDecay = 1 - smooth(-230, -350, this.distance)
      const targetAmp = this.peak * (0.62 + 0.38 * crestGrowth) * crestDecay
      this.amplitude = damp(this.amplitude, targetAmp, 2.4, dt)

      // If the player got pushed back and the wave has completely dissipated behind them,
      // gently reform a new wave at the island edge with zero snap.
      if (this.distance < -350) {
        this.distance = -24
        this.amplitude = 0
      }
    }

    const along = (boatX - this.x) * this.nx + (boatZ - this.z) * this.nz
    const d = along - this.distance
    const proximity = 1 - smooth(24, 180, Math.abs(d))
    const crestRoar = Math.exp(-((d + 16) ** 2) / 4200)
    return clamp(0.18 * proximity + 0.82 * crestRoar, 0, 1) * smooth(5, 38, this.amplitude)
  }

  bend(s: number) {
    return 7.5 * Math.sin(0.022 * s + this.phase * 0.45) + 2.4 * Math.sin(0.068 * s - this.phase)
  }

  velocity(x: number, z: number) {
    if (!this.amplitude) return 0
    return (
      (this.height(x + this.nx, z + this.nz) - this.height(x - this.nx, z - this.nz)) *
      (this.travelSpeed * 0.5)
    )
  }

  height(x: number, z: number) {
    if (!this.amplitude) return 0
    const dx = x - this.x,
      dz = z - this.z
    const s = dz * this.nx - dx * this.nz
    const d = dx * this.nx + dz * this.nz - this.distance + this.bend(s)
    if (d < -190 || d > 290) return 0
    const ridge =
      0.96 +
      0.085 * Math.sin(s * 0.028 - this.phase * 0.55) +
      0.028 * Math.sin(s * 0.09 + this.phase)
    const a = d / (d < 0 ? 38 : 70)
    const b = (d + 64) / 32
    const c = (d - 108) / 48
    return (
      this.amplitude *
      (ridge * Math.exp(-a * a) - 0.135 * Math.exp(-b * b) - 0.058 * Math.exp(-c * c))
    )
  }
}
