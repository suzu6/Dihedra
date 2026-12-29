// The two loops that decide how fast a large trajectory plays: finding bonds, and unpacking XTC.
// Each has a plain TypeScript twin that gives the same result and is used where WebAssembly is not allowed.
// Build: node wasm/build.mjs (needs clang with the wasm32 target and wasm-ld)
#include <stdint.h>
#include <wasm_simd128.h>

#define EXPORT(name) __attribute__((export_name(#name)))
extern unsigned char __heap_base;
EXPORT(heap) uint32_t heap(void) { return ((uint32_t)&__heap_base + 15) & ~15u; }

static inline int32_t imin(int32_t a, int32_t b) { return a < b ? a : b; }

// Bonds. pos: xyz per atom; rad: radius per atom; m, inv: cell and its inverse, row vectors; g: boxes along each axis; pbc: 0 or 1 each;
// o: origin of the box. Scratch: at[n], start[boxes + 1], fill[boxes], ord[n], S[4n]. Returns the number of pairs, which may exceed `room`;
// only `room` are written.
EXPORT(bonds)
uint32_t bonds(uint32_t n, const float *pos, const float *rad, const double *m, const double *inv, const double *o, const int32_t *g, const int32_t *pbc,
               float tol, uint32_t *at, uint32_t *start, uint32_t *fill, uint32_t *ord, float *S, uint32_t *out, uint32_t room) {
  const int32_t gx = g[0], gy = g[1], gz = g[2], boxes = gx * gy * gz;
  for (int32_t c = 0; c <= boxes; c++) start[c] = 0;
  for (uint32_t i = 0; i < n; i++) {
    const double x = pos[3 * i] - o[0], y = pos[3 * i + 1] - o[1], z = pos[3 * i + 2] - o[2];
    int32_t q[3];
    for (int k = 0; k < 3; k++) {
      double f = x * inv[k] + y * inv[3 + k] + z * inv[6 + k];
      if (pbc[k]) f -= __builtin_floor(f);
      const int32_t c = (int32_t)(f * g[k]);
      q[k] = c > 0 ? imin(c, g[k] - 1) : 0;
    }
    const uint32_t c = q[0] + gx * (q[1] + gy * q[2]);
    at[i] = c;
    start[c + 1]++;
  }
  for (int32_t c = 0; c < boxes; c++) { start[c + 1] += start[c]; fill[c] = start[c]; }
  for (uint32_t i = 0; i < n; i++) {
    const double x = pos[3 * i] - o[0], y = pos[3 * i + 1] - o[1], z = pos[3 * i + 2] - o[2];
    double w[3];
    for (int k = 0; k < 3; k++) w[k] = pbc[k] ? __builtin_floor(x * inv[k] + y * inv[3 + k] + z * inv[6 + k]) : 0;
    const uint32_t s = fill[at[i]]++;
    ord[s] = i;
    S[4 * s] = x - w[0] * m[0] - w[1] * m[3] - w[2] * m[6];
    S[4 * s + 1] = y - w[0] * m[1] - w[1] * m[4] - w[2] * m[7];
    S[4 * s + 2] = z - w[0] * m[2] - w[1] * m[5] - w[2] * m[8];
    S[4 * s + 3] = rad[i];
  }
  uint32_t found = 0;
  for (int32_t z = 0; z < gz; z++) for (int32_t y = 0; y < gy; y++) for (int32_t x = 0; x < gx; x++) {
    const int32_t c = x + gx * (y + gy * z);
    const uint32_t s0 = start[c], s1 = start[c + 1];
    if (s0 == s1) continue;
    for (int k = 13; k < 27; k++) {
      int32_t u = x + k % 3 - 1, v = y + k / 3 % 3 - 1, w = z + k / 9 - 1, a = 0, b = 0, d = 0;
      if (u < 0) { if (!pbc[0]) continue; u += gx; a = -1; } else if (u >= gx) { if (!pbc[0]) continue; u -= gx; a = 1; }
      if (v < 0) { if (!pbc[1]) continue; v += gy; b = -1; } else if (v >= gy) { if (!pbc[1]) continue; v -= gy; b = 1; }
      if (w >= gz) { if (!pbc[2]) continue; w -= gz; d = 1; }
      const int32_t e = u + gx * (v + gy * w);
      const uint32_t t0 = start[e], t1 = start[e + 1];
      if (t0 == t1) continue;
      // Subtracting the shift from the first atom, with −tol in the fourth lane, leaves dx dy dz and the sum of the radii in one vector.
      const v128_t shift = wasm_f32x4_make(a * m[0] + b * m[3] + d * m[6], a * m[1] + b * m[4] + d * m[7], a * m[2] + b * m[5] + d * m[8], 0);
      for (uint32_t s = s0; s < s1; s++) {
        const float reach = S[4 * s + 3] + tol;
        const v128_t p = wasm_f32x4_replace_lane(wasm_f32x4_sub(wasm_v128_load(S + 4 * s), shift), 3, -reach);
        for (uint32_t t = k == 13 ? s + 1 : t0; t < t1; t++) {
          const v128_t q = wasm_f32x4_sub(wasm_v128_load(S + 4 * t), p), r = wasm_f32x4_mul(q, q);
          const float r2 = wasm_f32x4_extract_lane(r, 0) + wasm_f32x4_extract_lane(r, 1) + wasm_f32x4_extract_lane(r, 2);
          if (r2 < wasm_f32x4_extract_lane(r, 3) && r2 > 0.16f) {
            if (found < room) {
              const uint32_t i = ord[s], j = ord[t];
              out[2 * found] = i < j ? i : j;
              out[2 * found + 1] = i < j ? j : i;
            }
            found++;
          }
        }
      }
    }
  }
  return found;
}

