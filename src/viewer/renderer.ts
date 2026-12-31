import type { Scene } from '../figure/scene.ts'
import { backdrop, type View } from '../spec.ts'
import { fogPerAngstrom, INK } from '../figure/scene.ts'
import { invert } from '../core/cell.ts'
import { channels, COMMON, program, SHADE, shine, SHINE, type Drawing, type Painter, type Prog, type Shine } from './shade.ts'

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1]

/*
 * Orthographic WebGL2 renderer. A ball is a camera-facing square whose pixels compute the exact sphere, and a stick
 * does the same for a cylinder. That is 4 vertices per atom whatever the zoom, and the outlines stay round.
 * The square also holds the outline, which writes its own depth (see INK), so outlines need no second pass over the atoms or the picture.
 */
const BALL_V = COMMON + `
layout(location=0) in vec3 aPos; layout(location=1) in float aRad; layout(location=2) in vec3 aCol;
out vec2 vUv; flat out float vZ, vR; flat out vec3 vCol;
void main(){
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.;
  vec3 p = uR * (aPos - uC);
  vUv = q * (1. + (ink(aRad) + .5 * uPx) / max(aRad, 1e-6)); vZ = p.z; vR = aRad; vCol = aCol;
  gl_Position = aRad > 0. ? vec4((p.xy + vUv * aRad) * uS, 0., 1.) : vec4(2., 2., 2., 1.);
}`
const BALL_F = COMMON + SHADE + `
in vec2 vUv; flat in float vZ, vR; flat in vec3 vCol;
void main(){
  // Distances are in Å from the rim. A pixel belongs to the ball up to the rim, and to the outline from there on.
  float r = length(vUv), line = ink(vR), e = (r - 1.) * vR, w = uPx / vR, ball = clamp(.5 - e / uPx, 0., 1.), a = clamp(.5 + (line - e) / uPx, 0., 1.);
  if (a <= 0.) discard;
  float h = sqrt(max(0., 1. - r * r)), z = vZ + h * vR;
  vec3 c = shade(vCol, vec3(vUv, h), z, (1. - uFlat) * smoothstep(1. - 3.2 * w, 1. - 1.6 * w, r) * smoothstep(.22, .08, w));
  gl_FragDepth = depth(uLine > 0. && ball < .5 ? vZ - behind(e / line) : z);
  o = vec4(uLine > 0. ? mix(fog(uEdge, vZ * float(${INK.fade})), c, ball) : c, a);
}`
// Atom data lives in textures, so a bond is only a pair of atom numbers. Each bond is drawn as two halves, one from each atom.
const ROW = 2048
const STICK_V = COMMON + `
layout(location=0) in uvec2 aBond;
uniform highp sampler2D uPos; uniform sampler2D uCol; uniform int uEnd; uniform mat3 uH, uInv; uniform vec3 uPbc;
flat out vec3 vA, vD, vCol; flat out float vR, vL; out vec2 vP;
ivec2 at(uint i){ return ivec2(int(i) % ${ROW}, int(i) / ${ROW}); }
void main(){
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  uint i = uEnd == 0 ? aBond.x : aBond.y, j = uEnd == 0 ? aBond.y : aBond.x;
  vec4 c = texelFetch(uCol, at(i), 0);
  float R = c.a * .5; // radius is stored as a byte, 0 to 0.5 Å
  if (R <= 0.) { gl_Position = vec4(2., 2., 2., 1.); return; }
  vec3 p = texelFetch(uPos, at(i), 0).xyz, e = texelFetch(uPos, at(j), 0).xyz - p;
  e -= uH * (round(uInv * e) * uPbc); // the nearest image, so a bond across the boundary shows on both sides
  vec3 a = uR * (p - uC), d = uR * e * .5, b = a + d;
  vec2 t = length(d.xy) > 1e-4 ? normalize(d.xy) : vec2(1., 0.), n = vec2(-t.y, t.x);
  vL = length(d); vD = d / max(vL, 1e-6); vA = a; vR = R; vCol = c.rgb;
  vP = a.xy + t * mix(-R, length(d.xy) + R, q.x) + n * mix(-1., 1., q.y) * (R + ink(R) + .5 * uPx);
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
  // As for a ball: Å from the side of the stick, and beyond it the outline at the depth of the axis.
  float line = ink(vR), side = sqrt(max(0., vR * vR - q / a)) - vR, body = clamp(.5 - side / uPx, 0., 1.), cover = clamp(.5 + (line - side) / uPx, 0., 1.);
  if (cover <= 0.) discard;
  float t = (-b + sqrt(max(q, 0.))) / a;
  vec3 p = e + vec3(0., 0., t);
  float s = dot(p, vD);
  if (s < 0. || s > vL) discard;
  vec3 n = (p - s * vD) / max(vR, vR + side);
  float z = vA.z + p.z;
  gl_FragDepth = depth(uLine > 0. && body < .5 ? vA.z + s * dz - behind(side / line) : z);
  vec3 k = shade(vCol, n, z, 0.);
  o = vec4(uLine > 0. ? mix(fog(uEdge, z * float(${INK.fade})), k, body) : k, cover);
}`

