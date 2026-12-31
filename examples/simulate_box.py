"""Computes the example of a box that finds its density. pip install openmm numpy

python simulate_box.py alanine-dipeptide.pdb 401 box.xyz

The input is openmmtools/data/alanine-dipeptide-gbsa/alanine-dipeptide.pdb from openmmtools (MIT).
Alanine dipeptide in water at constant pressure. All molecules are first moved apart by 8 %, so the run starts too thin on purpose
and the first part of it must not be averaged. Each frame says its potential energy in kJ/mol and its temperature in K.
"""
import sys
import numpy as np
from openmm import LangevinMiddleIntegrator, MonteCarloBarostat, Platform, Vec3
from openmm.app import ForceField, HBonds, Modeller, PDBFile, PME, Simulation
from openmm.unit import angstrom, bar, femtoseconds, kelvin, kilojoule_per_mole, nanometer, picosecond

source, frames, out = sys.argv[1], int(sys.argv[2]), sys.argv[3]
pdb = PDBFile(source)
model = Modeller(pdb.topology, pdb.positions)
field = ForceField("amber14-all.xml", "amber14/tip3pfb.xml")
model.addSolvent(field, model="tip3p", boxSize=Vec3(2.25, 2.25, 2.25) * nanometer)
box = 22.5 * 1.08
x = np.array(model.positions.value_in_unit(angstrom))
for first, last in [(0, 22), *((o, o + 3) for o in range(22, len(x), 3))]:
    x[first:last] += 0.08 * x[first:last].mean(0)
model.topology.setPeriodicBoxVectors(np.eye(3) * box / 10 * nanometer)
system = field.createSystem(model.topology, constraints=HBonds, nonbondedMethod=PME, nonbondedCutoff=0.9 * nanometer)
pressure = MonteCarloBarostat(1 * bar, 300 * kelvin, 50)
pressure.setRandomNumberSeed(7)
system.addForce(pressure)
integrator = LangevinMiddleIntegrator(300 * kelvin, 1 / picosecond, 2 * femtoseconds)
integrator.setRandomNumberSeed(7)
sim = Simulation(model.topology, system, integrator, Platform.getPlatformByName("CPU"))
sim.context.setPositions(x * angstrom)
sim.minimizeEnergy(maxIterations=200)
sim.context.setVelocitiesToTemperature(300 * kelvin, 7)

atoms = [(a.element.symbol, a.name, a.residue.name) for a in model.topology.atoms()]
free = 3 * len(atoms) - system.getNumConstraints()
with open(out, "w") as f:
    for k in range(frames):
        sim.step(250)  # 0.5 ps
        s = sim.context.getState(getPositions=True, getEnergy=True)
        x, box = s.getPositions(asNumpy=True).value_in_unit(angstrom), s.getPeriodicBoxVectors()[0][0].value_in_unit(angstrom)
        x += box / 2 - x[:22].mean(0)  # keep the peptide in the middle, and water molecules whole
        for o in range(22, len(x), 3):
            x[o:o + 3] -= box * np.floor(x[o] / box)
        energy = s.getPotentialEnergy().value_in_unit(kilojoule_per_mole)
        temperature = 2 * s.getKineticEnergy().value_in_unit(kilojoule_per_mole) / (free * 0.00831446261815324)
        f.write(f'{len(x)}\nLattice="{box:.4f} 0 0 0 {box:.4f} 0 0 0 {box:.4f}" pbc="T T T" energy={energy:.2f} temperature={temperature:.2f} Properties=species:S:1:pos:R:3:name:S:1:resname:S:1\n')
        f.writelines(f"{s} {p[0]:.3f} {p[1]:.3f} {p[2]:.3f} {n} {r}\n" for (s, n, r), p in zip(atoms, x))
