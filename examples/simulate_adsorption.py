"""Computes the adsorption example: CO2 gas on both faces of a flexible graphene bilayer. pip install openmm numpy

python simulate_adsorption.py 301 co2-graphene.xyz [seed]

Every molecule starts in the gas, so the first part of the run is uptake and not equilibrium.
CO2: TraPPE (Potoff & Siepmann, AIChE J. 2001, 47, 1676), with a flexible angle (Harris & Yung, J. Phys. Chem. 1995, 99, 12021).
Carbon sheet: Lennard-Jones of Steele (28 K, 3.40 Å), OPLS-AA aromatic bonded terms with r0 = 1.42 Å. Unlike pairs: Lorentz-Berthelot.
"""
import sys
import numpy as np
import openmm as mm
from openmm import unit as u

frames, out = int(sys.argv[1]), sys.argv[2]
seed = int(sys.argv[3]) if len(sys.argv) > 3 else 7
CC, NX, NY, GAP, LZ, NCO2, T, KB = 1.42, 14, 8, 3.35, 64.0, 120, 300.0, 0.00831446
LX, LY = NX * CC * 3**0.5, NY * CC * 3
rng = np.random.default_rng(seed)

# Two sheets in AB stacking around the middle of the box.
unit4 = np.array([[0, 0], [0.5, 1 / 6], [0.5, 0.5], [0, 2 / 3]]) * [CC * 3**0.5, CC * 3]
sheet = np.array([p + [i * CC * 3**0.5, j * CC * 3] for i in range(NX) for j in range(NY) for p in unit4])
slab = np.array([[x, (y + k * CC) % LY, LZ / 2 + (k - 0.5) * GAP] for k in range(2) for x, y in sheet])
S = len(sheet)
box = np.array([LX, LY, LZ])

gas = []
while len(gas) < NCO2:
    c = rng.random(3) * box
    if abs(c[2] - LZ / 2) < GAP / 2 + 9:
        continue
    d = [(c - g[0] + box / 2) % box - box / 2 for g in gas]
    if d and np.min(np.linalg.norm(d, axis=1)) < 4.5:
        continue
    v = rng.normal(size=3)
    v *= 1.16 / np.linalg.norm(v)
    gas.append([c, c + v, c - v])
pos = np.vstack([slab, np.concatenate(gas)])

system = mm.System()
system.setDefaultPeriodicBoxVectors(*(np.diag(box) / 10))
nb = mm.NonbondedForce()
nb.setNonbondedMethod(nb.PME); nb.setCutoffDistance(1.2); nb.setUseDispersionCorrection(False)
bond, angle, tors = mm.HarmonicBondForce(), mm.HarmonicAngleForce(), mm.PeriodicTorsionForce()
for f in (bond, angle, tors):
    f.setUsesPeriodicBoundaryConditions(True)
for _ in range(2 * S):
    system.addParticle(12.011); nb.addParticle(0, 0.340, 28 * KB)
pairs = []
for k in range(2):
    p = slab[k * S:(k + 1) * S, :2]
    d = p[:, None] - p[None]
    d -= box[:2] * np.round(d / box[:2])
    i, j = np.where(np.triu(np.linalg.norm(d, axis=2) < 1.6, 1))
    pairs += [(int(a) + k * S, int(b) + k * S) for a, b in zip(i, j)]
near = [[] for _ in range(2 * S)]
for a, b in pairs:
    near[a].append(b); near[b].append(a); bond.addBond(a, b, CC / 10, 2 * 469 * 418.4)
assert all(len(n) == 3 for n in near)
for j, n in enumerate(near):
    for a in range(3):
        for b in range(a):
            angle.addAngle(n[a], j, n[b], 2 * np.pi / 3, 2 * 63 * 4.184)
for b, c in pairs:
    for a in near[b]:
        for d in near[c]:
            if a != c and d != b:
                tors.addTorsion(a, b, c, d, 2, np.pi, 7.25 / 2 * 4.184)
links = list(pairs)
for m in range(NCO2):
    c = 2 * S + 3 * m
    for mass, q, sigma, eps in ((12.011, 0.70, 0.280, 27), (15.999, -0.35, 0.305, 79), (15.999, -0.35, 0.305, 79)):
        system.addParticle(mass); nb.addParticle(q, sigma, eps * KB)
    system.addConstraint(c, c + 1, 0.116); system.addConstraint(c, c + 2, 0.116)
    angle.addAngle(c + 1, c, c + 2, np.pi, 1236)
    links += [(c, c + 1), (c, c + 2)]
nb.createExceptionsFromBonds(links, 0, 0)
for f in (nb, bond, angle, tors, mm.CMMotionRemover(100)):
    system.addForce(f)

# Weak friction, so that the gas moves almost freely.
integrator = mm.LangevinMiddleIntegrator(T, 0.1, 0.002)
integrator.setRandomNumberSeed(seed)
ctx = mm.Context(system, integrator, mm.Platform.getPlatformByName("CPU"))
ctx.setPositions(pos / 10)
mm.LocalEnergyMinimizer.minimize(ctx, 10, 200)
ctx.setVelocitiesToTemperature(T, seed)
names = ["C"] * (2 * S) + ["C", "O1", "O2"] * NCO2
res = ["GRA"] * (2 * S) + ["CO2"] * (3 * NCO2)
with open(out, "w") as f:
    for k in range(frames):
        if k:
            integrator.step(2500)  # 5 ps
        x = ctx.getState(getPositions=True).getPositions(asNumpy=True).value_in_unit(u.angstrom)
        # The free sheet drifts. Keep it in the middle, and molecules whole.
        x = x + box / 2 - x[:2 * S].mean(0)
        x[:2 * S] -= box * np.floor(x[:2 * S] / box)
        for c in range(2 * S, len(x), 3):
            x[c:c + 3] -= box * np.floor(x[c] / box)
        f.write(f'{len(x)}\nLattice="{LX:.5f} 0 0 0 {LY:.5f} 0 0 0 {LZ}" pbc="T T T" Properties=species:S:1:pos:R:3:name:S:1:resname:S:1\n')
        f.writelines(f"{n[0]} {p[0]:.3f} {p[1]:.3f} {p[2]:.3f} {n} {r}\n" for n, r, p in zip(names, res, x))
        f.flush()