// The edges of the cell: 12 lines between the 8 corners.
const CELL_V = COMMON + `
uniform mat3 uH;
out float vZ;
void main(){
  int e = gl_VertexID >> 1, axis = e / 4, k = e % 4;
  vec3 f = vec3(0.);
  f[(axis + 1) % 3] = float(k & 1); f[(axis + 2) % 3] = float(k >> 1); f[axis] = float(gl_VertexID & 1);
  vec3 p = uR * (uH * f - uC);
  vZ = p.z; gl_Position = vec4(p.xy * uS, 0., 1.);
}`
const CELL_F = COMMON + `
uniform vec3 uEdge; in float vZ; out vec4 o;
void main(){ gl_FragDepth = clamp(.5 - vZ / (2. * uDepth), 0., 1.); o = vec4(uEdge, 1.); }`

export class Renderer {
  readonly canvas: HTMLCanvasElement
  readonly gl: WebGL2RenderingContext
  private ball: Prog; private stick: Prog; private box: Prog
  private ballVao: WebGLVertexArrayObject; private stickVao: WebGLVertexArrayObject; private boxVao: WebGLVertexArrayObject
  private pos: WebGLBuffer; private rad: WebGLBuffer; private col: WebGLBuffer; private bond: WebGLBuffer
  private posTex: WebGLTexture; private colTex: WebGLTexture; private maxAtoms: number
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
    this.ball = program(gl, BALL_V, BALL_F); this.stick = program(gl, STICK_V, STICK_F); this.box = program(gl, CELL_V, CELL_F)
    const buf = () => gl.createBuffer()!
    ;[this.pos, this.rad, this.col, this.bond] = [buf(), buf(), buf(), buf()]
    const tex = () => {
      const t = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, t)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      return t
    }
    this.posTex = tex(); this.colTex = tex()
    this.maxAtoms = ROW * gl.getParameter(gl.MAX_TEXTURE_SIZE)
    const attr = (b: WebGLBuffer, i: number, n: number, type: number = gl.FLOAT, norm = false, stride = 0, off = 0) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, type, norm, stride, off); gl.vertexAttribDivisor(i, 1)
    }
    this.ballVao = gl.createVertexArray()!; gl.bindVertexArray(this.ballVao)
    attr(this.pos, 0, 3); attr(this.rad, 1, 1); attr(this.col, 2, 3, gl.UNSIGNED_BYTE, true)
    this.stickVao = gl.createVertexArray()!; gl.bindVertexArray(this.stickVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bond); gl.enableVertexAttribArray(0); gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, 0, 0); gl.vertexAttribDivisor(0, 1)
    this.boxVao = gl.createVertexArray()!
    gl.bindVertexArray(null)
  }

  setScene(s: Scene): void {
    const { gl } = this
    this.scene = s; this.styleKey = this.frameKey = ''
    this.rgb = new Uint8Array(s.t.n * 3)
    s.colors.forEach((c, i) => { const v = parseInt(c.slice(1), 16); this.rgb.set([v >> 16, (v >> 8) & 255, v & 255], 3 * i) })
    gl.bindBuffer(gl.ARRAY_BUFFER, this.col); gl.bufferData(gl.ARRAY_BUFFER, this.rgb, gl.STATIC_DRAW)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pos); gl.bufferData(gl.ARRAY_BUFFER, s.t.n * 12, gl.DYNAMIC_DRAW)
    const rows = Math.min(Math.ceil(s.t.n / ROW), this.maxAtoms / ROW)
    gl.bindTexture(gl.TEXTURE_2D, this.posTex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB32F, ROW, rows, 0, gl.RGB, gl.FLOAT, null)
    gl.bindTexture(gl.TEXTURE_2D, this.colTex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, ROW, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
  }
  /** Fills a texture with one texel per atom: the full rows, then the rest of the last one. */
  private fill(t: WebGLTexture, a: Float32Array | Uint8Array, per: number, format: number, type: number): void {
    const { gl } = this, n = a.length / per, full = Math.floor(n / ROW)
    gl.bindTexture(gl.TEXTURE_2D, t)
    if (full) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ROW, full, format, type, a, 0)
    if (n % ROW) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, full, n % ROW, 1, format, type, a, full * ROW * per)
  }

  private resize(size?: [number, number]): void {
    const r = Math.min(2, devicePixelRatio || 1), c = this.canvas
    const [w, h] = size ?? [Math.max(1, Math.round(c.clientWidth * r)), Math.max(1, Math.round(c.clientHeight * r))]
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h }
  }

  /** `size` is in pixels, in place of what the canvas fills on the page. */
  draw(frame: number, v: View, size?: [number, number]): void {
    const { gl, scene: s } = this
    if (!s) return
    const style = `${v.solvent}|${v.atomScale}|${v.spheres}|${v.bondScale}`
    if (style !== this.styleKey) {
      this.styleKey = style; this.frameKey = ''
      const r = new Float32Array(s.t.n)
      for (let i = 0; i < r.length; i++) r[i] = s.visible(i, v) ? s.radius(i, v) : 0
      gl.bindBuffer(gl.ARRAY_BUFFER, this.rad); gl.bufferData(gl.ARRAY_BUFFER, r, gl.STATIC_DRAW)
      if (r.length <= this.maxAtoms) {
        const c = new Uint8Array(4 * r.length)
        for (let i = 0; i < r.length; i++) {
          for (let k = 0; k < 3; k++) c[4 * i + k] = this.rgb[3 * i + k]
          c[4 * i + 3] = s.visible(i, v) ? Math.min(255, s.bondRadius(i, v) * 510) : 0
        }
        this.fill(this.colTex, c, 4, gl.RGBA, gl.UNSIGNED_BYTE)
      }
    }
    if (this.frameKey !== String(frame)) {
      this.frameKey = String(frame)
      gl.bindBuffer(gl.ARRAY_BUFFER, this.pos); gl.bufferData(gl.ARRAY_BUFFER, s.t.frames[frame], gl.DYNAMIC_DRAW)
      const b = s.t.n <= this.maxAtoms ? s.bonds(frame) : new Uint32Array()
      this.sticks = b.length / 2
      if (this.sticks) {
        this.fill(this.posTex, s.t.frames[frame], 3, gl.RGB, gl.FLOAT)
        gl.bindBuffer(gl.ARRAY_BUFFER, this.bond); gl.bufferData(gl.ARRAY_BUFFER, b, gl.DYNAMIC_DRAW)
      }
    }
    this.resize(size)
    const { width: W, height: H } = this.canvas
    const { dark, color } = backdrop(v), bg = channels(color), cell = s.t.cells[frame]
    gl.viewport(0, 0, W, H); gl.clearColor(bg[0], bg[1], bg[2], 1); gl.enable(gl.DEPTH_TEST); gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    const k = 1 / v.extent, m = Math.min(W, H)
    const camera = (p: Prog) => {
      gl.uniformMatrix3fv(p.u('uR'), true, v.rotation)
      gl.uniform3f(p.u('uC'), v.center[0], v.center[1], v.center[2]); gl.uniform2f(p.u('uS'), (k * m) / W, (k * m) / H)
      gl.uniform1f(p.u('uDepth'), this.depth); gl.uniform1f(p.u('uFlat'), v.style === 'flat' ? 1 : 0)
      gl.uniform3f(p.u('uBg'), bg[0], bg[1], bg[2]); gl.uniform1f(p.u('uFog'), fogPerAngstrom(s.t.n, v))
      gl.uniform1f(p.u('uPx'), 2 / (k * m)); gl.uniform1f(p.u('uLine'), v.style === 'flat' ? (INK.most * 2) / k : 0)
      shine(gl, p, this.shine)
      if (dark) gl.uniform3f(p.u('uEdge'), 0.02, 0.03, 0.04); else gl.uniform3f(p.u('uEdge'), 0.12, 0.14, 0.16)
    }
    const run = (p: Prog, vao: WebGLVertexArrayObject, n: number, more?: () => void) => {
      if (!n) return
      gl.useProgram(p.id); camera(p)
      gl.bindVertexArray(vao)
      if (more) more(); else gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n)
    }
    run(this.ball, this.ballVao, s.t.n); if (this.bonds) run(this.stick, this.stickVao, this.sticks, () => {
      const p = this.stick
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.colTex); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.posTex)
      gl.uniform1i(p.u('uPos'), 0); gl.uniform1i(p.u('uCol'), 1)
      // Row vectors in memory are the columns that GLSL expects, so H turns fractions into Å, and the inverse turns Å into fractions.
      gl.uniformMatrix3fv(p.u('uH'), false, cell ? cell.m : IDENTITY); gl.uniformMatrix3fv(p.u('uInv'), false, cell ? invert(cell.m) : IDENTITY)
      gl.uniform3fv(p.u('uPbc'), cell ? cell.pbc.map(Number) : [0, 0, 0])
      for (const end of [0, 1]) { gl.uniform1i(p.u('uEnd'), end); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.sticks) }
    })
    if (this.cell && cell) run(this.box, this.boxVao, 1, () => {
      gl.uniformMatrix3fv(this.box.u('uH'), false, cell.m)
      if (dark) gl.uniform3f(this.box.u('uEdge'), 0.62, 0.68, 0.74); else gl.uniform3f(this.box.u('uEdge'), 0.35, 0.41, 0.48)
      gl.drawArrays(gl.LINES, 0, 24)
    })
    gl.bindVertexArray(null)
    // Last, because what is behind a surface must be there already to show through it.
    if (this.meshes) (this.painter ??= new this.meshes.Painter(gl)).draw(this.meshes.meshes, v.rotation, camera)
  }
  shine: Shine = SHINE
  meshes: Drawing | null = null
  private painter: Painter | null = null
  /** Whether bonds are drawn, and the edges of the cell. */
  bonds = true
  cell = false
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
