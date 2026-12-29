import { ShaderChunk, Vector3 } from 'three';
import { PLANET_RADIUS } from '../sim/world';

export const SUN_DIRECTION = new Vector3(-0.55, 0.8, 0.5).normalize();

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
vec3 airColor(float tau) {
  return mix(vec3(0.085, 0.25, 0.66), vec3(0.60, 0.74, 0.90), 1.0 - exp(-tau * 0.24));
}
float hazeDepth(float distance, float fromAltitude, float toAltitude) {
  float a = max(fromAltitude, 0.0) / AIR_HEIGHT;
  float b = max(toAltitude, 0.0) / AIR_HEIGHT;
  float d = a - b;
  float mean = abs(d) < 0.001 ? exp(-a) : (exp(-b) - exp(-a)) / d;
  return AIR_DENSITY * distance * mean;
}
vec3 applyHaze(vec3 color, float tau) {
  return mix(airColor(tau * 6.0), color, exp(-tau));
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
  ShaderChunk.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying float vHazeDistance;
  varying float vHazeAltitude;
#endif
`;
  ShaderChunk.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vHazeDistance = length( mvPosition.xyz );
  vHazeAltitude = fromCamera.y + cameraPosition.y;
#endif
`;
  ShaderChunk.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  varying float vHazeDistance;
  varying float vHazeAltitude;
  ${ATMOSPHERE_GLSL}
#endif
`;
  // Haze belongs before tone mapping, so it moves there from its usual place.
  ShaderChunk.fog_fragment = '';
  ShaderChunk.tonemapping_fragment = /* glsl */ `
#ifdef USE_FOG
  gl_FragColor.rgb = applyHaze( gl_FragColor.rgb, hazeDepth( vHazeDistance, cameraPosition.y, vHazeAltitude ) );
#endif
${ShaderChunk.tonemapping_fragment}`;
}
