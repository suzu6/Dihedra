import type { Scene } from '../figure/scene.ts'
import type { View } from '../spec.ts'
import { fogPerAngstrom } from '../figure/scene.ts'

/*
 * Orthographic WebGL2 renderer. A ball is a camera-facing square whose pixels compute the exact sphere, and a stick
 * does the same for a cylinder. That is 4 vertices per atom whatever the zoom, and the outlines stay round.
 */
const COMMON = `#version 300 es
precision highp float;
uniform mat3 uR; uniform vec3 uC; uniform vec2 uS; uniform float uDepth;
`
const BALL_V = COMMON + `
layout(location=0) in vec3 aPos; layout(location=1) in float aRad; layout(location=2) in vec3 aCol;
out vec2 vUv; flat out float vZ, vR; flat out vec3 vCol;
void main(){
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.;
  vec3 p = uR * (aPos - uC);
  vUv = q * 1.06; vZ = p.z; vR = aRad; vCol = aCol;
  gl_Position = aRad > 0. ? vec4((p.xy + vUv * aRad) * uS, 0., 1.) : vec4(2., 2., 2., 1.);
}`
const SHADE = `
uniform float uFlat; uniform vec3 uBg, uEdge; uniform float uFog; out vec4 o;
vec3 shade(vec3 c, vec3 n, float z, float rim){
  vec3 L = normalize(vec3(-.45,.6,.75));
  float d = max(dot(n, L), 0.);
  vec3 soft = c * (.42 + .68 * d) + .28 * pow(max(dot(reflect(-L, n), vec3(0.,0.,1.)), 0.), 24.);
  vec3 r = mix(soft, c * (.86 + .14 * step(.35, d)), uFlat);
  r = mix(r, uEdge, rim * mix(.35, 1., uFlat));
  return mix(r, uBg, clamp(-z * uFog, 0., .7));
}
float depth(float z){ return clamp(.5 - z / (2. * uDepth), 0., 1.); }
`
const BALL_F = COMMON + SHADE + `
in vec2 vUv; flat in float vZ, vR; flat in vec3 vCol;
void main(){
  float r = length(vUv), w = fwidth(r), a = clamp((1. - r) / w + .5, 0., 1.);
  if (a <= 0.) discard;
  float h = sqrt(max(0., 1. - r * r)), z = vZ + h * vR;
  gl_FragDepth = depth(z);
  o = vec4(shade(vCol, vec3(vUv, h), z, smoothstep(1. - 3.2 * w, 1. - 1.6 * w, r) * smoothstep(.22, .08, w)), a);
}`
const STICK_V = COMMON + `
layout(location=0) in vec3 aA; layout(location=1) in vec3 aB; layout(location=2) in vec4 aCol;
flat out vec3 vA, vD, vCol; flat out float vR, vL; out vec2 vP;
void main(){
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec3 a = uR * (aA - uC), b = uR * (aB - uC), d = b - a;
  float R = aCol.a * .5; // radius is stored as a byte, 0 to 0.5 Å
  vec2 t = length(d.xy) > 1e-4 ? normalize(d.xy) : vec2(1., 0.), n = vec2(-t.y, t.x);
  vL = length(d); vD = d / max(vL, 1e-6); vA = a; vR = R; vCol = aCol.rgb;
  vP = a.xy + t * mix(-R, length(d.xy) + R, q.x) + n * mix(-R, R, q.y) * 1.1;
  gl_Position = vec4(vP * uS, 0., 1.);
}`
const STICK_F = COMMON + SHADE + `
flat in vec3 vA, vD, vCol; flat in float vR, vL; in vec2 vP;
void main(){
  // Ray (vP, z) along z against the cylinder around vA + s·vD.
  vec3 e = vec3(vP - vA.xy, 0.);
  float dz = vD.z, a = 1. - dz * dz;
  if (a < 1e-5) discard;
  float ed = dot(e, vD), b = -ed * dz, c = dot(e, e) - ed * ed - vR * vR, q = b * b - a * c;
  if (q < 0.) discard;
  float t = (-b + sqrt(q)) / a;
  vec3 p = e + vec3(0., 0., t);
  float s = dot(p, vD);
  if (s < 0. || s > vL) discard;
  vec3 n = (p - s * vD) / vR;
  float z = vA.z + p.z;
  gl_FragDepth = depth(z);
  o = vec4(shade(vCol, n, z, uFlat * smoothstep(.55, .3, n.z)), 1.);
}`

