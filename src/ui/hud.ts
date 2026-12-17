import type { VoyageManager } from '../simulation/voyage.ts'

// Minimal UI: sleek Cinetour trigger button + Replay button when finished (zero text panels/stats).
export class GameHud {
  private readonly overlay = document.getElementById('end-overlay')!
  private readonly replayBtn = document.getElementById('replay-btn') as HTMLButtonElement
  private readonly cinetourBtn = document.getElementById('cinetour-btn') as HTMLButtonElement
  private shown = false

  constructor(onReplay: () => void, onCinetour: () => void) {
    this.replayBtn.addEventListener('click', () => {
      onReplay()
    })
    this.cinetourBtn.addEventListener('click', () => {
      onCinetour()
    })
  }

  reveal() {
    this.cinetourBtn.hidden = false
  }

  setCinetourPlaying(playing: boolean) {
    this.cinetourBtn.classList.toggle('playing', playing)
  }

  reset() {
    this.shown = false
    this.overlay.hidden = true
    this.overlay.classList.remove('visible')
  }

  update(voyage: VoyageManager, cinetourActive: boolean) {
    if (voyage.showEndScreen && !this.shown) {
      this.shown = true
      this.overlay.hidden = false
      if (cinetourActive) this.setCinetourPlaying(false)
      requestAnimationFrame(() => this.overlay.classList.add('visible'))
    }
  }
}
