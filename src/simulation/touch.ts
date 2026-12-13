import type { Chase } from './camera.ts'
import { clamp } from './math.ts'
import type { Helm } from './vessel.ts'

function drag(
  element: HTMLElement,
  move: (e: PointerEvent, bounds: DOMRect) => void,
  release?: () => void,
) {
  let pointer: number | null = null
  let bounds: DOMRect
  const reset = () => {
    pointer = null
    element.classList.remove('live')
    release?.()
  }
  element.addEventListener('pointerdown', (e) => {
    if (pointer !== null || e.button !== 0) return
    pointer = e.pointerId
    element.setPointerCapture(pointer)
    bounds = element.getBoundingClientRect()
    element.classList.add('live')
    move(e, bounds)
  })
  element.addEventListener('pointermove', (e) => {
    if (e.pointerId === pointer) move(e, bounds)
  })
  const end = (e: PointerEvent) => {
    if (e.pointerId === pointer) reset()
  }
  element.addEventListener('pointerup', end)
  element.addEventListener('pointercancel', end)
  element.addEventListener('lostpointercapture', end)
  return reset
}

export function touchControls(camera: Chase, unlock: () => void, wake: () => void) {
  const panel = document.getElementById('touch')!
  const stick = document.getElementById('stick')!
  const track = document.getElementById('slider')!
  const [closer, farther] = panel.querySelectorAll('#zoom button')
  const helm: Helm = { turn: 0, thrust: 0 }

  const resetStick = drag(
    stick,
    (e, box) => {
      const x = e.clientX - box.left - box.width / 2
      const y = e.clientY - box.top - box.height / 2
      const length = Math.hypot(x, y)
      const radius = box.width * 0.35
      const scale = Math.min(1, radius / Math.max(1, length))
      stick.style.setProperty('--x', x * scale + 'px')
      stick.style.setProperty('--y', y * scale + 'px')
      const power = clamp((length - 5) / (radius - 5), 0, 1) / Math.max(1, length)
      helm.turn = x * power
      helm.thrust = -y * power
    },
    () => {
      helm.turn = helm.thrust = 0
      stick.style.removeProperty('--x')
      stick.style.removeProperty('--y')
    },
  )

  for (let i = 0; i <= 24; i++) track.append(document.createElement('i'))
  const sync = () => {
    const percent = Math.round(camera.zoomRatio * 1000) / 10
    track.style.setProperty('--zoom', percent + '%')
    track.setAttribute('aria-valuenow', String(percent))
  }
  const setZoom = (ratio: number) => {
    camera.zoomRatio = ratio
    sync()
    wake()
  }
  const resetZoom = drag(track, (e, box) => {
    setZoom((box.bottom - e.clientY) / box.height)
  })
  closer.addEventListener('click', () => setZoom(camera.zoomRatio + 0.1))
  farther.addEventListener('click', () => setZoom(camera.zoomRatio - 0.1))
  panel.addEventListener('pointerdown', unlock)
  panel.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && e.target !== track) e.stopPropagation()
    if (e.target !== track) return
    const step: Record<string, number> = {
      ArrowUp: 0.05,
      ArrowRight: 0.05,
      ArrowDown: -0.05,
      ArrowLeft: -0.05,
      Home: -1,
      End: 1,
    }
    if (!Object.hasOwn(step, e.key)) return
    e.preventDefault()
    e.stopPropagation()
    setZoom(camera.zoomRatio + step[e.key])
  })
  const clear = () => {
    resetStick()
    resetZoom()
  }
  window.addEventListener('resize', clear)
  sync()
  panel.hidden = false
  return { helm, clear, sync }
}
