import { CameraRig } from './render/cameraRig';
import { WorldView } from './render/worldView';
import { Settings } from './settings';
import { Simulation } from './sim/simulation';
import { Command } from './ui/command';
import { attachControls } from './ui/controls';
import { createLevels, Hud } from './ui/hud';
import { Inspector } from './ui/inspector';
import { Minimap } from './ui/minimap';

function start(): void {
  const canvas = document.getElementById('world') as HTMLCanvasElement;
  const loading = document.getElementById('loading')!;
  const sim = new Simulation(undefined, Date.now() % 2 ** 31);
  const settings = new Settings();
  const rig = new CameraRig(sim);
  const levels = createLevels(sim);
  let view: WorldView;
  try {
    view = new WorldView(canvas, sim, rig, settings);
  } catch (error) {
    console.error(error);
    loading.textContent = 'Shield City needs WebGL 2. Try a current browser with hardware acceleration turned on.';
    return;
  }
  const hud = new Hud(sim, rig, levels, settings);
  const inspector = new Inspector(sim, rig, hud, canvas);
  const command = new Command(sim, rig, hud, canvas, inspector);
  const minimap = new Minimap(sim, rig, command, inspector, settings);
  const applyKeys = attachControls(canvas, rig, hud, command, inspector);

  const resize = () => view.resize(window.innerWidth, window.innerHeight);
  window.addEventListener('resize', resize);
  resize();

  const [space, , city] = levels;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    rig.jumpTo(city);
  } else {
    rig.jumpTo(space);
    rig.flyTo(city, 6);
  }

  let last = performance.now();
  let frames = 0;
  let sinceStats = 0;
  const frame = (now: number) => {
    const dt = (now - last) / 1000;
    last = now;
    const step = Math.min(dt, 0.1);
    applyKeys(step);
    rig.update(step);
    const blend = sim.advance(dt);
    command.update();
    inspector.update(command.isPlacing);
    view.render(blend, dt, command.plan, inspector.selected);
    hud.update();
    minimap.update(now);
    frames++;
    sinceStats += dt;
    if (sinceStats > 0.5) {
      const { calls, triangles } = view.renderer.info.render;
      hud.showStats(
        `${Math.round(frames / sinceStats)} fps  ${calls} draws  ${(triangles / 1e6).toFixed(2)}M triangles\n` +
          `${sim.city.buildings.length} buildings  ${sim.traffic.count} vehicles  scale ${view.renderer.getPixelRatio().toFixed(2)}`,
      );
      frames = sinceStats = 0;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  requestAnimationFrame(() => loading.classList.add('done'));
  if (import.meta.env.DEV) Object.assign(window, { game: { sim, rig, view, hud, command, inspector, minimap, settings } });
}

// Let the browser paint the loading message before the heavy work starts.
requestAnimationFrame(() => setTimeout(start));
