import type { DirectionalLight, HemisphereLight } from 'three';
import type { Simulation, TimeOfDay, Weather } from '../sim/simulation';
import { clamp, lerp, smoothstep } from '../sim/noise';
import { world } from './atmosphere';

type Rgb = [number, number, number];

/** All colours are linear, not sRGB. */
interface Conditions {
  airHigh: Rgb;
  airLow: Rgb;
  airGlow: Rgb;
  sunDirection: Rgb;
  sunColor: Rgb;
  sunPower: number;
  skyLight: Rgb;
  groundLight: Rgb;
  night: number;
  lit: number;
  stars: number;
  exposure: number;
  glow: number;
  haze: number;
  cloud: number;
  wet: number;
  rain: number;
}

const TIMES: Record<TimeOfDay, Omit<Conditions, 'haze' | 'cloud' | 'wet' | 'rain'>> = {
  day: {
    airHigh: [0.085, 0.25, 0.66],
    airLow: [0.6, 0.74, 0.9],
    airGlow: [0.7, 0.78, 0.88],
    sunDirection: [-0.55, 0.8, 0.5],
    sunColor: [1, 0.84, 0.63],
    sunPower: 3.3,
    skyLight: [1.18, 1.49, 2.1],
    groundLight: [0.78, 0.65, 0.45],
    night: 0,
    lit: 0.04,
    stars: 0,
    exposure: 0.92,
    glow: 0.1,
  },
  sunset: {
    airHigh: [0.075, 0.11, 0.36],
    airLow: [0.42, 0.24, 0.36],
    airGlow: [1.3, 0.46, 0.13],
    sunDirection: [-0.92, 0.24, 0.3],
    sunColor: [1, 0.46, 0.2],
    sunPower: 3.8,
    skyLight: [0.52, 0.52, 0.98],
    groundLight: [0.32, 0.2, 0.2],
    night: 0.75,
    lit: 0.32,
    stars: 0.05,
    exposure: 0.98,
    glow: 0.34,
  },
  night: {
    airHigh: [0.004, 0.011, 0.045],
    airLow: [0.05, 0.05, 0.125],
    airGlow: [0.06, 0.065, 0.15],
    sunDirection: [-0.5, 0.75, -0.36],
    sunColor: [0.5, 0.62, 1],
    sunPower: 0.42,
    skyLight: [0.085, 0.12, 0.26],
    groundLight: [0.09, 0.065, 0.06],
    night: 1,
    lit: 0.33,
    stars: 1,
    exposure: 1.15,
    glow: 0.5,
  },
};

interface WeatherEffect {
  cloud: number;
  haze: number;
  /** Share of direct and of scattered light that is left. */
  sun: number;
  sky: number;
  /** How far the sky loses its colour. */
  gray: number;
  wet: number;
  rain: number;
}

const WEATHER: Record<Weather, WeatherEffect> = {
  clear: { cloud: 0.25, haze: 1, sun: 1, sky: 1, gray: 0, wet: 0, rain: 0 },
  cloudy: { cloud: 0.8, haze: 1.7, sun: 0.4, sky: 0.95, gray: 0.6, wet: 0, rain: 0 },
  rain: { cloud: 1, haze: 3, sun: 0.16, sky: 0.8, gray: 0.8, wet: 1, rain: 1 },
};

function conditionsFor(time: TimeOfDay, weather: Weather): Conditions {
  const t = TIMES[time];
  const w = WEATHER[weather];
  const dull = (c: Rgb, strength = 1): Rgb => {
    const gray = (c[0] * 0.3 + c[1] * 0.5 + c[2] * 0.2) * 0.85;
    return c.map((v) => lerp(v, gray, w.gray * strength)) as Rgb;
  };
  return {
    ...t,
    airHigh: dull(t.airHigh),
    airLow: dull(t.airLow),
    airGlow: dull(t.airGlow),
    skyLight: dull(t.skyLight.map((v) => v * w.sky) as Rgb, 0.6),
    sunPower: t.sunPower * w.sun,
    stars: t.stars * (1 - w.cloud) * 1.33,
    haze: w.haze,
    cloud: w.cloud,
    wet: w.wet,
    rain: w.rain,
  };
}

function mix(a: Conditions, b: Conditions, t: number): Conditions {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(a) as (keyof Conditions)[]) {
    const from = a[key];
    const to = b[key];
    result[key] = Array.isArray(from)
      ? from.map((v, i) => lerp(v, (to as Rgb)[i], t))
      : lerp(from, to as number, t);
  }
  return result as unknown as Conditions;
}

const TRANSITION_SECONDS = 1.8;

/** Turns the simulation's time of day and weather into light, with smooth changes. */
export class Environment {
  now: Conditions;
  private from: Conditions;
  private to: Conditions;
  private progress = 1;
  private key: string;

  constructor(
    private readonly sim: Simulation,
    private readonly sun: DirectionalLight,
    private readonly sky: HemisphereLight,
  ) {
    this.key = `${sim.timeOfDay} ${sim.weather}`;
    this.now = this.from = this.to = conditionsFor(sim.timeOfDay, sim.weather);
    this.apply();
  }

  update(dt: number): void {
    const key = `${this.sim.timeOfDay} ${this.sim.weather}`;
    if (key !== this.key) {
      this.key = key;
      this.from = this.now;
      this.to = conditionsFor(this.sim.timeOfDay, this.sim.weather);
      this.progress = 0;
    }
    if (this.progress === 1) return;
    this.progress = clamp(this.progress + dt / TRANSITION_SECONDS, 0, 1);
    this.now = mix(this.from, this.to, smoothstep(0, 1, this.progress));
    this.apply();
  }

  private apply(): void {
    const c = this.now;
    world.uAirHigh.value.setRGB(...c.airHigh);
    world.uAirLow.value.setRGB(...c.airLow);
    world.uAirGlow.value.setRGB(...c.airGlow);
    world.uSunDirection.value.set(...c.sunDirection).normalize();
    this.sun.color.setRGB(...c.sunColor);
    this.sun.intensity = c.sunPower;
    this.sky.color.setRGB(...c.skyLight);
    this.sky.groundColor.setRGB(...c.groundLight);
    const direct = c.sunColor.map((v) => v * c.sunPower) as Rgb;
    world.uSunLight.value.setRGB(...direct);
    world.uAmbient.value.setRGB(...(direct.map((v, i) => v * 0.22 + c.skyLight[i] * 0.25) as Rgb));
    world.uHaze.value = c.haze;
    world.uNight.value = c.night;
    world.uLit.value = c.lit;
    world.uStars.value = c.stars;
    world.uCloud.value = c.cloud;
    world.uWet.value = c.wet;
  }
}
