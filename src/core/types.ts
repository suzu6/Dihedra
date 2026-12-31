/** Row vectors a, b, c in Å: [ax, ay, az, bx, by, bz, cx, cy, cz]. */
export type Cell = { m: Float64Array; pbc: [boolean, boolean, boolean] }

export type Trajectory = {
  /** Number of atoms. Constant over the trajectory. */
  n: number
  symbols: string[]
  /** Atom names such as CA, when the file has them. */
  names?: string[]
  resnames?: string[]
  /** One xyzxyz… array per frame, in Å. */
  frames: Float32Array[]
  /** One entry per frame. null means the frame is not periodic. */
  cells: (Cell | null)[]
  /** Numbers that the file gives for each frame, by name, such as an energy. */
  values?: (Record<string, number> | undefined)[]
  warnings: string[]
}

/** 2 atoms: distance (Å). 3 atoms: angle (deg). 4 atoms: dihedral (deg). Atom indices are 0-based. */
export type Measurement = { label: string; atoms: number[] }
export type Kind = 'distance' | 'angle' | 'dihedral'
