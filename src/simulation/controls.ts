import { touchControls } from './touch.ts'
import { clamp } from './math.ts'
import type { Chase } from './camera.ts'
import type { Helm } from './vessel.ts'
import type { StormAudio } from '../atmosphere/audio.ts'
import type { Lightning } from '../atmosphere/lightning.ts'

type Pointer = { x: number; y: number }

export class Controls {
  readonly helm: Helm = { thrust: 0, turn: 0 }
  private readonly keys = new Set<string>()
  private readonly fingers = new Map<number, Pointer>()
  private readonly touch?: ReturnType<typeof touchControls>
  private hidden = false
  private stopped = false
  private drawUntil = 0
  private lastCursor = 0

  constructor(
    canvas: HTMLCanvasElement,
    camera: Chase,
    sound: StormAudio,
    storm: Lightning,
  ) {
    const wake = () => {
      this.drawUntil = performance.now() + 690
      canvas.classList.remove('idle')
      clearTimeout(this.lastCursor)
      this.lastCursor = window.setTimeout(() => canvas.classList.add('idle'), 2400)
    }
    wake()
    if (
      matchMedia('(pointer: coarse)').matches ||
      new URLSearchParams(location.search).get('controls') === 'touch'
    ) {
      this.touch = touchControls(camera, () => sound.unlock(), wake)
    }
    const resetCamera = () => {
      camera.reset()
      this.touch?.sync()
    }
    const clear = () => {
      this.keys.clear()
      this.fingers.clear()
      this.touch?.clear()
    }
    document.addEventListener('visibilitychange', () => {
      this.hidden = document.hidden
      clear()
      sound.pause(this.paused)
      wake()
    })
    window.addEventListener('blur', clear)
    window.addEventListener('resize', wake)
    window.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const key = event.code
      if (
        ![
          'KeyW',
          'KeyA',
          'KeyS',
          'KeyD',
          'KeyR',
          'KeyF',
          'KeyL',
          'KeyM',
          'Space',
          'ArrowUp',
          'ArrowLeft',
          'ArrowRight',
          'ArrowDown',
          'Escape',
        ].includes(key)
      )
        return
      if (key !== 'Escape') event.preventDefault()
      this.keys.add(key)
      if (event.repeat) return
      wake()
      if (key !== 'KeyM' && key !== 'Escape') sound.unlock()
      switch (key) {
        case 'KeyF':
          if (document.fullscreenElement) void document.exitFullscreen()
          else if (document.fullscreenEnabled) void document.documentElement.requestFullscreen().catch(() => {})
          break
        case 'KeyR':
          resetCamera()
          break
        case 'KeyM':
          sound.toggle()
          break
        case 'KeyL':
          storm.enabled = !storm.enabled
          break
        case 'Space':
          this.stopped = !this.stopped
          sound.pause(this.paused)
          break
      }
    })
    window.addEventListener('keyup', (event) => this.keys.delete(event.code))
    canvas.addEventListener('pointerdown', (e) => {
      wake()
      sound.unlock()
      canvas.focus({ preventScroll: true })
      if (document.pointerLockElement === canvas) return
      canvas.setPointerCapture(e.pointerId)
      this.fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    })
    canvas.addEventListener('pointermove', (e) => {
      wake()
      if (document.pointerLockElement === canvas) {
        camera.pan(e.movementX, e.movementY)
        return
      }
      const p = this.fingers.get(e.pointerId)
      if (!p) return
      const x = e.clientX,
        y = e.clientY
      if (this.fingers.size === 2) {
        for (const [id, b] of this.fingers)
          if (id !== e.pointerId) {
            const old = Math.max(1, Math.hypot(b.x - p.x, b.y - p.y))
            const dist = Math.max(1, Math.hypot(b.x - x, b.y - y))
            camera.zoom(Math.log(old / dist))
            this.touch?.sync()
          }
      } else {
        camera.pan(x - p.x, y - p.y)
      }
      p.x = x
      p.y = y
    })
    const release = (e: PointerEvent) => {
      this.fingers.delete(e.pointerId)
    }
    canvas.addEventListener('pointerup', release)
    canvas.addEventListener('pointercancel', release)
    canvas.addEventListener('lostpointercapture', release)
    canvas.addEventListener('contextmenu', (e) => e.preventDefault())
    canvas.addEventListener('dblclick', () => {
      if (document.pointerLockElement) document.exitPointerLock()
      else if (canvas.requestPointerLock) void canvas.requestPointerLock()?.catch(resetCamera)
      else resetCamera()
    })
    canvas.addEventListener(
      'wheel',
      (e) => {
        wake()
        camera.zoom(e.deltaY * (e.deltaMode === 1 ? 0.037 : 0.00125))
        this.touch?.sync()
        e.preventDefault()
      },
      { passive: false },
    )
  }

  get paused() {
    return this.stopped || this.hidden
  }
  get needsDraw() {
    return !this.paused || performance.now() < this.drawUntil
  }

  unpause() {
    this.stopped = false
  }

  sample() {
    const held = (key: string, arrow: string) => Number(this.keys.has(key) || this.keys.has(arrow))
    this.helm.thrust = clamp(
      held('KeyW', 'ArrowUp') - held('KeyS', 'ArrowDown') + (this.touch?.helm.thrust ?? 0),
      -1,
      1,
    )
    this.helm.turn = clamp(
      held('KeyD', 'ArrowRight') - held('KeyA', 'ArrowLeft') + (this.touch?.helm.turn ?? 0),
      -1,
      1,
    )
    return this.helm
  }
}
