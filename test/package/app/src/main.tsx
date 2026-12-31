import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { fromArrays, openFiles } from 'dihedra'
import { direction, Viewer } from 'dihedra/viewer'
import { isosurface, meshes, readCube, tube } from 'dihedra/meshes'
import { openInWorkers } from 'dihedra/workers'
import { Molecule } from './Molecule'

// Water that turns, in a small cell. O at the origin, and one hydrogen to the right.
const N = 20, positions = new Float64Array(9 * N)
for (let f = 0; f < N; f++) positions.set([0, 0, 0, 0.96, 0, 0, 0.96 * Math.cos(1.2 + f / 10), 0.96 * Math.sin(1.2 + f / 10), 0], 9 * f)
const water = fromArrays({ numbers: [8, 1, 1], positions, cell: [6, 0, 0, 0, 6, 0, 0, 0, 6] })

function App() {
  const [frame, setFrame] = useState(0), [selection, setSelection] = useState<number[]>([]), [count, setCount] = useState(2)
  return <>
    <button id="next" onClick={() => setFrame(f => f + 1)}>Next</button>
    <button id="fewer" onClick={() => setCount(c => c - 1)}>Fewer</button>
    <output id="selection">{selection.join()}</output>
    {Array.from({ length: count }, (_, i) => <div className="box" key={i}><Molecule source={water} frame={frame} selection={selection} onSelect={setSelection} /></div>)}
    <div id="bare" />
  </>
}
createRoot(document.getElementById('app')!).render(<StrictMode><App /></StrictMode>)

const worker = () => new Worker(new URL('dihedra/worker', import.meta.url), { type: 'module' })
const kit = { Viewer, direction, fromArrays, openFiles, openInWorkers, water, worker, isosurface, meshes, readCube, tube }
export type Kit = typeof kit
Object.assign(window, { kit })
