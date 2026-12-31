/** Surfaces in the 3D view. This is a part of its own, so that a page without surfaces does not load it. */
import type { Surface } from '../core/isosurface.ts'
import { isHex } from '../spec.ts'
import { channels, COMMON, program, SHADE, type Drawing, type Mesh, type Painter, type Prog } from './shade.ts'

export { readCube, type Cube, type Grid } from '../core/cube.ts'
export { isosurface, tube } from '../core/isosurface.ts'
export type { Drawing, Mesh, Surface }

const VERTEX = COMMON + `
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNormal; layout(location=2) in vec4 aCol;
out vec3 vN; out float vZ; out vec4 vCol;
void main(){
  vec3 p = uR * (aPos - uC);
  vN = uR * aNormal; vZ = p.z; vCol = aCol;
  gl_Position = vec4(p.xy * uS, -p.z / uDepth, 1.);
}`
const FRAGMENT = COMMON + SHADE + `
in vec3 vN; in float vZ; in vec4 vCol;
void main(){
  vec3 n = normalize(vN);
  if (n.z < 0.) n = -n; // the inside, seen through the front or an open end
  o = vec4(shade(vCol.rgb, n, vZ, uFlat * smoothstep(.4, .2, n.z)), vCol.a);
}`

class MeshPainter implements Painter {
  private gl: WebGL2RenderingContext
  private prog: Prog
  private vao: WebGLVertexArrayObject
  private buffers: WebGLBuffer[]
  private meshes: readonly Mesh[] | null = null
  private solid = 0
  /** Of the triangles that let light through: their corners, their centres, and the corners again from back to front. */
  private clear = new Uint32Array(); private centres = new Float32Array(); private sorted = new Uint32Array()
  private towards = ''

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl; this.prog = program(gl, VERTEX, FRAGMENT)
    this.vao = gl.createVertexArray()!; gl.bindVertexArray(this.vao)
    this.buffers = [0, 1, 2, 3].map(() => gl.createBuffer()!)
    for (const i of [0, 1]) { gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[i]); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 0, 0) }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[2]); gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, 0, 0)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers[3])
    gl.bindVertexArray(null)
  }
  private take(meshes: readonly Mesh[]): void {
    const { gl } = this, sum = (f: (m: Mesh) => number) => meshes.reduce((s, m) => s + f(m), 0), n = sum(m => m.positions.length)
    const pos = new Float32Array(n), nor = new Float32Array(n), col = new Uint8Array((n / 3) * 4), solid: Uint32Array[] = [], clear: Uint32Array[] = []
    let at = 0
    for (const m of meshes) {
      pos.set(m.positions, at); nor.set(m.normals, at)
      const rgba = [...channels(m.color ?? '#8a9099'), m.opacity ?? 1].map(c => Math.round(c * 255)), first = at / 3
      for (let i = first; i < first + m.positions.length / 3; i++) col.set(rgba, 4 * i)
      ;(rgba[3] < 255 ? clear : solid).push(m.indices.map(i => i + first))
      at += m.positions.length
    }
    const join = (a: Uint32Array[]) => { const out = new Uint32Array(a.reduce((s, x) => s + x.length, 0)); let o = 0; for (const x of a) { out.set(x, o); o += x.length } return out }
    const s = join(solid), c = (this.clear = join(clear))
    this.solid = s.length; this.sorted = new Uint32Array(c.length); this.centres = new Float32Array(c.length); this.towards = ''
    for (let i = 0; i < c.length; i += 3) for (let k = 0; k < 3; k++) this.centres[i + k] = (pos[3 * c[i] + k] + pos[3 * c[i + 1] + k] + pos[3 * c[i + 2] + k]) / 3
    ;[pos, nor, col].forEach((a, i) => { gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[i]); gl.bufferData(gl.ARRAY_BUFFER, a, gl.STATIC_DRAW) })
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, 4 * (s.length + c.length), gl.DYNAMIC_DRAW); gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, s)
    this.meshes = meshes
  }
  /** Puts the triangles in order, from back to front, by counting how many lie in each of 65,536 depths. */
  private sort([x, y, z]: number[]): void {
    const { centres: c, clear, sorted } = this, n = c.length / 3, depth = new Float32Array(n), count = new Uint32Array(65537)
    let lo = Infinity, hi = -Infinity
    for (let i = 0; i < n; i++) { const d = (depth[i] = x * c[3 * i] + y * c[3 * i + 1] + z * c[3 * i + 2]); if (d < lo) lo = d; if (d > hi) hi = d }
    const k = 65535 / (hi - lo || 1)
    for (let i = 0; i < n; i++) count[Math.floor((depth[i] - lo) * k) + 1]++
    for (let i = 0; i < 65536; i++) count[i + 1] += count[i]
    for (let i = 0; i < n; i++) { const to = 3 * count[Math.floor((depth[i] - lo) * k)]++; sorted[to] = clear[3 * i]; sorted[to + 1] = clear[3 * i + 1]; sorted[to + 2] = clear[3 * i + 2] }
  }
  draw(meshes: readonly Mesh[], rotation: number[], camera: (p: Prog) => void): void {
    const { gl } = this
    gl.bindVertexArray(this.vao)
    if (meshes !== this.meshes) this.take(meshes)
    const towards = rotation.slice(6), key = towards.join()
    if (this.clear.length && key !== this.towards) { this.towards = key; this.sort(towards); gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 4 * this.solid, this.sorted) }
    gl.useProgram(this.prog.id); camera(this.prog)
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE)
    if (this.solid) gl.drawElements(gl.TRIANGLES, this.solid, gl.UNSIGNED_INT, 0)
    if (this.clear.length) {
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false)
      gl.drawElements(gl.TRIANGLES, this.clear.length, gl.UNSIGNED_INT, 4 * this.solid)
      gl.disable(gl.BLEND); gl.depthMask(true)
    }
    gl.bindVertexArray(null)
  }
}

/** Makes surfaces ready for `set({ meshes })` of a viewer. They stay where they are while a trajectory plays. */
export function meshes(list: Mesh[]): Drawing {
  for (const m of list) {
    if (m.positions.length % 3 || m.normals.length !== m.positions.length || m.indices.length % 3) throw new Error('A mesh needs three numbers for each corner, as many for its normal, and three corners for each triangle.')
    const n = m.positions.length / 3
    for (let i = 0; i < m.indices.length; i++) if (m.indices[i] >= n) throw new Error(`A triangle names corner ${m.indices[i]}, and there are ${n}.`)
    if (m.color !== undefined && !isHex(m.color)) throw new Error('color must be written as #ff8800.')
    if (m.opacity !== undefined && !(m.opacity >= 0 && m.opacity <= 1)) throw new Error('opacity must be a number from 0 to 1.')
  }
  return { meshes: [...list], Painter: MeshPainter }
}
