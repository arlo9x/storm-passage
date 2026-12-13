# Storm Passage

> This project is a fork of [heldeneye/storm-passage](https://github.com/heldeneye/storm-passage), expanded with a Treasure Island survival voyage, waterspouts, modular ship damage, and a cinematic **Cinetour** mode.

[**Play in your browser**](https://arlo9x.github.io/storm-passage/)

Pilot a boat through a raging storm at sea to reach Treasure Island in this 3D browser game. Dodge moving waterspouts, survive damaging lightning strikes and escalating head-on waves, crest the final mega-wave wall, or click **Cinetour** to watch a scripted cinematic voyage.

## Preview

https://github.com/user-attachments/assets/34fef485-d919-4ff1-ad47-4452a3c3f353

[![A small boat crossing rough seas as lightning strikes in the distance](docs/storm-horizon.jpg)](https://arlo9x.github.io/storm-passage/)

## Controls

- **Desktop** — Use WASD or the arrow keys to steer and control speed. Drag to look around and scroll to zoom. Press **R** to reset, **Space** to pause, **M** to mute, **F** for fullscreen, and **Esc** to exit Cinetour.
- **Mobile** — Use the left joystick to steer and control speed. Swipe to look around and slide along the right edge to zoom.
- **Cinetour** — Click **Cinetour** in the top-right corner to play a scripted multi-camera cinematic run to Treasure Island.

## Run locally

Use Node.js 24 and a browser that supports WebGL 2.

```sh
npm ci
npm run dev
```

Use `npm test` to run the test suite. For offline play, run `npm run build` and open `dist/index.html` in your browser.
