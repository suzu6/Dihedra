"""Writes the small trajectories that the reader tests compare with. pip install MDAnalysis

python make.py   (in this directory)

MDAnalysis writes the binary files and reads them back; expected.json holds what it read, in angstrom.
"""
import json
import MDAnalysis as mda
import numpy as np
from MDAnalysis.lib.formats.libdcd import DCDFile

rng = np.random.default_rng(5)
expected = {}


def system(waters, extra=0):
    """Rigid waters in random places, which exercises the water branch of XTC, and `extra` single atoms far outside the box."""
    n = 3 * waters + extra
    u = mda.Universe.empty(n, n_residues=waters + extra, atom_resindex=[i // 3 if i < 3 * waters else waters + i - 3 * waters for i in range(n)], trajectory=True)
    u.add_TopologyAttr("name", ["OW", "HW1", "HW2"] * waters + ["AU"] * extra)
    u.add_TopologyAttr("resname", ["SOL"] * waters + ["AU"] * extra)
    return u


def positions(waters, extra, box):
    o = rng.random((waters, 3)) * box
    h = o[:, None] + rng.normal(size=(waters, 2, 3)) * 0.55
    w = np.concatenate([o[:, None], h], axis=1).reshape(-1, 3)
    return np.concatenate([w, rng.normal(size=(extra, 3)) * 400]).astype(np.float32)


def write(name, waters, extra, dims, frames, **kw):
    u = system(waters, extra)
    with mda.Writer(name, u.atoms.n_atoms, **kw) as w:
        for f in range(frames):
            u.atoms.positions = positions(waters, extra, 20.0)
            u.dimensions = None if dims is None else [*(np.array(dims[:3]) + f), *dims[3:]]
            u.trajectory.ts.time = 2.5 * f
            u.trajectory.ts.frame = f
            w.write(u.atoms)
    return u


def record(name, u):
    r = mda.Universe(u._topology, name) if hasattr(u, "_topology") else u
    out = []
    for ts in r.trajectory:
        cell = None if ts.dimensions is None else mda.lib.mdamath.triclinic_vectors(ts.dimensions).ravel().astype(float).round(4).tolist()
        out.append({"time": float(ts.time), "cell": cell, "pos": ts.positions.ravel().astype(float).round(4).tolist()})
    expected[name] = out


for name, waters, extra, dims, kw in [
    ("water.xtc", 40, 0, [20, 21, 22, 90, 90, 90], {}),
    ("wide.xtc", 30, 7, [20, 21, 22, 70, 80, 60], {}),
    ("huge.xtc", 5, 7, [20, 21, 22, 90, 90, 90], {"precision": 6}),
    ("tiny.xtc", 2, 1, None, {}),
    ("water.trr", 12, 2, [20, 21, 22, 70, 80, 60], {}),
    ("water.dcd", 12, 2, [20, 21, 22, 70, 80, 60], {}),
    ("nocell.dcd", 4, 0, None, {}),
]:
    u = write(name, waters, extra, dims, 3, **kw)
    record(name, u)

u = system(4)
u.atoms.positions = positions(4, 0, 20.0)
u.dimensions = [20, 21, 22, 90, 90, 90]
u.atoms.write("water.gro")
json.dump(expected, open("expected.json", "w"), separators=(",", ":"))
