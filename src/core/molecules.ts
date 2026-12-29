/** Molecule number of every atom: atoms joined by bonds share one. Numbered from 0 in the order of their first atom. */
export function molecules(n: number, bonds: ArrayLike<number>): { of: Int32Array; count: number } {
  const root = Int32Array.from({ length: n }, (_, i) => i)
  const find = (i: number): number => { while (root[i] !== i) i = root[i] = root[root[i]]; return i }
  for (let k = 0; k < bonds.length; k += 2) {
    const [a, b] = [find(bonds[k]), find(bonds[k + 1])]
    // The smallest atom index stays the root, so roots are met in ascending order below.
    if (a < b) root[b] = a; else root[a] = b
  }
  const of = new Int32Array(n)
  let count = 0
  for (let i = 0; i < n; i++) { const r = find(i); of[i] = r === i ? count++ : of[r] }
  return { of, count }
}

/** Hill order: C, then H, then the rest alphabetically; purely alphabetical without carbon. */
export function formula(symbols: Iterable<string>): string {
  const c = new Map<string, number>()
  for (const s of symbols) c.set(s, (c.get(s) ?? 0) + 1)
  const rank = (s: string) => (c.has('C') ? (s === 'C' ? 0 : s === 'H' ? 1 : 2) : 0)
  return [...c.keys()].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1)).map(s => s + (c.get(s)! > 1 ? c.get(s) : '')).join('')
}
