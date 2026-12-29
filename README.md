# Dihedra

Click atoms in a molecular dynamics trajectory, and get the publication figure of how they move.

> Early prototype. The name, the file format and the API may still change.

1. Open a trajectory (`.xyz`, extended XYZ or `.pdb`), or a single structure.
2. Click 2, 3 or 4 atoms to track a distance, an angle or a dihedral over all frames.
3. Click a point in the time series or a basin in the free-energy map to see that moment in 3D.
4. Read the current value next to each measurement in 3D. `"values": false` in the view, or the 数値 box, leaves only the names.
5. Export the structure, time series, distributions, free-energy map and g(r) as one SVG or 600 dpi PNG, at the printed width of a journal column.

## Run

Needs Node 22.18 or later.

```sh
npm ci
npm run dev      # http://127.0.0.1:5178
npm test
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
- `figure` writes `.svg`, `.png` or `.gif`. A GIF shows the figure over time, and a line in the time series marks the frame: `-o a.gif --frames 0:100 --fps 5`. `--dpi 150` is enough for an agent to look at its own figure; the default, 600, is for print. The PNG uses a font that comes with this repository, so it looks the same on every computer. An SVG shows up to 6,000 atoms and a PNG up to 200,000.
- Every command reads its files, writes its result and keeps nothing, so the same input gives the same output.
- Results go to stdout, warnings and errors to stderr. The exit code is 1 for wrong input and 2 for a wrong command.
- Bonds and molecules are guessed from distances in the first frame.

Atom indices are 0-based, as in ASE.

## What the numbers mean

- Distances, angles and dihedrals follow the chain of atoms you picked, using the nearest periodic image at every step. This is exact for skewed cells too. For two atoms that are not in one molecule, the distance is the one to the nearest copy.
- Dihedrals run from −180° to 180° with the IUPAC sign. Their mean and spread are circular.
- The free energy is −kT ln P of the raw histogram. No Jacobian is removed, and bins that were never visited stay white. It says nothing about convergence.
- ± is the standard deviation over frames. Frames are correlated, so it is not an error bar.
- g(r) stops at half the smallest cell width.
- XYZ files do not say how much time lies between frames. The axis counts frames until you enter the interval.

## Limits

- No XTC, DCD or TRR yet. The number and order of atoms must stay the same in every frame.
- All frames are held in memory, at 12 bytes per atom and frame.
- Bonds come from distances and are searched for up to 60,000 atoms. Larger systems are drawn as spheres.

## Examples

Both were computed for this repository with OpenMM and `examples/simulate.py`: alanine dipeptide at 300 K with Amber14, in implicit solvent (OBC2) and in TIP3P-FB water, one frame per ps. They are too short for converged free energies. The starting structure comes from [openmmtools](https://github.com/choderalab/openmmtools) (MIT).

## Third-party

`fonts/` holds Liberation Sans, under the [SIL Open Font License](fonts/LICENSE). PNG files are rendered by [resvg](https://github.com/thx/resvg-js) (MPL-2.0), an optional dependency.
