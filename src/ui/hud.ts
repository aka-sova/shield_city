import { Vector3 } from 'three';
import { curvatureDrop } from '../render/atmosphere';
import { MAX_DISTANCE, MIN_DISTANCE, type CameraRig, type View } from '../render/cameraRig';
import type { Simulation } from '../sim/simulation';
import { DOWNTOWN, SETTLEMENTS, SPACE_ALTITUDE } from '../sim/world';

export interface Level extends View {
  name: string;
}

const SPEEDS = [
  { label: 'Pause', value: 0 },
  { label: '¼×', value: 0.25 },
  { label: '1×', value: 1 },
  { label: '3×', value: 3 },
];

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** A busy junction downtown, looking along the avenue. */
function streetView(sim: Simulation): Level {
  const { nodes, edges } = sim.roads;
  const isAvenue = (e: number) => edges[e].kind === 'avenue';
  const score = (n: (typeof nodes)[number]) =>
    n.edges.filter(isAvenue).length === 4 ? Math.hypot(n.x - DOWNTOWN.x, n.z - DOWNTOWN.z) : Infinity;
  const node = nodes.reduce((best, n) => (score(n) < score(best) ? n : best));
  const north = node.edges
    .map((e) => (nodes[edges[e].a] === node ? nodes[edges[e].b] : nodes[edges[e].a]))
    .reduce((a, b) => (a.z < b.z ? a : b));
  return {
    name: 'Street',
    x: node.x,
    z: node.z,
    distance: 75,
    yaw: Math.atan2(north.x - node.x, node.z - north.z),
  };
}

export function createLevels(sim: Simulation): Level[] {
  return [
    { name: 'Space', x: 0, z: 0, distance: MAX_DISTANCE, yaw: 0 },
    { name: 'Region', x: 1500, z: 0, distance: 27_000, yaw: 0 },
    { name: 'City', x: DOWNTOWN.x + 300, z: DOWNTOWN.z, distance: 4300, yaw: 0.5 },
    streetView(sim),
  ];
}

const formatAltitude = (m: number) =>
  m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`;

export class Hud {
  private readonly marker = document.createElement('div');
  private readonly altitude = document.createElement('output');
  private readonly levelButtons: HTMLButtonElement[];
  private readonly speedButtons: HTMLButtonElement[];
  private readonly labels: { element: HTMLElement; position: Vector3 }[];
  private readonly point = new Vector3();
  private resumeSpeed = 1;

  constructor(
    private readonly sim: Simulation,
    private readonly rig: CameraRig,
    readonly levels: Level[],
  ) {
    const track = document.createElement('div');
    track.className = 'track';
    this.marker.className = 'marker';
    track.append(this.marker);
    const nav = byId('levels');
    nav.append(track);
    this.levelButtons = levels.map((level) => {
      const button = document.createElement('button');
      button.textContent = level.name;
      button.style.top = `calc(22px + (100% - 44px) * ${this.trackPosition(level.distance)})`;
      button.onclick = () => rig.flyTo(level);
      nav.append(button);
      return button;
    });
    this.altitude.ariaLive = 'off';

    this.speedButtons = SPEEDS.map(({ label, value }) => {
      const button = document.createElement('button');
      button.textContent = label;
      button.onclick = () => this.setSpeed(value);
      byId('time').append(button);
      return button;
    });
    this.setSpeed(1);

    byId('help-close').onclick = () => (byId('help').hidden = true);
    this.labels = SETTLEMENTS.map((s) => {
      const element = document.createElement('div');
      element.className = `label ${s.kind}`;
      element.append(Object.assign(document.createElement('span'), { textContent: s.name }));
      byId('labels').append(element);
      return { element, position: new Vector3(s.x, s.elevation, s.z) };
    });
    byId('hud').hidden = false;
  }

  setSpeed(value: number): void {
    if (value > 0) this.resumeSpeed = value;
    this.sim.speed = value;
    this.speedButtons.forEach((b, i) => (b.ariaPressed = String(SPEEDS[i].value === value)));
  }

  togglePause(): void {
    this.setSpeed(this.sim.speed === 0 ? this.resumeSpeed : 0);
  }

  toggleStats(): void {
    byId('stats').hidden = !byId('stats').hidden;
  }

  showStats(text: string): void {
    byId('stats').textContent = text;
  }

  update(): void {
    const { distance, altitude } = this.rig;
    const position = this.trackPosition(distance);
    this.marker.style.top = `${position * 100}%`;
    let nearest = 0; // Space
    this.levels.forEach((_, i) => {
      if (altitude >= SPACE_ALTITUDE) return;
      const gap = (j: number) => Math.abs(this.trackPosition(this.levels[j].distance) - position);
      if (gap(i) < gap(nearest)) nearest = i;
    });
    this.levelButtons.forEach((button, i) => {
      const current = i === nearest;
      if (button.ariaCurrent === String(current)) return;
      button.ariaCurrent = String(current);
      if (!current) button.querySelector('small')?.remove();
      else {
        const small = document.createElement('small');
        small.append(this.altitude);
        button.append(small);
      }
    });
    const text = `${formatAltitude(altitude)} up`;
    if (this.altitude.textContent !== text) this.altitude.textContent = text;
    this.placeLabels(distance);
  }

  private trackPosition(distance: number): number {
    return 1 - Math.log(distance / MIN_DISTANCE) / Math.log(MAX_DISTANCE / MIN_DISTANCE);
  }

  private placeLabels(distance: number): void {
    const { camera } = this.rig;
    this.labels.forEach(({ element, position }, i) => {
      const p = this.point.copy(position);
      p.y -= curvatureDrop(Math.hypot(p.x - camera.position.x, p.z - camera.position.z));
      p.project(camera);
      // Towns are too close together to name from space.
      const show = distance > 6500 && (i === 0 || distance < 70_000) && p.z < 1 && Math.abs(p.x) < 1.1;
      element.hidden = !show;
      if (!show) return;
      const x = (p.x * 0.5 + 0.5) * window.innerWidth;
      const y = (-p.y * 0.5 + 0.5) * window.innerHeight;
      element.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    });
  }
}