static const int32_t MAGIC[] = {
  0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 10, 12, 16, 20, 25, 32, 40, 50, 64, 80, 101, 128, 161, 203, 256, 322, 406, 512, 645, 812, 1024, 1290, 1625, 2048,
  2580, 3250, 4096, 5060, 6501, 8192, 10321, 13003, 16384, 20642, 26007, 32768, 41285, 52015, 65536, 82570, 104031, 131072, 165140, 208063,
  262144, 330280, 416127, 524287, 660561, 832255, 1048576, 1321122, 1664510, 2097152, 2642245, 3329021, 4194304, 5284491, 6658042, 8388607,
  10568983, 13316085, 16777216};
#define SIZES (int32_t)(sizeof MAGIC / sizeof *MAGIC)

struct any { uint64_t v; } __attribute__((packed)); // may lie at any address
typedef struct { const uint8_t *b; uint64_t at; } Bits;
// Up to 57 bits, most significant first. Reads 8 bytes, so the buffer needs 8 spare bytes at its end.
static inline uint64_t take(Bits *s, int32_t k) {
  if (!k) return 0;
  const uint64_t w = __builtin_bswap64(((const struct any *)(s->b + (s->at >> 3)))->v) << (s->at & 7);
  s->at += k;
  return w >> (64 - k);
}
// Three numbers packed as (x·sy + y)·sz + z. The bytes come least significant first, the bits within a byte most significant first.
static inline void three(Bits *s, int32_t bits, uint32_t sy, uint32_t sz, int32_t *r) {
  const int32_t whole = (bits - 1) >> 3, left = bits - 8 * whole;
  if (bits <= 57) {
    const uint64_t w = take(s, bits);
    // Whole bytes at the top in file order: reversing them gives the number.
    uint64_t v = whole ? __builtin_bswap64(w >> left << (64 - 8 * whole)) : 0;
    v |= (w & ((1ull << left) - 1)) << (8 * whole);
    if (v >> 32) { const uint64_t q = v / sz; r[2] = v - q * sz; r[0] = q / sy; r[1] = q - (uint64_t)(uint32_t)r[0] * sy; }
    else { const uint32_t u = v, q = u / sz; r[2] = u - q * sz; r[0] = q / sy; r[1] = q - r[0] * sy; }
    return;
  }
  // Long division by 32-bit digits, because 128-bit arithmetic would need a library.
  uint32_t v[3] = {0, 0, 0};
  for (int32_t k = 0; k <= whole; k++) v[k >> 2] |= (uint32_t)take(s, k < whole ? 8 : left) << (8 * (k & 3));
  uint64_t rem = 0; uint32_t q[3];
  for (int k = 2; k >= 0; k--) { rem = rem << 32 | v[k]; q[k] = rem / sz; rem %= sz; }
  r[2] = rem;
  rem = 0;
  for (int k = 2; k >= 0; k--) { rem = rem << 32 | q[k]; q[k] = rem / sy; rem %= sy; }
  r[1] = rem; r[0] = q[0];
}

// XTC. Returns 1, or 0 when the data does not make sense. `one` is the width of each coordinate when bits is 0.
EXPORT(xtc)
int32_t xtc(const uint8_t *b, uint32_t bytes, float *out, uint32_t n, uint32_t want, const int32_t *min, const int32_t *size, int32_t bits, const int32_t *one,
            int32_t small, double scale) {
  Bits s = {b, 0};
  const uint64_t limit = 8ull * bytes;
  int32_t c[3], p[3], q[3], sz = MAGIC[small], half = sz >> 1, run = 0;
  uint32_t i = 0;
  while (i < want) {
    if (bits) three(&s, bits, size[1], size[2], c); else for (int k = 0; k < 3; k++) c[k] = take(&s, one[k]);
    for (int k = 0; k < 3; k++) p[k] = c[k] + min[k];
    i++;
    int32_t change = 0;
    if (take(&s, 1)) { run = take(&s, 5); change = run % 3 - 1; run -= change + 1; }
    if (run) {
      if (i + run / 3 > n) return 0;
      for (int32_t k = 0; k < run; k += 3) {
        three(&s, small, sz, sz, c);
        for (int a = 0; a < 3; a++) q[a] = c[a] + p[a] - half;
        i++;
        for (int a = 0; a < 3; a++) *out++ = q[a] * scale;
        if (!k) for (int a = 0; a < 3; a++) *out++ = p[a] * scale;
        for (int a = 0; a < 3; a++) p[a] = q[a];
      }
    } else for (int a = 0; a < 3; a++) *out++ = p[a] * scale;
    if (change) {
      small += change;
      if (small < 9 || small >= SIZES) return 0;
      sz = MAGIC[small]; half = sz >> 1;
    }
    if (s.at > limit) return 0;
  }
  return 1;
}
