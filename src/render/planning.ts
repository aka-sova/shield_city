import {
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  ShaderMaterial,
  type Camera,
} from 'three';
import type { Obstacle, PlacementGrid, Spot } from '../sim/grid';
import type { Terrain } from '../sim/terrain';
import { UNITS, type Unit, type UnitKind } from '../sim/units';
import { world, worldMaterial } from './atmosphere';
import { RangeDome } from './coverage';
import { createUnitModel, type UnitModel } from './units';

/** A place that the player is about to choose, for a new unit or one that moves. */
export interface Plan {
  kind: UnitKind;
  /** The unit that moves, or null for a new one. */
  unit: Unit | null;
  spot: Spot;
  /** Why the unit cannot stand here, or null if it can. */
  obstacle: Obstacle | null;
}

const FREE = new Color(0.16, 0.85, 0.42);
const BLOCKED = new Color(1, 0.16, 0.1);
/** Squares shown to each side of the cursor. */
const REACH = 26;

const flatMaterial = (parts: { vertexHead?: string; vertexMain?: string; fragment: string; head?: string }, onTop: boolean) =>
  new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: !onTop,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -16,
    uniforms: { ...world, uColor: { value: new Color() }, uWidth: { value: 1 }, uOpacity: { value: 1 } },
    defines: { USE_FOG: '' },
    vertexShader: /* glsl */ `
      ${parts.vertexHead ?? ''}
      void main() {
        vec3 transformed = position;
        ${parts.vertexMain ?? ''}
        #include <project_vertex>
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      ${parts.head ?? ''}
      void main() {
        ${parts.fragment}
        #include <colorspace_fragment>
      }`,
  });

/** The edge of the area that a unit covers, drawn on the ground. */
export class RangeRing {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  private key = '';

  constructor(private readonly terrain: Terrain) {
    this.mesh = new Mesh(
      new BufferGeometry(),
      flatMaterial(
        {
          vertexHead: 'attribute vec3 aOut;\nuniform float uWidth;\nvarying float vRing;',
          vertexMain: 'transformed.xz += aOut.xy * uWidth;\nvRing = aOut.z;',
          head: 'varying float vRing;',
          fragment: 'gl_FragColor = vec4(uColor, uOpacity * (0.55 + 0.45 * step(0.4, fract(vRing))));',
        },
        true,
      ),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 11;
    this.mesh.visible = false;
  }

  show(x: number, z: number, radius: number, color: Color, opacity: number, cameraDistance: number): void {
    const { uniforms } = this.mesh.material;
    uniforms.uColor.value.copy(color);
    uniforms.uOpacity.value = opacity;
    uniforms.uWidth.value = Math.max(2.5, cameraDistance * 0.0028);
    this.mesh.visible = true;
    const key = `${x},${z},${radius}`;
    if (key === this.key) return;
    this.key = key;
    const steps = 240;
    const position: number[] = [];
    const out: number[] = [];
    const index: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const angle = (i / steps) * Math.PI * 2;
      const [dx, dz] = [Math.cos(angle), Math.sin(angle)];
      const px = x + dx * radius;
      const pz = z + dz * radius;
      const y = Math.max(0, this.terrain.heightAt(px, pz)) + 3;
      position.push(px, y, pz, px, y, pz);
      out.push(0, 0, i / 2, -dx, -dz, i / 2);
      if (i < steps) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
    }
    const { geometry } = this.mesh;
    geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
    geometry.setAttribute('aOut', new Float32BufferAttribute(out, 3));
    geometry.setIndex(index);
  }

  hide(): void {
    this.mesh.visible = false;
  }
}

/** The grid around the cursor and a see-through model of the unit being placed. */
export class PlanningView {
  readonly group = new Group();
  private readonly squares: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly footprint: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly ring: RangeRing;
  private readonly dome = new RangeDome();
  private readonly tint = { value: new Color() };
  private readonly models: Record<UnitKind, UnitModel>;
  private key = '';

