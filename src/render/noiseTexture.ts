import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  RGBAFormat,
} from 'three';
import { hash2 } from '../sim/noise';

const SIZE = 256;

function tileableFbm(x: number, y: number): number {
  let sum = 0;
  let amplitude = 0.5;
  for (let octave = 0, period = 4; octave < 6; octave++, period *= 2) {
    const u = (x / SIZE) * period;
    const v = (y / SIZE) * period;
    const iu = Math.floor(u);
    const iv = Math.floor(v);
    const fu = u - iu;
    const fv = v - iv;
    const su = fu * fu * (3 - 2 * fu);
    const sv = fv * fv * (3 - 2 * fv);
    const at = (a: number, b: number) => hash2((iu + a) % period, (iv + b) % period, 900 + octave);
    sum +=
      amplitude *
      ((at(0, 0) * (1 - su) + at(1, 0) * su) * (1 - sv) + (at(0, 1) * (1 - su) + at(1, 1) * su) * sv);
    amplitude *= 0.5;
  }
  return sum;
}

/** Repeating noise: red and green hold the slope, blue holds the value. */
export function createNoiseTexture(): DataTexture {
  const values = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) values[y * SIZE + x] = tileableFbm(x, y);
  }
  const data = new Uint8Array(SIZE * SIZE * 4);
  const at = (x: number, y: number) => values[((y + SIZE) % SIZE) * SIZE + ((x + SIZE) % SIZE)];
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = (y * SIZE + x) * 4;
      data[i] = 127.5 + (at(x + 1, y) - at(x - 1, y)) * 1200;
      data[i + 1] = 127.5 + (at(x, y + 1) - at(x, y - 1)) * 1200;
      data[i + 2] = at(x, y) * 255;
      data[i + 3] = 255;
    }
  }
  const texture = new DataTexture(data, SIZE, SIZE, RGBAFormat);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}
