"""Computes the stepped-surface example: CO adsorbing on Cu(111) with a step, with a machine-learned potential.

pip install ase torch==2.8.0 mace-torch==0.3.17 mace-mlx==0.5.0      mace-mlx is for the GPU of a Mac; --cpu does without
python simulate_stepped_cu.py run --out out      20 ps, about 40 min on an Apple M5: out/cu-co.xyz, one frame per 20 fs
python simulate_stepped_cu.py nve --steps 1000 --every 5 --out nve      the drift of the total energy without a thermostat

cu-co.dtrj is every second frame of that run, with whole CO molecules put back into the cell.

Slab: 4 layers of Cu(111), 8 x 12 atoms, plus a strip 6 rows wide that covers half of the top: one step up and one
step down, one atom high. The two lowest layers do not move. 20 CO start as gas above the slab.
A Langevin thermostat acts on the third layer only, so CO and the surface move by the model's forces alone,
and the heat of adsorption has to leave through the metal.
Model: MACE-MP-0a small (MIT, trained on PBE and PBE+U), without a dispersion correction. Of the five MIT
models tried, three let CO reach Cu(111) without a barrier, and of these it binds CO least and has the weakest attraction
between CO molecules in the gas. Both are still too strong.
"""
import argparse, json, os, sys, time
from pathlib import Path
import numpy as np
from ase import Atoms, units
from ase.build import fcc111
from ase.constraints import FixAtoms
from ase.io import write
from ase.md.langevin import Langevin
from ase.md.velocitydistribution import MaxwellBoltzmannDistribution
from ase.md.verlet import VelocityVerlet

A0, NX, NY, NZ, STRIP, NCO, T, GAS, SEED = 3.613, 8, 12, 4, 6, 20, 300.0, 16.0, 11
MODEL = 'small'  # MACE-MP-0a small (MIT)
WALL_K = 1.0  # eV/Å², keeps the gas from crossing to the lower face through the periodic boundary


class Ceiling:
    """Half-harmonic wall on z for the C atoms."""
    def __init__(self, idx, z, k): self.idx, self.z, self.k = np.array(idx), z, k
    def over(self, atoms): return np.maximum(atoms.positions[self.idx, 2] - self.z, 0)
    def adjust_positions(self, atoms, new): pass
    def adjust_momenta(self, atoms, p): pass
    def adjust_forces(self, atoms, f): f[self.idx, 2] -= self.k * self.over(atoms)
    def adjust_potential_energy(self, atoms): return 0.5 * self.k * float((self.over(atoms) ** 2).sum())
    def get_removed_dof(self, atoms): return 0
    def index_shuffle(self, atoms, ind): raise IndexError
    def todict(self): return {'name': 'Ceiling', 'kwargs': {}}


def build():
    slab = fcc111('Cu', (NX, NY, NZ + 1), a=A0, vacuum=0, orthogonal=True)
    top = slab.get_tags() == 1
    ys = np.unique(slab.positions[top, 1].round(3))
    keep = ~top | np.isin(slab.positions[:, 1].round(3), ys[3:3 + STRIP])
    slab = slab[keep]
    slab.set_tags(slab.get_tags() - 1)  # 0 strip, 1..4 layers from the top
    slab.info = {}
    slab.positions[:, 2] += 3 - slab.positions[:, 2].min()
    rng = np.random.default_rng(SEED)
    ztop = slab.positions[:, 2].max()
    box = np.array([*slab.cell.lengths()[:2], 0])
    c = []
    while len(c) < NCO:
        p = np.array([rng.random() * box[0], rng.random() * box[1], ztop + 4.0 + rng.random() * (GAS - 4.5)])
        d = np.array(c).reshape(-1, 3) - p
        d[:, :2] -= box[:2] * np.round(d[:, :2] / box[:2])
        if len(c) and np.linalg.norm(d, axis=1).min() < 3.8: continue
        c.append(p)
    v = rng.normal(size=(NCO, 3)); v *= 1.141 / np.linalg.norm(v, axis=1)[:, None]
    co = Atoms('CO' * NCO, positions=np.stack([np.array(c) - v / 2, np.array(c) + v / 2], 1).reshape(-1, 3), tags=[-1] * 2 * NCO)
    s = slab + co
    s.cell[2] = [0, 0, ztop + GAS + 8]
    s.pbc = True
    return s, ztop + GAS


def constrain(s, ceiling):
    c = np.flatnonzero(s.symbols == 'C')
    s.set_constraint([FixAtoms(np.flatnonzero(s.get_tags() >= 3))] + ([Ceiling(c, ceiling, WALL_K)] if len(c) else []))


