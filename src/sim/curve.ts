/**
 * A smooth curve through points with increasing `t` that never overshoots
 * (a monotone cubic spline). Beyond both ends it continues in a straight line.
 */
export class Curve {
  private readonly slopes: number[];

  constructor(private readonly points: readonly (readonly [t: number, value: number])[]) {
    const n = points.length;
    const secant: number[] = [];
    for (let i = 0; i < n - 1; i++) {
      secant.push((points[i + 1][1] - points[i][1]) / (points[i + 1][0] - points[i][0]));
    }
    this.slopes = points.map((_, i) => {
      if (i === 0) return secant[0];
      if (i === n - 1) return secant[n - 2];
      const [a, b] = [secant[i - 1], secant[i]];
      return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
    });
  }

  private segment(t: number): number {
    let lo = 0;
    let hi = this.points.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.points[mid][0] <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  at(t: number): number {
    const { points, slopes } = this;
    const last = points.length - 1;
    if (t <= points[0][0]) return points[0][1] + (t - points[0][0]) * slopes[0];
    if (t >= points[last][0]) return points[last][1] + (t - points[last][0]) * slopes[last];
    const i = this.segment(t);
    const [t0, v0] = points[i];
    const [t1, v1] = points[i + 1];
    const h = t1 - t0;
    const s = (t - t0) / h;
    const r = 1 - s;
    return (
      v0 * (1 + 2 * s) * r * r + slopes[i] * h * s * r * r + v1 * s * s * (3 - 2 * s) - slopes[i + 1] * h * s * s * r
    );
  }

  slopeAt(t: number): number {
    return (this.at(t + 5) - this.at(t - 5)) / 10;
  }
}
