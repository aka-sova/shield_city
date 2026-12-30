/** Paths of rockets and interceptors. Both are fixed at launch, so any moment can be computed directly. */

export type Point = [x: number, y: number, z: number];

const GRAVITY = 9.81;

/** An unguided rocket: thrown from one place on the ground to another. */
export interface RocketPath {
  from: Point;
  to: Point;
  start: number;
  duration: number;
}

export function rocketAt({ from, to, start, duration }: RocketPath, time: number): Point {
  const t = Math.min(Math.max(time - start, 0), duration);
  const s = t / duration;
  return [
    from[0] + (to[0] - from[0]) * s,
    from[1] + (to[1] - from[1]) * s + (GRAVITY / 2) * t * (duration - t),
    from[2] + (to[2] - from[2]) * s,
  ];
}

/** An interceptor rises steeply, then bends over towards the place where it will meet its target. */
export interface InterceptorPath {
  from: Point;
  bend: Point;
  to: Point;
  start: number;
  duration: number;
}

export function interceptorPath(from: Point, to: Point, start: number, duration: number): InterceptorPath {
  const flat = Math.hypot(to[0] - from[0], to[2] - from[2]);
  // The bend lies above the launcher, a little towards the target.
  const bend: Point = [
    from[0] + (to[0] - from[0]) * 0.16,
    from[1] + Math.max((to[1] - from[1]) * 0.55, flat * 0.36),
    from[2] + (to[2] - from[2]) * 0.16,
  ];
  return { from, bend, to, start, duration };
}

export function interceptorAt({ from, bend, to, start, duration }: InterceptorPath, time: number): Point {
  // It keeps accelerating: slow off the launcher, fast at the end.
  const s = Math.min(Math.max((time - start) / duration, 0), 1) ** 1.45;
  const a = (1 - s) * (1 - s);
  const b = 2 * s * (1 - s);
  const c = s * s;
  return [0, 1, 2].map((k) => a * from[k] + b * bend[k] + c * to[k]) as Point;
}