def temps(s):
    v2 = (s.get_momenta() ** 2).sum(1) / s.get_masses()
    tag = s.get_tags(); t = lambda m: float(v2[m].sum() / (3 * m.sum() * units.kB)) if m.any() else float('nan')
    return t((tag == 2)), t((tag == 1) | (tag == 0)), t(tag == -1)


def calculator(cpu):
    if cpu:
        from mace.calculators import mace_mp
        return mace_mp(model=MODEL, device='cpu', default_dtype='float64')
    # On an M5 the default matrix product is less precise: 10 meV/atom off mace-torch, and equal to it with this.
    os.environ.setdefault('MLX_ENABLE_TF32', '0')
    from mace_mlx.calculators import mace_mp
    return mace_mp(model=MODEL)


def langevin(s, dt, seed, everything=False):
    tag = s.get_tags()
    g = np.where(tag == 2, 0.01, 0.0) if not everything else np.where(tag < 0, 0.0, 0.01)
    return Langevin(s, dt * units.fs, temperature_K=T, friction=g[:, None] / units.fs, fixcm=False, rng=np.random.default_rng(seed))


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('mode', choices=['build', 'nve', 'run']); ap.add_argument('--steps', type=int, default=20000)
    ap.add_argument('--dt', type=float, default=1.0); ap.add_argument('--every', type=int, default=20)
    ap.add_argument('--equil', type=int, default=1000); ap.add_argument('--cpu', action='store_true'); ap.add_argument('--out', default='out')
    a = ap.parse_args(); out = Path(a.out); out.mkdir(exist_ok=True, parents=True)
    s, ceiling = build()
    if a.mode == 'build':
        write(out / 'start.xyz', s, format='extxyz'); print(len(s), s.symbols, s.cell.lengths(), 'ceiling', ceiling); return
    calc = calculator(a.cpu)
    # The metal alone first: 1 ps to 300 K, so that the gas meets a warm surface.
    metal = s.get_tags() >= 0
    slab = s[metal]; constrain(slab, ceiling); slab.calc = calc
    rng = np.random.default_rng(SEED)
    MaxwellBoltzmannDistribution(slab, temperature_K=T, rng=rng)
    langevin(slab, a.dt, SEED + 1, everything=True).run(a.equil)
    co = s[~metal]; MaxwellBoltzmannDistribution(co, temperature_K=T, rng=rng)
    p = np.zeros((len(s), 3)); p[metal] = slab.get_momenta(); p[~metal] = co.get_momenta()
    s.positions[metal] = slab.positions
    constrain(s, ceiling); s.set_momenta(p); s.calc = calc

    dyn = VelocityVerlet(s, a.dt * units.fs) if a.mode == 'nve' else langevin(s, a.dt, SEED + 2)
    traj, log = out / 'cu-co.xyz', open(out / 'log.csv', 'w')
    traj.unlink(missing_ok=True)
    print('time_ps,epot_eV,ekin_eV,etot_eV,T_thermostat_K,T_surface_K,T_CO_K,max_force', file=log, flush=True)
    t0 = time.perf_counter()

    def record():
        e, k = s.get_potential_energy(), s.get_kinetic_energy()
        ps = dyn.nsteps * a.dt / 1000
        print(f'{ps:.4f},{e:.5f},{k:.5f},{e + k:.5f},' + ','.join(f'{x:.1f}' for x in temps(s)) + f',{np.abs(s.get_forces()).max():.2f}', file=log, flush=True)
        if a.mode == 'run':
            f = Atoms(s.symbols, positions=s.positions, cell=s.cell, pbc=True); f.info = {'time': round(ps, 4)}
            write(traj, f, format='extxyz', append=True)
            if dyn.nsteps % 1000 == 0: write(out / 'restart.xyz', Atoms(s.symbols, positions=s.positions, cell=s.cell, pbc=True, momenta=s.get_momenta(), tags=s.get_tags()), format='extxyz')
        if not np.isfinite(e) or temps(s)[1] > 3000: sys.exit('the run blew up')
        if dyn.nsteps % 500 == 0: print(f'{ps:.2f} ps, {time.perf_counter() - t0:.0f} s', flush=True)
    dyn.attach(record, interval=a.every)
    dyn.run(a.steps)
    json.dump({**vars(a), 'seconds': time.perf_counter() - t0, 'atoms': len(s), 'T': T, 'NCO': NCO, 'a0': A0, 'seed': SEED, 'ceiling': ceiling}, open(out / 'run.json', 'w'), indent=1)


main()
