import { Vector3 } from 'three'
import { clamp, damp, smooth } from '../simulation/math.ts'

export class WeatherSystem {
  readonly wind = new Vector3(-2.5, -0.4, 9.5)
  rainDensity = 1
  stormIntensity = 0.45
  gustStrength = 0
  gustCross = 0

  reset() {
    this.wind.set(-2.5, -0.4, 9.5)
    this.rainDensity = 1
    this.stormIntensity = 0.45
    this.gustStrength = 0
    this.gustCross = 0
  }

  update(t: number, dt: number, progress: number, sunny: number, surge: number) {
    const p = clamp(progress, 0, 1)
    const s = clamp(sunny, 0, 1)
    const stormActive = 1 - s

    // Periodic violent wind gusts that push the hull sideways and intensify rain.
    const gustWave =
      0.5 +
      0.34 * Math.sin(t * 0.43 + 0.6) +
      0.24 * Math.sin(t * 1.17 - 1.3) +
      0.16 * Math.cos(t * 2.13 + 0.4)
    const gustPulse = smooth(0.55, 1.08, gustWave)
    const targetGust = (0.28 + 0.72 * gustPulse) * (0.55 + 0.75 * p) * stormActive
    this.gustStrength = damp(this.gustStrength, targetGust, 2.4, dt)

    // Crosswind direction oscillates between port and starboard squalls.
    const crossDir = Math.sin(t * 0.27 + 0.4) * 0.75 + Math.cos(t * 0.69) * 0.45
    this.gustCross = damp(this.gustCross, crossDir * (5.5 + 11.5 * this.gustStrength) * stormActive, 2.2, dt)

    // Headwind blows directly from destination (-Z) toward +Z, opposing the vessel.
    const headWind = (7.2 + 9.8 * p + 8.5 * this.gustStrength) * stormActive + 1.1 * s
    const targetWindX = this.gustCross - 1.8 * stormActive
    const targetWindY = -0.35 - 0.55 * this.gustStrength * stormActive
    this.wind.set(
      damp(this.wind.x, targetWindX, 3.2, dt),
      damp(this.wind.y, targetWindY, 3.2, dt),
      damp(this.wind.z, headWind, 3.2, dt),
    )

    // Dynamic rain squalls: sheets of heavy rain that completely clear when sunny.
    const rainSquall = 0.78 + 0.48 * Math.sin(t * 0.34 + 1.2) + 0.32 * surge + 0.55 * this.gustStrength
    const targetRain = clamp(rainSquall * (0.75 + 0.65 * p), 0.55, 2.15) * (1 - smooth(0, 0.72, s))
    this.rainDensity = damp(this.rainDensity, targetRain, 2.8, dt)

    const targetStorm = clamp((0.36 + 0.44 * p + 0.28 * this.gustStrength + 0.14 * surge) * stormActive, 0, 1)
    this.stormIntensity = damp(this.stormIntensity, targetStorm, 2.2, dt)
  }
}
