import {
  Color,
  MeshLambertMaterial,
  ShaderChunk,
  Vector3,
  Vector4,
  type IUniform,
  type MeshLambertMaterialParameters,
} from 'three';
import { PLANET_RADIUS } from '../sim/world';

/** Light and air shared by every material. `Environment` changes the values. */
export const world = {
  uAirHigh: { value: new Color() },
  uAirLow: { value: new Color() },
  /** Colour of the horizon in the direction of the sun. */
  uAirGlow: { value: new Color() },
  uSunDirection: { value: new Vector3(0, 1, 0) },
  uSunLight: { value: new Color() },
  /** Brightness of the surroundings, about 1 by day. */
  uAmbient: { value: new Color() },
  uHaze: { value: 1 },
  /** How bright artificial lights are, 0 to 1, and the share of windows that are lit. */
  uNight: { value: 0 },
  uLit: { value: 0 },
  uStars: { value: 0 },
  uCloud: { value: 0 },
  uWet: { value: 0 },
  uTime: { value: 0 },
  /** Position of the camera, also while shadows are drawn. */
  uEye: { value: new Vector3() },
  /** Position and strength of the brightest explosion at the moment. */
  uFlash: { value: new Vector4() },
};

const glsl = (v: number) => v.toExponential(8);

/** How far the curved ground has dropped below the flat simulation world at this distance. */
export const curvatureDrop = (distance: number) => (distance * distance) / (2 * PLANET_RADIUS);

/**
 * Haze and sky share these functions, so distant ground blends into the sky.
 * Air gets exponentially thinner with altitude; `tau` is the optical depth.
 */
export const ATMOSPHERE_GLSL = /* glsl */ `
#define AIR_HEIGHT 6500.0
#define AIR_DENSITY (1.0 / 46000.0)
#define PLANET_RADIUS ${glsl(PLANET_RADIUS)}
uniform vec3 uAirHigh, uAirLow, uAirGlow, uSunDirection, uSunLight, uAmbient;
uniform vec4 uFlash;
uniform float uHaze, uNight, uLit, uStars, uCloud, uWet, uTime;
vec3 airColor(float tau, vec3 direction) {
  float toSun = dot(direction, uSunDirection) * 0.5 + 0.5;
  vec3 low = mix(uAirLow, uAirGlow, pow(toSun, 6.0));
  return mix(uAirHigh, low, 1.0 - exp(-tau * 0.24));
}
float hazeDepth(float distance, float fromAltitude, float toAltitude) {
  float a = max(fromAltitude, 0.0) / AIR_HEIGHT;
  float b = max(toAltitude, 0.0) / AIR_HEIGHT;
  float d = a - b;
  float mean = abs(d) < 0.001 ? exp(-a) : (exp(-b) - exp(-a)) / d;
  return AIR_DENSITY * uHaze * distance * mean;
}
/** Adds the air between the camera and a point; the offset is from the camera to that point. */
vec3 applyHaze(vec3 color, vec3 offset) {
  float distance = length(offset);
  float tau = hazeDepth(distance, cameraPosition.y, cameraPosition.y + offset.y);
  return mix(airColor(tau * 6.0, offset / max(distance, 0.001)), color, exp(-tau));
}
float hash21(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
`;

/**
 * Changes three.js's built-in shaders for the whole game, once, before any
 * material is compiled:
 *  - everything bends down with distance from the camera, so the flat game world
 *    appears as the surface of a planet;
 *  - fog is replaced with haze that thins out with altitude.
 */
export function installWorldShaders(): void {
  // Shadow cameras are orthographic and must see the flat world, hence the condition.
  ShaderChunk.project_vertex = /* glsl */ `
vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
mvPosition = modelViewMatrix * mvPosition;
vec3 fromCamera = mvPosition.xyz * mat3( viewMatrix );
if ( projectionMatrix[ 2 ][ 3 ] != 0.0 ) {
  mvPosition.xyz -= viewMatrix[ 1 ].xyz * dot( fromCamera.xz, fromCamera.xz ) * ${glsl(0.5 / PLANET_RADIUS)};
}
gl_Position = projectionMatrix * mvPosition;
`;
  ShaderChunk.fog_pars_vertex = `
#ifdef USE_FOG
  varying vec3 vHazeOffset;
#endif
`;
  ShaderChunk.fog_vertex = `
#ifdef USE_FOG
  vHazeOffset = fromCamera;
#endif
`;
  ShaderChunk.fog_pars_fragment = `
#ifdef USE_FOG
  varying vec3 vHazeOffset;
  ${ATMOSPHERE_GLSL}
#endif
`;
  // Haze belongs before tone mapping, so it moves there from its usual place.
  ShaderChunk.fog_fragment = '';
  ShaderChunk.tonemapping_fragment = `
#ifdef USE_FOG
  gl_FragColor.rgb = applyHaze( gl_FragColor.rgb, vHazeOffset );
#endif
${ShaderChunk.tonemapping_fragment}`;
}

const FLASH_GLSL = /* glsl */ `
vec3 toFlash = uFlash.xyz - vWorld;
totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.62, 0.32) * uFlash.w / (1.0 + dot(toFlash, toFlash) / 6400.0);
`;

export interface ShaderParts {
  uniforms?: Record<string, IUniform>;
  /** Declarations for the vertex shader; `varying`s must be repeated in `fragmentHead`. */
  vertexHead?: string;
  /** Runs when `transformed` holds the local position. */
  vertexMain?: string;
  fragmentHead?: string;
  /** Changes `diffuseColor`. */
  color?: string;
  /** Adds to `totalEmissiveRadiance`; may use variables declared in `color`. */
  emissive?: string;
}

/**
 * A matte material that takes part in the shared light and air. Shader parts can
 * use everything in `world` and `vWorld`, the position on the flat game map.
 * The key must be unique for each combination of parts.
 */
export function worldMaterial(
  key: string,
  parameters: MeshLambertMaterialParameters,
  parts: ShaderParts = {},
): MeshLambertMaterial {
  const material = new MeshLambertMaterial(parameters);
  material.customProgramCacheKey = () => key;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, world, parts.uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vWorld;\n${parts.vertexHead ?? ''}`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        ${parts.vertexMain ?? ''}
        vec4 onMap = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          onMap = instanceMatrix * onMap;
        #endif
        vWorld = (modelMatrix * onMap).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vWorld;\n${parts.fragmentHead ?? ''}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${parts.color ?? ''}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${parts.emissive ?? ''}\n${FLASH_GLSL}`);
  };
  return material;
}
