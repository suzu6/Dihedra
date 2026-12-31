import type { Surface } from '../core/isosurface.ts'
import { INK, TONE } from '../figure/scene.ts'

/** What the shaders of atoms, bonds and meshes have in common: the camera and the light. */
export const COMMON = `#version 300 es
precision highp float;
uniform mat3 uR; uniform vec3 uC; uniform vec2 uS; uniform float uDepth;
uniform float uLine, uPx; // Å: the widest outline, 0 without outlines, and a pixel
float ink(float r){ r = max(r, ${INK.least}); return min(uLine, ${INK.width} * r * min(1., r / max(${INK.small} * uLine, 1e-6))); }
// How far a square or a stick reaches beyond the rim: the outline, and half a pixel for a smooth edge. Atoms smaller than a few pixels get
// less of that, because with many of them it is most of what the GPU has to fill.
float reach(float r){ return ink(r) + min(.5 * uPx, .25 * r); }
`
export const SHADE = `
uniform float uFlat, uPow; uniform vec3 uBg, uEdge, uAmbient, uDirect, uShine; uniform float uFog; out vec4 o;
vec3 fog(vec3 c, float z){ return mix(c, uBg, clamp(-z * uFog, 0., .7)); }
// How far behind the rim the outline lies in Å, at 0 to 1 of its width.
float behind(float e){ e = clamp(e, 0., 1.); return float(${INK.near}) + float(${INK.far - INK.near}) * e * e; }
vec3 shade(vec3 c, vec3 n, float z, float rim){
  if (uFlat > .5) {
    float e = length(n.xy - vec2(${TONE.x}, ${TONE.y})) - ${TONE.r}, w = max(fwidth(e), 1e-4);
    return fog(mix(c * (1. - ${TONE.dark} * clamp(e / w + .5, 0., 1.)), uEdge, rim), z);
  }
  vec3 L = normalize(vec3(-.45,.6,.75));
  float d = max(dot(n, L), 0.);
  vec3 soft = c * (uAmbient + uDirect * d) + uShine * pow(max(dot(reflect(-L, n), vec3(0.,0.,1.)), 0.), uPow);
  return fog(mix(soft, uEdge, rim * .35), z);
}
float depth(float z){ return clamp(.5 - z / (2. * uDepth), 0., 1.); }
`

/** The light on the molecule. Each number is relative to the default, 1. */
export type Light = {
  /** From the upper left. More of it makes shadows and highlights stronger. */
  direct?: number
  /** From everywhere. More of it makes the picture flatter. */
  ambient?: number
  /** Colour of the direct light, such as #ffe8d0. */
  color?: string
}
export type Shine = { gloss: number; light: Light }
export const SHINE: Shine = { gloss: 0.3, light: {} }
/** Sets how surfaces answer to light. Gloss makes the highlight stronger and smaller together, as on a smoother surface. */
export function shine(gl: WebGL2RenderingContext, p: Prog, { gloss, light: { direct = 1, ambient = 1, color = '#ffffff' } }: Shine): void {
  const rgb = channels(color), times = (k: number) => rgb.map(c => c * direct * k)
  gl.uniform1f(p.u('uPow'), 12 * 2 ** (gloss / 0.3)); gl.uniform3fv(p.u('uAmbient'), Array(3).fill(0.42 * ambient))
  gl.uniform3fv(p.u('uDirect'), times(0.68)); gl.uniform3fv(p.u('uShine'), times((0.28 * gloss) / 0.3))
}
/** Triangles in a colour such as #3366cc. */
export type Mesh = Surface & { color?: string; /** From 0 to 1. Default 1. */ opacity?: number }
/** Meshes with the code that draws them. It comes along with the data, so the viewer does not have to contain it. */
export type Drawing = { meshes: readonly Mesh[]; Painter: new (gl: WebGL2RenderingContext) => Painter }
export interface Painter { draw(meshes: readonly Mesh[], rotation: number[], camera: (p: Prog) => void): void }

/** Red, green and blue from 0 to 1. */
export const channels = (hex: string): number[] => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)

export type Prog = { id: WebGLProgram; u: (n: string) => WebGLUniformLocation | null }
export function program(gl: WebGL2RenderingContext, v: string, f: string): Prog {
  const id = gl.createProgram()!
  for (const [type, src] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]] as const) {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src); gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`Shader: ${gl.getShaderInfoLog(s)}`)
    gl.attachShader(id, s)
  }
  gl.linkProgram(id)
  if (!gl.getProgramParameter(id, gl.LINK_STATUS)) throw new Error(`Program: ${gl.getProgramInfoLog(id)}`)
  const cache = new Map<string, WebGLUniformLocation | null>()
  return { id, u: n => { if (!cache.has(n)) cache.set(n, gl.getUniformLocation(id, n)); return cache.get(n)! } }
}
