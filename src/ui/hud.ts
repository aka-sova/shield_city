import { Vector3 } from 'three';
import { MAX_DISTANCE, MIN_DISTANCE, type CameraRig, type View } from '../render/cameraRig';
import { FULL_GRAPHICS, LIGHT_GRAPHICS, type SettingName, type Settings } from '../settings';
import type { Simulation, TimeOfDay, Weather } from '../sim/simulation';
import { DISTANT_CITIES, fromLatLon, SETTLEMENTS, SPACE_ALTITUDE } from '../sim/world';

/** A name on the map, hidden while it has no position. */
export interface Label {
  element: HTMLElement;
  position: { x: number; y: number; z: number } | null;
  /** Shown while the camera is between these distances. */
  from: number;
  to: number;
}

export interface Level extends View {
  name: string;
}

const SPEEDS = [
  { label: 'Pause', value: 0 },
  { label: '¼×', value: 0.25 },
  { label: '1×', value: 1 },
  { label: '3×', value: 3 },
];

const TIMES: { label: string; value: TimeOfDay }[] = [
  { label: 'Day', value: 'day' },
  { label: 'Sunset', value: 'sunset' },
  { label: 'Night', value: 'night' },
];
const WEATHERS: { label: string; value: Weather }[] = [
  { label: 'Clear', value: 'clear' },
  { label: 'Cloudy', value: 'cloudy' },
  { label: 'Rain', value: 'rain' },
];

/** In order of how much speed is usually gained by switching them off. */
const OPTIONS: { name: SettingName; label: string; note: string }[] = [
  { name: 'glow', label: 'Glow', note: 'Light spilling around lamps and windows' },
  { name: 'sharp', label: 'Full sharpness', note: 'Off draws fewer pixels' },
  { name: 'shadows', label: 'Shadows', note: '' },
  { name: 'effects', label: 'Full smoke and fire', note: 'Off draws less of it' },
  { name: 'coverage', label: 'Radar beams and range domes', note: 'Off shows only circles on the ground' },
  { name: 'trees', label: 'Trees', note: '' },
  { name: 'buildingDetails', label: 'Building details', note: 'Balconies, shops, solar heaters' },
  { name: 'streetLife', label: 'Street life', note: 'People, parked cars, the beach' },
  { name: 'minimap', label: 'Minimap', note: '' },
  { name: 'clouds', label: 'Clouds', note: 'The sky still changes with the weather' },
  { name: 'streetLights', label: 'Lights of lamps and cars', note: '' },
  { name: 'raindrops', label: 'Raindrops', note: '' },
];

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** A junction on a boulevard in the White City, looking along the trees. */
function streetView(sim: Simulation): Level {
  const { nodes, edges } = sim.roads;
  const isBoulevard = (e: number) => edges[e].kind === 'boulevard';
  const score = (n: (typeof nodes)[number]) =>
    n.edges.length === 4 && n.edges.filter(isBoulevard).length >= 2 ? Math.hypot(n.x + 300, n.z - 700) : Infinity;
  const node = nodes.reduce((best, n) => (score(n) < score(best) ? n : best));
  const north = node.edges
    .filter(isBoulevard)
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
    { name: 'City', x: 150, z: 250, distance: 3900, yaw: 0.75 },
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
  private readonly labels: Label[] = [];
  private readonly choices: (() => void)[] = [];
  private readonly point = new Vector3();
  private resumeSpeed = 1;

  constructor(
    private readonly sim: Simulation,
    private readonly rig: CameraRig,
    readonly levels: Level[],
    private readonly settings: Settings,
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
    for (const s of SETTLEMENTS) {
      // Towns are too close together to name from space.
      if (s.label) this.addLabel(s.name, s.label, new Vector3(s.x, s.elevation, s.z), 6500, s.label === 'city' ? Infinity : 40_000);
    }
    for (const c of DISTANT_CITIES) {
      const [x, z] = fromLatLon(c.lat, c.lon);
      if (c.label) this.addLabel(c.name, 'town', new Vector3(x, Math.max(0, sim.terrain.heightAt(x, z)), z), 20_000, Infinity);
    }

    this.addChoice('day', TIMES, () => sim.timeOfDay, (v) => (sim.timeOfDay = v));
    this.addChoice('weather', WEATHERS, () => sim.weather, (v) => (sim.weather = v));
    byId('settings-open').onclick = () => this.toggleSettings();
    this.buildSettings();
    byId('hud').hidden = false;
  }

  addLabel(name: string, kind: string, position: Label['position'], from: number, to: number): Label {
    const element = document.createElement('div');
    element.className = `label ${kind}`;
    element.append(Object.assign(document.createElement('span'), { textContent: name }));
    byId('labels').append(element);
    const label = { element, position, from, to };
    this.labels.push(label);
    return label;
  }

  private addChoice<T>(id: string, options: { label: string; value: T }[], get: () => T, set: (value: T) => void): void {
    const buttons = options.map(({ label, value }) => {
      const button = document.createElement('button');
      button.textContent = label;
      button.onclick = () => {
        set(value);
        this.refreshChoices();
      };
      byId(id).append(button);
      return button;
    });
    this.choices.push(() => buttons.forEach((b, i) => (b.ariaPressed = String(options[i].value === get()))));
    this.refreshChoices();
  }

  private refreshChoices(): void {
    for (const refresh of this.choices) refresh();
  }

  private buildSettings(): void {
    const { settings } = this;
    const boxes = OPTIONS.map(({ name, label, note }) => {
      const input = Object.assign(document.createElement('input'), { type: 'checkbox' });
      input.onchange = () => settings.change({ [name]: input.checked });
      const text = document.createElement('span');
      text.append(label);
      if (note) text.append(Object.assign(document.createElement('small'), { textContent: note }));
      const row = document.createElement('label');
      row.append(input, text);
      byId('options').append(row);
      return { name, input };
    });
    for (const [label, values] of [['All on', FULL_GRAPHICS], ['Fastest', LIGHT_GRAPHICS]] as const) {
      const button = document.createElement('button');
      button.textContent = label;
      button.onclick = () => settings.change(values);
      byId('presets').append(button);
    }
    const refresh = () => boxes.forEach(({ name, input }) => (input.checked = settings.graphics[name]));
    settings.onChange(refresh);
    refresh();
  }

  toggleSettings(): void {
    const panel = byId('settings');
    panel.hidden = !panel.hidden;
    byId('settings-open').ariaExpanded = String(!panel.hidden);
  }

  toggleMinimap(): void {
    this.settings.change({ minimap: !this.settings.graphics.minimap });
  }

  nextTimeOfDay(): void {
    const current = TIMES.findIndex((t) => t.value === this.sim.timeOfDay);
    this.sim.timeOfDay = TIMES[(current + 1) % TIMES.length].value;
    this.refreshChoices();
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
    this.labels.forEach(({ element, position, from, to }) => {
      if (!position) {
        element.hidden = true;
        return;
      }
      const p = this.rig.toScreen(position, this.point);
      const show = distance > from && distance < to && p.z < 1 && Math.abs(p.x) < 1.1;
      element.hidden = !show;
      if (!show) return;
      const x = (p.x * 0.5 + 0.5) * window.innerWidth;
      const y = (-p.y * 0.5 + 0.5) * window.innerHeight;
      element.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    });
  }
}
