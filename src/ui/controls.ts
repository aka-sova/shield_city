import { Vector2 } from 'three';
import type { CameraRig } from '../render/cameraRig';
import type { Command } from './command';
import type { Hud } from './hud';
import type { Inspector } from './inspector';

const PAN_KEYS: Record<string, [right: number, forward: number]> = {
  KeyW: [0, 1],
  ArrowUp: [0, 1],
  KeyS: [0, -1],
  ArrowDown: [0, -1],
  KeyA: [-1, 0],
  ArrowLeft: [-1, 0],
  KeyD: [1, 0],
  ArrowRight: [1, 0],
};

/** A click may move the mouse by fewer pixels than this. */
const CLICK_DISTANCE = 6;

/** Mouse and keyboard. Returns a function that applies held keys every frame. */
export function attachControls(
  canvas: HTMLCanvasElement,
  rig: CameraRig,
  hud: Hud,
  command: Command,
  inspector: Inspector,
): (dt: number) => void {
  const cursorOf = (e: MouseEvent) =>
    new Vector2((e.clientX / canvas.clientWidth) * 2 - 1, 1 - (e.clientY / canvas.clientHeight) * 2);
  let mode: 'pan' | 'look' | null = null;
  /** How far the mouse moved since the button was pressed; a click hardly moves it. */
  let moved = 0;

  canvas.addEventListener('pointerdown', (e) => {
    if (mode) return;
    mode = e.button === 0 && !e.ctrlKey ? 'pan' : 'look';
    moved = 0;
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('dragging');
    if (mode === 'pan') rig.startDrag(cursorOf(e));
  });
  canvas.addEventListener('pointermove', (e) => {
    command.hover(cursorOf(e));
    moved += Math.abs(e.movementX) + Math.abs(e.movementY);
    inspector.hover(mode && moved >= CLICK_DISTANCE ? null : cursorOf(e));
    const dx = e.movementX / canvas.clientHeight;
    const dy = e.movementY / canvas.clientHeight;
    if (mode === 'pan') rig.drag(cursorOf(e), dx, dy);
    else if (mode === 'look') rig.rotate(dx * 3.2, dy * 95);
  });
  const release = () => {
    mode = null;
    rig.endDrag();
    canvas.classList.remove('dragging');
  };
  canvas.addEventListener('pointerup', (e) => {
    if (mode === 'pan' && moved < CLICK_DISTANCE) command.click(cursorOf(e));
    release();
  });
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', () => inspector.hover(null));
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const pixels = e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 33 : 1);
      rig.zoom(Math.exp(Math.min(Math.max(pixels, -240), 240) * 0.0026), cursorOf(e));
    },
    { passive: false },
  );

  const held = new Set<string>();
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    held.add(e.code);
    if (e.repeat) return;
    const level = ['Digit1', 'Digit2', 'Digit3', 'Digit4'].indexOf(e.code);
    if (level >= 0) rig.flyTo(hud.levels[hud.levels.length - 1 - level]);
    else if (e.code === 'Escape') command.escape();
    else if (e.code === 'KeyI') hud.toggleStats();
    else if (e.code === 'KeyM') hud.toggleMinimap();
    else if (e.code === 'KeyO') hud.toggleSettings();
    else if (e.code === 'KeyT') hud.nextTimeOfDay();
    else if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement || e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      hud.togglePause();
    }
  });
  window.addEventListener('keyup', (e) => held.delete(e.code));
  window.addEventListener('blur', () => held.clear());

  return (dt) => {
    for (const code of held) {
      const pan = PAN_KEYS[code];
      if (pan) rig.pan(pan[0] * rig.distance * 0.7 * dt, pan[1] * rig.distance * 0.7 * dt);
      else if (code === 'KeyQ') rig.rotate(-1.2 * dt, 0);
      else if (code === 'KeyE') rig.rotate(1.2 * dt, 0);
      else if (code === 'KeyR') rig.rotate(0, 32 * dt);
      else if (code === 'KeyF') rig.rotate(0, -32 * dt);
      else if (code === 'Equal' || code === 'NumpadAdd') rig.zoom(Math.exp(-1.8 * dt), null);
      else if (code === 'Minus' || code === 'NumpadSubtract') rig.zoom(Math.exp(1.8 * dt), null);
    }
  };
}
