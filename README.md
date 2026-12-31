# Dihedra

Click atoms in a molecular dynamics trajectory, and get the publication figure of how they move.

> Early prototype. The name, the file format and the API may still change.

1. Open a trajectory or a single structure. See [what it reads](#files).
2. Click 2, 3 or 4 atoms to track a distance, an angle or a dihedral over all frames.
3. Click a point in the time series or a basin in the free-energy map to see that moment in 3D.
4. Read the current value next to each measurement in 3D. `"values": false` in the view, or the 数値 box, leaves only the names.
5. Choose the frames to average, on the bar above the plots against time. Means come with an error that knows about correlation, and with a remark when something speaks against them.
6. Export the structure, time series, distributions, free-energy map and g(r) as one SVG or 600 dpi PNG, at the printed width of a journal column.

## Only the molecule

The button 分子だけ表示 hides the plots and the figure, and the molecule fills the window with its playback controls. An address opens an example like that at once: `viewer.html#co2-graphene-3d`. Without `-3d` the plots are there. The same address works in an `<iframe>` on another page.

## Outlines

Atoms have flat colours, one step of shadow and an outline (`"style": "flat"` in the view, 輪郭線 on the page). The width of the outline follows the depth behind it: full in front of the background and of other molecules, thin between bonded atoms. Small atoms get thinner lines, and distant lines fade first, so a crowded box stays readable. The 3D view and the figure follow the same rules. `"style": "soft"`, or 立体, shades the atoms like solid balls instead.

## Which part of the run to average

The page shows what the trajectory itself says about the run, below each other on one time axis: the density or the volume of the cell, how far the large molecule or the surface has moved from the first frame, the numbers that an extended XYZ file gives per frame, such as an energy, and the atoms you measure. Press any of these plots to see the structure at that moment.

Drag on the bar above them to choose the averaged frames. Every mean, the distributions, the free-energy map, g(r) and the adsorption panels then use only those, and the figure shades them. In the settings file:

```json
"average": { "start": 60, "stop": 401 },
"properties": ["density", "rmsd", "file:energy"],
"figure": { "panels": ["structure", "properties"] }
```

Frames count from 0, and `stop` is not included. The page and the caption say when a value still drifts within these frames, and when it stays correlated for too long to give an error. They never say that a run has reached equilibrium, because a trajectory cannot show that. The force field, the time step and the thermostat are not in these files either.

## In your own app

> Not on npm yet. `npm run build:package` makes the package in `build/npm`, and `npm pack ./build/npm` a file that `npm install` takes.

The 3D view is a part that other web apps can use. It fills an element, brings no buttons and no text of its own, depends on no framework and no other package, and adds about 20 kB to a page.

```ts
import { fromArrays } from 'dihedra'
import { Viewer } from 'dihedra/viewer'

const viewer = new Viewer(document.querySelector('#molecule')!)       // give the element a height
await viewer.load(fromArrays({ symbols: ['O', 'H', 'H'], positions }))  // xyzxyz… in Å, frame after frame
viewer.on('select', atoms => console.log(atoms))
viewer.play()
```

- `load()` takes `fromArrays()`, any other source of frames, or a trajectory in memory. A single structure is a trajectory of one frame. `openFiles(files)` reads the formats in the [table below](#files) from a file input.
- `set()` changes the look at any time: `view` (direction, zoom, `background` such as `#f4f5f6`, `style`, water, `spheres: 'vdw'` for a space-filling model, `bondScale`), `selection`, `lines` (2 to 4 atoms with their distance or angle), `marks` (circled atoms), `labels` (a text at an atom, or in the middle of several), `colors` and `sizes` of single atoms, `gloss` from 0 (matte) to 1 (polished), `light` (`direct`, `ambient`, `color`), both for `style: 'soft'`, `bonds`, `cell`, `speed` and `loop`.
- `view.rotation` holds the screen axes as rows. `direction(azimuth, elevation)` makes one from angles in degrees, and a larger `view.extent` moves away. `project(point)` says where a point in Å is on the picture.
- `seek(frame)`, `play()`, `pause()`, `fit()` and `image()`, a PNG of what is on screen. `image({ width: 1280, height: 720 })` draws it at that size, for example for the frames of a video. `frame`, `length`, `playing`, `selection` and `view` tell the present state.
- `on()` reports `select`, `pick`, `frame`, `view`, `stop` and `error`. Only what the reader and playback do is reported, not what your code sets, so two viewers can follow each other without an echo.
- Bonds are guessed from distances in every frame. If you know them, say so: `load(source, { bonds: [[0, 1], [0, 2]] })`.
- `pageScroll: true` leaves the wheel and vertical swipes to the page.
- `destroy()` gives the memory and the GPU context back. Call it when the element goes away, because browsers allow only about 16 such contexts.

Orbitals and densities come from a part of their own, `dihedra/meshes`, which adds about 4 kB only to pages that use it:

```ts
import { isosurface, meshes, readCube } from 'dihedra/meshes'

const cube = readCube(text)                       // a Gaussian cube file, with one orbital or several
await viewer.load(fromArrays(cube))
viewer.set({ meshes: meshes([
  { ...isosurface(cube.grids[0], 0.02), color: '#2f6fe0', opacity: 0.75 },
  { ...isosurface(cube.grids[0], -0.02), color: '#e0453a', opacity: 0.75 },
]) })
viewer.fit()                                      // makes room for the surfaces
```

- The level has the unit of the file. A surface is open where it reaches the edge of the grid.
- `tube(points)` is a round line, such as the path of an atom, and `meshes()` takes any other triangles too.
- Surfaces do not move while a trajectory plays, and they are not in the SVG figure. `image()` has them.

In React:

```tsx
import { useEffect, useRef } from 'react'
import { Viewer, type PlayableSource } from 'dihedra/viewer'

type Props = { source: PlayableSource; frame: number; selection: number[]; onSelect(atoms: number[]): void }

export function Molecule({ source, frame, selection, onSelect }: Props) {
  const box = useRef<HTMLDivElement>(null), viewer = useRef<Viewer>(null), latest = useRef({ frame, selection, onSelect })
  latest.current = { frame, selection, onSelect }

  useEffect(() => {
    const v = (viewer.current = new Viewer(box.current!))
    v.on('select', atoms => latest.current.onSelect(atoms))
    return () => { viewer.current = null; v.destroy() }
  }, [])
  useEffect(() => {
    const v = viewer.current!
    v.load(source, { frame: latest.current.frame }).then(shown => { if (shown) v.set({ selection: latest.current.selection }) }, console.error)
  }, [source])
  useEffect(() => { if (viewer.current?.length) viewer.current.seek(frame).catch(console.error) }, [frame])
  useEffect(() => { if (viewer.current?.length) viewer.current.set({ selection }) }, [selection])

  return <div ref={box} style={{ height: 320 }} />
}
```

Large files are better read in workers, which also search for the bonds. Where the worker's file ends up depends on the bundler, so you start it. This line works in Vite:

```ts
import { openInWorkers } from 'dihedra/workers'

const source = await openInWorkers(input.files!, () => new Worker(new URL('dihedra/worker', import.meta.url), { type: 'module' }))
await viewer.load(source)
// later: source.close() stops the workers
```

A strict content security policy needs `'wasm-unsafe-eval'` in `script-src` for the fast bond search, and works without it at a lower speed.

## Molecules on a surface

Open a slab with molecules on it, and the surface is found on its own: the atoms bonded into an endless sheet or solid. The page then shows, and the figure can contain:

- the height of the molecules above the surface against time, as a density map, with the path of up to three molecules that you clicked in 3D,
- the number of adsorbed molecules against time,
- the density at each height,
- the tilt of the adsorbed molecules, relative to random orientations.

`node cli/dihedra.ts figure examples/co2-graphene.dtrj examples/adsorption.json -o adsorption.svg` draws the bundled example.

In the settings file this is one entry. `{}` is enough; these are all the choices:

```json
"adsorption": {
  "surface": "auto",      // or {"elements": ["Ti", "O"]} or {"resnames": ["SLB"]}
  "species": "CO2",       // default: the most common molecule that is not water
  "sides": "both",        // each molecule from the nearer face; or "top", "bottom"
  "cutoff": "auto",       // adsorbed below this height in Å
  "axis": "auto",         // or "long", "normal", or {"from": [0], "to": [1, 2]} within the molecule
  "height": "auto",       // from the "plane" of the outermost layer, or from the "nearest" surface atom
  "track": [896, 1019]    // any atom of up to three molecules
}
```

(JSON has no comments; remove them.) The averages follow [`average`](#which-part-of-the-run-to-average), to leave out the uptake. The analysis keeps histograms and not frames: `adsorption(source, options)` in the library reads any frame source once, one frame at a time.

## Run

Needs Node 22.18 or later.

```sh
npm ci
npm run dev      # http://127.0.0.1:5178, a page of live examples; the viewer is at /viewer.html
npm test
npm run build && npm run test:browser   # the pages in headless Chromium; first: npx playwright install chromium
npm run build:package && npm run test:package   # the npm package, installed in another app
npm run bench    # reading and analysis speed on this machine
```

## Without a browser

The view, the measurements and the layout are one JSON file, which the app shows and accepts. Node draws the same figure from it, without a GPU, so a script or an AI agent can edit a figure and reproduce it.

```sh
node cli/dihedra.ts info examples/ala2-water.dtrj                      # atoms, frames, cell, molecules: JSON
node cli/dihedra.ts atoms examples/ala2-water.dtrj --molecule 0        # names and bonded neighbours: CSV
node cli/dihedra.ts measure examples/ala2.dtrj 4,6,8,14 5,17 -o a.csv  # values: CSV, and a report: JSON
node cli/dihedra.ts spec examples/ala2.dtrj 4,6,8,14 -o fig.json          # every setting of a figure, to edit: JSON
node cli/dihedra.ts figure examples/ala2.dtrj examples/ramachandran.json -o figure.png
```

- `info` and `atoms` find the indices, so nobody has to guess them.
- `measure` with `-o` reports which atoms were measured, by name, whether they are bonded, and the mean and spread. Read it to catch a wrong index. Without `-o`, the CSV goes to stdout.
- `figure` writes `.svg`, `.png` or `.gif`. A GIF shows the figure over time, and a line in the plots against time marks the frame: `-o a.gif --frames 0:100 --fps 5`. `--dpi 150` is enough for an agent to look at its own figure; the default, 600, is for print. PNG and GIF need the package [`dihedra-png`](png), which is part of this repository and brings the font, so it looks the same on every computer. An SVG shows up to 6,000 atoms and a PNG up to 200,000.
- Every command reads its files, writes its result and keeps nothing, so the same input gives the same output.
- The command line reads every format in the table below, one frame at a time. XTC, TRR and DCD hold only coordinates, so add the file that names the atoms: `measure run.xtc 4,6,8,14 --top system.gro -o a.csv`. `--frames 1000:5000:10` measures a part.
- Names from another file are checked: the number of atoms, the elements if the trajectory has them, and whether hydrogens have one bond. A system without hydrogens in the wrong order cannot be noticed, and the report says so.
- Results go to stdout, warnings and errors to stderr. The exit code is 1 for wrong input and 2 for a wrong command.
- Bonds and molecules are guessed from distances in the first frame.

Atom indices are 0-based, as in ASE.

The same from code is [`examples/figure.ts`](examples/figure.ts): `node examples/figure.ts` writes `figure.svg`.

## Files

| Format | Read | Atoms come from |
| --- | --- | --- |
| XTC, TRR (GROMACS), DCD (CHARMM, NAMD, LAMMPS) | frame by frame | a second file: GRO, PDB, PSF, XYZ or a LAMMPS data file |
| LAMMPS text dump | frame by frame | its `element` column, or a LAMMPS data file |
| XYZ, extended XYZ, GRO, VASP XDATCAR, POSCAR and CONTCAR | frame by frame | the file |
| PDB, DTRJ | at once | the file |

Choose both files together, or drop them on the page together. Frames are read when they are needed, so a trajectory can be larger than memory. Reading, bond search and passes over all frames run in the background.

LAMMPS dumps are sorted by atom id, and their lengths are taken as Å (units `real` or `metal`). Elements in a GRO file are guessed from the atom names. The time in a DCD is not used, because programs write it in different units.

```ts
import { frames } from 'dihedra'
import { openFile } from 'dihedra/node'

const source = await openFile('run.xtc', 'system.gro')
for await (const { index, pos, cell, time } of frames(source, { step: 10 })) { /* one frame in memory */ }
```

## Surfaces

Metal atoms that form a slab or a particle (13 or more bonded together) are drawn as touching balls, without bonds among them. Bonds to an adsorbate are kept. The first view is from the side, with z upwards.

## What the numbers mean

- Distances, angles and dihedrals follow the chain of atoms you picked, using the nearest periodic image at every step. This is exact for skewed cells too. For two atoms that are not in one molecule, the distance is the one to the nearest copy.
- Dihedrals run from −180° to 180° with the IUPAC sign. Their mean and spread are circular.
- The free energy is −kT ln P of the raw histogram. No Jacobian is removed, and bins that were never visited stay white. It says nothing about convergence.
- ± after a mean is its standard error. Frames that follow each other are alike, so it comes from block averages, with the block length chosen by the rule of [Lee et al.](https://doi.org/10.1103/PhysRevE.83.066706) With fewer than about 20 independent values there is no error, because in tests on series with a known one the result was then far too small. It covers only what the run has visited: a state that it never reached is not in the error. SD is the spread over frames.
- A drift is reported when the straight line through the averaged values changes by more than 3 times the standard error of that change. A start that has not settled is reported when the first 5, 10 or 20% differ from the rest by more than 4 times what chance allows.
- RMSD compares the atoms other than hydrogen of the one largest molecule with the first frame, after the best shift and turn. The molecule is first put together along its bonds, so the cell boundary does not matter. For a sheet or solid that goes on through the boundary only the shift is taken out, and each atom is compared with the nearest copy of its old place. There is none for a liquid of small molecules.
- Density is the mass of everything in the cell divided by its volume. For a slab the volume is shown instead, because the density would count the empty space.
- Numbers from an extended XYZ file, such as `energy=`, are shown as they are. The file does not say their units.
- g(r) stops at half the smallest cell width.
- Height is the distance of a molecule's centre of mass from the mean plane of the outermost surface layer, along the surface normal, in the same frame. It follows a surface that drifts or vibrates, but not local bumps, so it is only used on a flat face: one with at most 5% of its area more than 1 Å off that plane in the first frame.
- On a stepped or rough surface the page and the figure show the distance to the nearest surface atom instead, up to 15 Å, and say so on the axis and in the caption. The density is then divided by the space that there is at each distance in the first frame, and the tilt is measured from the direction away from the atoms nearby. This distance is not a height: over a hollow site it is longer than the height above the plane, so do not compare cutoffs between the two. Coverage is per area of the cell's cross-section, without the risers of the steps. `"height": "plane"` can still be forced; the panels are then marked as not reliable.
- What counts as adsorbed depends on the cutoff. The automatic one is where the density has fallen 90% of the way from the first peak to the valley behind it. The caption gives the cutoff, and the mean count for one 0.5 Å shorter and longer.
- The tilt is measured from the outward normal and divided by its share for random orientations, sin θ. Without that, every molecule would seem to prefer lying flat.
- The surface and the molecules are decided in the first frame. Reactions are not followed. Molecules bonded to a metal in that frame count as adsorbed; on any other surface they are taken for a part of it, until you name the surface by element.
- XYZ files do not say how much time lies between frames. The axis counts frames until you enter the interval.

## Limits

- The number and order of atoms must stay the same in every frame.
- NetCDF and HDF5 trajectories cannot be read, nor compressed or binary LAMMPS dumps.
- Bonds come from distances, are found again in every frame, and are searched for up to 1.5 million atoms. Larger systems are drawn as spheres.
- The structure panel of a figure takes at most 6,000 visible atoms, and 200,000 in a PNG or GIF from the command line.

## WebAssembly

Two loops are compiled from C: finding bonds and unpacking XTC. The result is in the repository, so no compiler is needed. Each has a TypeScript twin with identical results for pages that forbid WebAssembly. After changing `wasm/kernels.c`, run `node wasm/build.mjs` (needs clang and wasm-ld).

## Examples

`box` is alanine dipeptide in water at 300 K and 1 bar with Amber14 and TIP3P-FB, 200 ps with one frame per 0.5 ps, computed with OpenMM and `examples/simulate_box.py`. The molecules were first moved apart on purpose, so the run starts too thin and the first part of it must not be averaged.

`co2-graphene` is 120 CO2 molecules on both faces of a flexible graphene bilayer at 300 K, 1.5 ns with one frame per 5 ps, computed for this repository with OpenMM and `examples/simulate_adsorption.py`, which names the force fields. All molecules start in the gas, so the first 100 ps or so are uptake. Temperature and amount were chosen to show exchange with the gas; nothing was compared with experiment.

`cu-co` is 20 CO molecules landing on Cu(111) with a step one atom high, 472 atoms at 300 K, 20 ps with one frame per 40 fs. It was computed for this repository with the machine-learned potential [MACE-MP-0a small](https://github.com/ACEsuit/mace-foundations) (MIT) and `examples/simulate_stepped_cu.py`, which gives the set-up. `examples/cu-co.json` holds the settings of its figure. It shows bonds that form during a run, and the analysis of a surface that is not flat. Do not take numbers about CO on copper from it:

- It is one run, all of it uptake: molecules still land after 17 ps, so the count is not an equilibrium coverage.
- The model binds CO too strongly. Relaxed on flat Cu(111) it gives −1.25 eV in the fcc hollow and −0.85 eV on top, where [PBE gives −0.85 and −0.74 eV](https://arxiv.org/abs/2507.21789), and experiments find CO on top. So how much adsorbs, where, and that nothing leaves again are not results.
- There is no dispersion correction, and CO molecules in the gas attract each other more than they should.

`ala2` and `ala2-water` were computed for this repository with OpenMM and `examples/simulate.py`: alanine dipeptide at 300 K with Amber14, in implicit solvent (OBC2) and in TIP3P-FB water, one frame per ps. They are too short for converged free energies. The starting structure comes from [openmmtools](https://github.com/choderalab/openmmtools) (MIT).

## Third-party

[`png/`](png) holds Liberation Sans, under the [SIL Open Font License](png/fonts/LICENSE), and depends on [resvg](https://github.com/thx/resvg-js) (MPL-2.0), which renders PNG files. The package `dihedra` itself contains neither.
