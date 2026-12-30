import type { MeshLambertMaterial, Texture } from 'three';
import { worldMaterial } from './atmosphere';

/** Facade styles, the first number of an instance's `style`. */
export const FACADE = { apartment: 0, glass: 1, ribbon: 2, stone: 3, industrial: 4, plain: 5 } as const;

/** Scale of building heights: they sink into the ground where they would be smaller than a pixel. */
export const heightScale = { value: 1 };

/**
 * Walls with windows, computed from the real size of every building. At night a
 * share of the windows is lit, and street lamps shine on the lowest floors.
 */
export function facadeMaterial(shape: 'flat' | 'round', noise: Texture): MeshLambertMaterial {
  return worldMaterial(
    `facade-${shape}`,
    {},
    {
      uniforms: { uHeightScale: heightScale, uNoise: { value: noise } },
      vertexHead: /* glsl */ `
        attribute vec4 aStyle;
        uniform float uHeightScale;
        varying vec4 vStyle;
        varying vec3 vMetres, vFace, vSize;`,
      vertexMain: /* glsl */ `
        #ifdef USE_INSTANCING
          vSize = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        #endif
        vMetres = position * vSize;
        vFace = normal;
        vStyle = aStyle;
        transformed.y *= uHeightScale;`,
      fragmentHead: /* glsl */ `
        uniform sampler2D uNoise;
        varying vec4 vStyle;
        varying vec3 vMetres, vFace, vSize;`,
      color: /* glsl */ `
        float style = vStyle.x, seed = floor(vStyle.y * 997.0);
        float up = vMetres.y + vStyle.w;
        float window = 0.0;
        vec3 windowLight = vec3(0.0);
        if (abs(vFace.y) > 0.5) {
          // Flat roof with a raised edge.
          ${shape === 'round' ? 'float rim = vSize.x * 0.5 - length(vMetres.xz);' : 'vec2 e = vSize.xz * 0.5 - abs(vMetres.xz); float rim = min(e.x, e.y);'}
          diffuseColor.rgb *= style > 0.5 && style < 1.5 ? 0.8 : mix(0.72, 0.95, fract(vStyle.y * 7.0));
          diffuseColor.rgb *= mix(1.12, mix(0.8, 1.0, smoothstep(0.5, 3.0, rim)), smoothstep(0.35, 0.5, rim));
          diffuseColor.rgb *= 0.72 + 0.55 * texture2D(uNoise, vMetres.xz / 21.0 + vStyle.y * 9.0).b;
        } else if (style < 4.5) {
          ${
            shape === 'round'
              ? 'float wide = 3.1416 * vSize.x, u = (atan(vMetres.z, vMetres.x) / 6.2832 + 0.5) * wide, face = 1.0;'
              : `vec2 along = normalize(vec2(-vFace.z, vFace.x));
          float wide = dot(abs(along), vSize.xz), u = dot(along, vMetres.xz) + wide * 0.5;
          float face = floor(atan(vFace.z, vFace.x) * 2.0 + 7.0);`
          }
          // Width of a bay, height of a floor, and the edges of the window within them.
          float bay = 3.7, tall = 3.2;
          vec4 open = vec4(0.2, 0.8, 0.3, 0.8);
          if (style > 3.5) { bay = 6.0; tall = 7.0; open = vec4(0.12, 0.88, 0.4, 0.85); }
          else if (style > 2.5) { bay = 4.0; tall = 3.8; open = vec4(0.35, 0.65, 0.3, 0.72); }
          else if (style > 1.5) { bay = 3.8; open = vec4(0.05, 0.95, 0.32, 0.84); }
          else if (style > 0.5) { bay = 2.1; tall = 3.5; open = vec4(0.06, 0.94, 0.1, 0.94); }
          bay = wide / max(1.0, floor(wide / bay + 0.3));
          vec2 at = vec2(u / bay, up / tall), id = floor(at), f = fract(at), px = fwidth(at) + 1e-4;
          bool shop = id.y < 0.5 && style < 2.5 && hash21(vec2(seed, face)) > 0.5;
          if (shop) open = vec4(0.06, 0.94, 0.08, 0.76);
          vec2 inside = smoothstep(open.xz - px * 0.6, open.xz + px * 0.6, f)
            * (1.0 - smoothstep(open.yw - px * 0.6, open.yw + px * 0.6, f));
          window = inside.x * inside.y;
          if (style > 2.5 && style < 3.5 && hash21(id + seed) < 0.35) window = 0.0;
          if (vMetres.y > vSize.y - 0.8 || up < 0.0) window = 0.0;
          float blurred = smoothstep(0.4, 1.0, max(px.x, px.y));
          window = mix(window, (open.y - open.x) * (open.w - open.z), blurred);

          float sharp = 1.0 - blurred;
          bool home = !shop && (style < 0.5 || (style > 1.5 && style < 2.5));
          if (sharp > 0.0) {
            if (style < 0.5 || style > 1.5) {
              // Plaster: large stains, and streaks where rain runs down.
              vec2 wall = vec2(u, up) + seed * 3.7;
              float stains = texture2D(uNoise, wall / vec2(23.0, 31.0)).b;
              float streaks = texture2D(uNoise, wall / vec2(5.0, 90.0)).b;
              float grain = texture2D(uNoise, wall / 2.9).b;
              diffuseColor.rgb *= mix(1.0, 0.60 + 0.32 * stains + 0.26 * streaks + 0.24 * grain, sharp);
            }
            if (style > 2.5 && style < 3.5) {
              // Rows of cut stone.
              vec2 stone = vec2(u / 0.85, up / 0.42);
              stone.x += 0.5 * mod(floor(stone.y), 2.0);
              vec2 joint = min(fract(stone), 1.0 - fract(stone)) * vec2(0.85, 0.42);
              float near = 1.0 - smoothstep(0.02, 0.09, fwidth(up));
              diffuseColor.rgb *= 1.0 + near * (0.22 * (hash21(floor(stone) + seed) - 0.5) - 0.28 * (1.0 - smoothstep(0.012, 0.03, min(joint.x, joint.y))));
            }
            if (home) {
              // Light frames around the windows, and a shadow under the sill.
              vec4 rim = open + vec4(-0.028, 0.028, -0.034, 0.034);
              vec2 r = step(rim.xz, f) * step(f, rim.yw);
              float close = sharp * (1.0 - smoothstep(0.02, 0.08, max(px.x, px.y)));
              diffuseColor.rgb *= 1.0 + 0.16 * r.x * r.y * close;
              float under = step(open.x - 0.03, f.x) * step(f.x, open.y + 0.03) * smoothstep(open.z - 0.13, open.z - 0.04, f.y) * step(f.y, open.z - 0.03);
              diffuseColor.rgb *= 1.0 - 0.3 * under * close;
            }
          }

          float r1 = hash21(id * 1.7 + vec2(seed, face * 13.0));
          float r2 = hash21(id * 2.3 + vec2(face * 7.0, seed));
          float want = uLit * vStyle.z;
          // Whole floors of an office tower are lit or dark together.
          if (style > 0.5 && style < 1.5) want *= hash21(vec2(id.y, seed)) > 0.75 ? 1.5 : 0.7;
          if (shop) want = uLit * 2.0;
          float on = mix(step(r1, want), clamp(want, 0.0, 1.0), blurred);
          vec3 warm = mix(vec3(1.0, 0.50, 0.19), vec3(1.0, 0.78, 0.50), r2);
          if (r2 > 0.88) warm = vec3(0.62, 0.82, 1.0);
          if (style > 0.5 && style < 1.5) warm = mix(warm, vec3(1.0, 0.86, 0.64), 0.45);
          if (shop) warm = r2 < 0.18 ? vec3(1.0, 0.3, 0.45) : r2 < 0.34 ? vec3(0.3, 0.85, 1.0) : vec3(1.0, 0.8, 0.5);
          warm = mix(warm, vec3(1.0, 0.68, 0.40), blurred);
          windowLight = warm * on * window * mix(0.35 + 1.3 * r1 * r1 / max(want * want, 0.04) * 0.5, 0.75, blurred) * 0.8 * uNight;

          if (home) {
            // Many shutters are partly or completely lowered.
            float lowered = hash21(id * 3.1 + vec2(seed * 1.3, face * 5.0));
            lowered = lowered < 0.45 ? 0.0 : min((lowered - 0.45) * 2.4, 1.0);
            float edge = mix(open.w, open.z, lowered);
            float shutter = window * smoothstep(edge - px.y, edge + px.y, f.y) * sharp;
            float slat = abs(fract(f.y * tall / 0.11) - 0.5) * 2.0;
            slat = mix(slat, 0.5, smoothstep(0.25, 0.8, fwidth(f.y * tall / 0.11)));
            vec3 slats = mix(vec3(0.62, 0.60, 0.55), vec3(0.42, 0.40, 0.36), hash21(vec2(seed, 4.0))) * (0.72 + 0.4 * slat);
            diffuseColor.rgb = mix(diffuseColor.rgb, slats, shutter);
            windowLight *= 1.0 - shutter;
            window *= 1.0 - shutter;
          }
          // A bar divides larger windows.
          if (style < 2.5) {
            float bars = style > 0.5 && style < 1.5 ? 0.5 : style > 1.5 ? 0.25 : 0.5;
            float bar = abs(fract(f.x / bars + (bars > 0.4 ? 0.5 : 0.0)) - 0.5) * bars * bay;
            if (style > 0.5 && style < 1.5) bar = abs(f.y - 0.34) * tall;
            float dark = (1.0 - smoothstep(0.025, 0.03 + px.x * bay, bar)) * sharp * (1.0 - smoothstep(0.03, 0.12, px.x));
            window *= 1.0 - 0.75 * dark;
            windowLight *= 1.0 - 0.75 * dark;
          }

          vec3 glass = mix(vec3(0.035, 0.05, 0.07), vec3(0.10, 0.12, 0.13), style < 0.5 ? r2 * 0.6 : 0.15);
          if (style > 1.5 && style < 2.5) diffuseColor.rgb *= 1.0 - 0.16 * smoothstep(0.86, 0.9, f.y) * (1.0 - blurred);
          diffuseColor.rgb = mix(diffuseColor.rgb, glass, window);
          // Darker where walls meet the ground.
          diffuseColor.rgb *= mix(0.62, 1.0, smoothstep(0.0, 11.0, up));
        }`,
      emissive: /* glsl */ `
        totalEmissiveRadiance += windowLight;
        if (style > 4.5) totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.84, 0.64) * vStyle.z * uNight;
        // The sky mirrored in the glass.
        vec3 toPoint = normalize(vWorld - cameraPosition);
        vec3 outward = normalize(vNormal * mat3(viewMatrix));
        vec3 mirrored = reflect(toPoint, outward);
        float grazing = 1.0 - abs(dot(toPoint, outward));
        vec3 sky = mix(uAirLow, uAirHigh, clamp(mirrored.y * 1.4, 0.0, 1.0)) * smoothstep(-0.45, 0.05, mirrored.y);
        totalEmissiveRadiance += sky * window * (0.16 + 0.6 * grazing * grazing * grazing);
        // Street lamps.
        totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.60, 0.30) * exp(-max(up, 0.0) / 6.5) * 0.42 * uNight;`,
    },
  );
}
