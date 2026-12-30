import { writeFile } from 'node:fs/promises'
import { buildFigure, normalizeSpec, toTrajectory } from 'dihedra'
import { openFile } from 'dihedra/node'

const source = await openFile('examples/ala2.dtrj')
const trajectory = await toTrajectory(source)
await source.close?.()

const spec = normalizeSpec({
  time: { perFrame: 1, unit: 'ps' },
  measurements: [
    { label: 'φ', atoms: [4, 6, 8, 14] },
    { label: 'ψ', atoms: [6, 8, 14, 16] },
  ],
}, trajectory)
const { svg, caption } = buildFigure(trajectory, spec)
await writeFile('figure.svg', svg)
console.log(caption)
