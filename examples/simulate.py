"""Computes the example trajectories. pip install openmm numpy

python simulate.py alanine-dipeptide.pdb implicit 1701 ala2.xyz
python simulate.py alanine-dipeptide.pdb water 251 ala2-water.xyz

The input is openmmtools/data/alanine-dipeptide-gbsa/alanine-dipeptide.pdb from openmmtools (MIT).
"""
import sys
import numpy as np
from openmm import LangevinMiddleIntegrator, Platform, Vec3
from openmm.app import ForceField, HBonds, Modeller, NoCutoff, PDBFile, PME, Simulation
from openmm.unit import angstrom, femtoseconds, kelvin, nanometer, picosecond

source, mode, frames, out = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
water, box = mode == "water", 28.0
pdb = PDBFile(source)
model = Modeller(pdb.topology, pdb.positions)
if water:
    field = ForceField("amber14-all.xml", "amber14/tip3pfb.xml")
    model.addSolvent(field, model="tip3p", boxSize=Vec3(2.8, 2.8, 2.8) * nanometer)
    options = dict(nonbondedMethod=PME, nonbondedCutoff=0.9 * nanometer)
else:
    field = ForceField("amber14-all.xml", "implicit/obc2.xml")
    options = dict(nonbondedMethod=NoCutoff)
system = field.createSystem(model.topology, constraints=HBonds, **options)
integrator = LangevinMiddleIntegrator(300 * kelvin, 1 / picosecond, 2 * femtoseconds)
integrator.setRandomNumberSeed(7)
sim = Simulation(model.topology, system, integrator, Platform.getPlatformByName("CPU" if water else "Reference"))
sim.context.setPositions(model.positions)
sim.minimizeEnergy()
sim.context.setVelocitiesToTemperature(300 * kelvin, 7)
sim.step(30000 if water else 20000)

atoms = [(a.element.symbol, a.name, a.residue.name) for a in model.topology.atoms()]
backbone, reference = [4, 6, 8, 14, 16], None
lattice = f'Lattice="{box} 0 0 0 {box} 0 0 0 {box}" pbc="T T T" ' if water else ""
with open(out, "w") as f:
    for _ in range(frames):
        sim.step(500)  # 1 ps
        x = sim.context.getState(getPositions=True).getPositions(asNumpy=True).value_in_unit(angstrom)
        if water:  # keep the peptide in the middle, and water molecules whole
            x += box / 2 - x[:22].mean(0)
            for o in range(22, len(x), 3):
                x[o:o + 3] -= box * np.floor(x[o] / box)
        else:  # superpose on the first frame
            x -= x[backbone].mean(0)
            reference = x[backbone].copy() if reference is None else reference
            u, _, vt = np.linalg.svd(x[backbone].T @ reference)
            x = x @ (u @ np.diag([1, 1, np.sign(np.linalg.det(u @ vt))]) @ vt)
        f.write(f"{len(x)}\n{lattice}Properties=species:S:1:pos:R:3:name:S:1:resname:S:1\n")
        f.writelines(f"{s} {p[0]:.3f} {p[1]:.3f} {p[2]:.3f} {n} {r}\n" for (s, n, r), p in zip(atoms, x))