export class Renderer {
  readonly canvas: HTMLCanvasElement
  readonly gl: WebGL2RenderingContext
  private ball: Prog; private stick: Prog
  private ballVao: WebGLVertexArrayObject; private stickVao: WebGLVertexArrayObject
  private pos: WebGLBuffer; private rad: WebGLBuffer; private col: WebGLBuffer; private bond: WebGLBuffer; private bondCol: WebGLBuffer
  private scene: Scene | null = null
  private styleKey = ''
  private frameKey = ''
  private sticks = 0
  private rgb = new Uint8Array()

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: false })
    if (!gl) throw new Error('WebGL2 is not available in this browser.')
    this.gl = gl
    this.ball = program(gl, BALL_V, BALL_F); this.stick = program(gl, STICK_V, STICK_F)
    const buf = () => gl.createBuffer()!
    ;[this.pos, this.rad, this.col, this.bond, this.bondCol] = [buf(), buf(), buf(), buf(), buf()]
    const attr = (b: WebGLBuffer, i: number, n: number, type: number = gl.FLOAT, norm = false, stride = 0, off = 0) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, type, norm, stride, off); gl.vertexAttribDivisor(i, 1)
    }
    this.ballVao = gl.createVertexArray()!; gl.bindVertexArray(this.ballVao)
    attr(this.pos, 0, 3); attr(this.rad, 1, 1); attr(this.col, 2, 3, gl.UNSIGNED_BYTE, true)
    this.stickVao = gl.createVertexArray()!; gl.bindVertexArray(this.stickVao)
    attr(this.bond, 0, 3, gl.FLOAT, false, 24, 0); attr(this.bond, 1, 3, gl.FLOAT, false, 24, 12); attr(this.bondCol, 2, 4, gl.UNSIGNED_BYTE, true)
    gl.bindVertexArray(null)
  }

  setScene(s: Scene): void {
    const { gl } = this
    this.scene = s; this.styleKey = this.frameKey = ''
    this.rgb = new Uint8Array(s.t.n * 3)
    s.colors.forEach((c, i) => { const v = parseInt(c.slice(1), 16); this.rgb.set([v >> 16, (v >> 8) & 255, v & 255], 3 * i) })
    gl.bindBuffer(gl.ARRAY_BUFFER, this.col); gl.bufferData(gl.ARRAY_BUFFER, this.rgb, gl.STATIC_DRAW)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pos); gl.bufferData(gl.ARRAY_BUFFER, s.t.n * 12, gl.DYNAMIC_DRAW)
  }

  resize(): void {
    const r = Math.min(2, devicePixelRatio || 1), c = this.canvas
    const [w, h] = [Math.max(1, Math.round(c.clientWidth * r)), Math.max(1, Math.round(c.clientHeight * r))]
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h }
  }

  draw(frame: number, v: View): void {
    const { gl, scene: s } = this
    if (!s) return
    const style = `${v.solvent}|${v.atomScale}`
    if (style !== this.styleKey) {
      this.styleKey = style; this.frameKey = ''
      const r = new Float32Array(s.t.n)
      for (let i = 0; i < r.length; i++) r[i] = s.visible(i, v) ? s.radius(i, v) : 0
      gl.bindBuffer(gl.ARRAY_BUFFER, this.rad); gl.bufferData(gl.ARRAY_BUFFER, r, gl.STATIC_DRAW)
    }
    if (this.frameKey !== String(frame)) {
      this.frameKey = String(frame)
      gl.bindBuffer(gl.ARRAY_BUFFER, this.pos); gl.bufferData(gl.ARRAY_BUFFER, s.t.frames[frame], gl.DYNAMIC_DRAW)
      const h = s.halfBonds(frame, v), n = (this.sticks = h.length / 7)
      const g = new Float32Array(n * 6), c = new Uint8Array(n * 4)
      for (let k = 0; k < n; k++) {
        const i = h[7 * k]
        g.set(h.subarray(7 * k + 1, 7 * k + 7), 6 * k)
        c[4 * k] = this.rgb[3 * i]; c[4 * k + 1] = this.rgb[3 * i + 1]; c[4 * k + 2] = this.rgb[3 * i + 2]
        c[4 * k + 3] = Math.min(255, s.bondRadius(i, v) * 510)
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bond); gl.bufferData(gl.ARRAY_BUFFER, g, gl.DYNAMIC_DRAW)
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bondCol); gl.bufferData(gl.ARRAY_BUFFER, c, gl.DYNAMIC_DRAW)
    }
    this.resize()
    const { width: W, height: H } = this.canvas
    const dark = v.background === 'dark', bg = dark ? [18 / 255, 22 / 255, 28 / 255] : [1, 1, 1]
    gl.viewport(0, 0, W, H); gl.clearColor(bg[0], bg[1], bg[2], 1); gl.enable(gl.DEPTH_TEST); gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    const k = 1 / v.extent, m = Math.min(W, H)
    const run = (p: Prog, vao: WebGLVertexArrayObject, n: number) => {
      if (!n) return
      gl.useProgram(p.id)
      gl.uniformMatrix3fv(p.u('uR'), true, v.rotation)
      gl.uniform3f(p.u('uC'), v.center[0], v.center[1], v.center[2]); gl.uniform2f(p.u('uS'), (k * m) / W, (k * m) / H)
      gl.uniform1f(p.u('uDepth'), this.depth); gl.uniform1f(p.u('uFlat'), v.style === 'flat' ? 1 : 0)
      gl.uniform3f(p.u('uBg'), bg[0], bg[1], bg[2]); gl.uniform1f(p.u('uFog'), fogPerAngstrom(s.t.n, v))
      if (dark) gl.uniform3f(p.u('uEdge'), 0.02, 0.03, 0.04); else gl.uniform3f(p.u('uEdge'), 0.12, 0.14, 0.16)
      gl.bindVertexArray(vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n)
    }
    run(this.ball, this.ballVao, s.t.n); run(this.stick, this.stickVao, this.sticks)
    gl.bindVertexArray(null)
  }
  /** Half the depth range in Å. Set it to the size of the system. */
  depth = 100

  /** Milliseconds from sending a frame until the GPU has finished it. Reading a pixel back forces the wait. */
  time(frame: number, v: View): number {
    const t = performance.now()
    this.draw(frame, v)
    this.gl.readPixels(0, 0, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, new Uint8Array(4))
    return performance.now() - t
  }
  get gpu(): string {
    const e = this.gl.getExtension('WEBGL_debug_renderer_info')
    return String(this.gl.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : this.gl.RENDERER))
  }
}

type Prog = { id: WebGLProgram; u: (n: string) => WebGLUniformLocation | null }
function program(gl: WebGL2RenderingContext, v: string, f: string): Prog {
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
