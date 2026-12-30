/** The file has coordinates but does not say what the atoms are. */
export class NeedsTopology extends Error {
  constructor(name: string) {
    super(`${name} holds only coordinates. Open it together with a file that names the atoms: GRO, PDB, PSF, XYZ or a LAMMPS data file.`)
    this.name = 'NeedsTopology'
  }
}