  constructor(
    private readonly grid: PlacementGrid,
    private readonly terrain: Terrain,
  ) {
    this.squares = new Mesh(
      new BufferGeometry(),
      flatMaterial(
        {
          vertexHead: 'attribute vec4 aSquare;\nvarying vec4 vSquare;',
          vertexMain: 'vSquare = aSquare;',
          head: 'varying vec4 vSquare;',
          fragment: /* glsl */ `
            vec2 edge = min(vSquare.xy, 1.0 - vSquare.xy);
            vec2 pixel = fwidth(vSquare.xy);
            float line = 1.0 - min(smoothstep(0.02, 0.02 + pixel.x * 1.5, edge.x), smoothstep(0.02, 0.02 + pixel.y * 1.5, edge.y));
            line *= 1.0 - smoothstep(0.15, 0.45, max(pixel.x, pixel.y));
            vec3 color = vSquare.z > 0.5 ? vec3(${BLOCKED.toArray().join()}) : vec3(${FREE.toArray().join()});
            float alpha = (vSquare.z > 0.5 ? 0.16 : 0.34) + 0.4 * line;
            gl_FragColor = vec4(color * 0.9, alpha * vSquare.w);`,
        },
        false,
      ),
    );
    this.footprint = new Mesh(
      new BufferGeometry(),
      flatMaterial({ fragment: 'gl_FragColor = vec4(uColor, 0.42);' }, true),
    );
    this.squares.renderOrder = 10;
    this.footprint.renderOrder = 11;
    const ghost = worldMaterial('unit-ghost', { vertexColors: true, transparent: true, opacity: 0.92 }, {
      uniforms: { uTint: this.tint },
      fragmentHead: 'uniform vec3 uTint;',
      color: 'diffuseColor.rgb = mix(diffuseColor.rgb, uTint, 0.28);',
      emissive: 'totalEmissiveRadiance += uTint * 0.06;',
    });
    this.models = { radar: createUnitModel('radar', ghost), battery: createUnitModel('battery', ghost) };
    this.ring = new RangeRing(terrain);
    for (const mesh of [this.squares, this.footprint]) mesh.frustumCulled = false;
    for (const { group } of Object.values(this.models)) {
      group.traverse((o) => (o.renderOrder = 12));
      this.group.add(group);
    }
    this.group.add(this.squares, this.footprint, this.ring.mesh, this.dome.mesh);
  }

  update(plan: Plan | null, camera: Camera, time: number, withDome: boolean): void {
    this.group.visible = plan !== null;
    if (!plan) {
      // The squares may change before the next time.
      this.key = '';
      return;
    }
    const { spot, kind, obstacle } = plan;
    const color = obstacle ? BLOCKED : FREE;
    this.tint.value.copy(color);
    this.footprint.material.uniforms.uColor.value.copy(color);
    for (const [name, model] of Object.entries(this.models)) {
      model.group.visible = name === kind;
      model.group.position.set(spot.x, spot.y + 0.3, spot.z);
      model.update(time);
    }
    const away = Math.hypot(camera.position.x - spot.x, camera.position.y, camera.position.z - spot.z);
    this.ring.show(spot.x, spot.z, UNITS[kind].range, color, 0.85, away);
    if (withDome) this.dome.show(spot, UNITS[kind].range, color, 0.8);
    else this.dome.hide();
    const key = `${kind},${spot.i},${spot.j}`;
    if (key === this.key) return;
    this.key = key;
    this.drawSquares(spot);
  }

  private drawSquares(spot: Spot): void {
    const position: number[] = [];
    const square: number[] = [];
    const index: number[] = [];
    const corner = (i: number, j: number, lift: number) => {
      const [x, z] = this.grid.cornerAt(i, j);
      position.push(x, Math.max(0, this.terrain.heightAt(x, z)) + lift, z);
    };
    const middle = spot.size / 2;
    for (let j = spot.j - REACH; j < spot.j + REACH + spot.size; j++) {
      for (let i = spot.i - REACH; i < spot.i + REACH + spot.size; i++) {
        const away = Math.hypot(i + 0.5 - spot.i - middle, j + 0.5 - spot.j - middle) / REACH;
        if (away >= 1) continue;
        const isBlocked = this.grid.obstacleAt(i, j) ? 1 : 0;
        const n = position.length / 3;
        for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          corner(i + di, j + dj, 0.35);
          square.push(di, dj, isBlocked, 1 - away * away);
        }
        index.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
      }
    }
    this.squares.geometry.dispose();
    this.squares.geometry = new BufferGeometry();
    this.squares.geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
    this.squares.geometry.setAttribute('aSquare', new Float32BufferAttribute(square, 4));
    this.squares.geometry.setIndex(index);

    position.length = 0;
    for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) corner(spot.i + di * spot.size, spot.j + dj * spot.size, 0.5);
    this.footprint.geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
    this.footprint.geometry.setIndex([0, 2, 1, 1, 2, 3]);
  }
}
