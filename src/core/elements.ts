export const SYMBOLS = ('X H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr ' +
  'Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn ' +
  'Fr Ra Ac Th Pa U Np Pu Am Cm').split(' ')

/** Covalent radii in Å for Z = 0…96, from Cordero et al., Dalton Trans. 2008, 2832. */
const COVALENT = [0.7, 0.31, 0.28, 1.28, 0.96, 0.84, 0.76, 0.71, 0.66, 0.57, 0.58, 1.66, 1.41, 1.21, 1.11, 1.07, 1.05, 1.02, 1.06,
  2.03, 1.76, 1.7, 1.6, 1.53, 1.39, 1.39, 1.32, 1.26, 1.24, 1.32, 1.22, 1.22, 1.2, 1.19, 1.2, 1.2, 1.16, 2.2, 1.95, 1.9, 1.75, 1.64, 1.54,
  1.47, 1.46, 1.42, 1.39, 1.45, 1.44, 1.42, 1.39, 1.39, 1.38, 1.39, 1.4, 2.44, 2.15, 2.07, 2.04, 2.03, 2.01, 1.99, 1.98, 1.98, 1.96, 1.94,
  1.92, 1.92, 1.89, 1.9, 1.87, 1.87, 1.75, 1.7, 1.62, 1.51, 1.44, 1.41, 1.36, 1.36, 1.32, 1.45, 1.46, 1.48, 1.4, 1.5, 1.5, 2.6, 2.21, 2.15,
  2.06, 2, 1.96, 1.9, 1.87, 1.8, 1.69]

/** Van der Waals radii in Å from Bondi, J. Phys. Chem. 1964, 68, 441, and for the main group Mantina et al., J. Phys. Chem. A 2009, 113, 5806. */
const VDW: Record<string, number> = {
  H: 1.2, He: 1.4, Li: 1.82, Be: 1.53, B: 1.92, C: 1.7, N: 1.55, O: 1.52, F: 1.47, Ne: 1.54, Na: 2.27, Mg: 1.73, Al: 1.84, Si: 2.1,
  P: 1.8, S: 1.8, Cl: 1.75, Ar: 1.88, K: 2.75, Ca: 2.31, Ni: 1.63, Cu: 1.4, Zn: 1.39, Ga: 1.87, Ge: 2.11, As: 1.85, Se: 1.9, Br: 1.85,
  Kr: 2.02, Rb: 3.03, Sr: 2.49, Pd: 1.63, Ag: 1.72, Cd: 1.58, In: 1.93, Sn: 2.17, Sb: 2.06, Te: 2.06, I: 1.98, Xe: 2.16, Cs: 3.43,
  Ba: 2.68, Pt: 1.75, Au: 1.66, Hg: 1.55, Tl: 1.96, Pb: 2.02, Bi: 2.07, Po: 1.97, At: 2.02, Rn: 2.2, Fr: 3.48, Ra: 2.83, U: 1.86,
}

/** Standard atomic weights for Z = 0…96. Unknown elements count as carbon. */
const MASS = [12.011, 1.008, 4.003, 6.94, 9.012, 10.81, 12.011, 14.007, 15.999, 18.998, 20.18, 22.99, 24.305, 26.982, 28.085, 30.974, 32.06, 35.45, 39.948, 39.098, 40.078,
  44.956, 47.867, 50.941, 51.996, 54.938, 55.845, 58.933, 58.693, 63.546, 65.38, 69.723, 72.63, 74.922, 78.971, 79.904, 83.798, 85.468, 87.62,
  88.906, 91.224, 92.906, 95.95, 97.907, 101.07, 102.906, 106.42, 107.868, 112.414, 114.818, 118.71, 121.76, 127.6, 126.904, 131.293, 132.905,
  137.327, 138.905, 140.116, 140.908, 144.242, 144.913, 150.36, 151.964, 157.25, 158.925, 162.5, 164.93, 167.259, 168.934, 173.054, 174.967, 178.49,
  180.948, 183.84, 186.207, 190.23, 192.217, 195.084, 196.967, 200.592, 204.38, 207.2, 208.98, 208.982, 209.987, 222.018, 223.02, 226.025, 227.028,
  232.038, 231.036, 238.029, 237.048, 244.064, 243.061, 247.07]

const COLORS: Record<string, string> = {
  H: '#f2f2f2', C: '#6b7078', N: '#3f6fd8', O: '#e0453a', F: '#7ccf5a', Na: '#9a62d8', Mg: '#6fbf3a', Al: '#b5a5a8', Si: '#d9b98c', P: '#f08a24',
  S: '#e8c832', Cl: '#3fbf4a', K: '#8748c4', Ca: '#5fb53c', Ti: '#a9adb3', Fe: '#d2662f', Co: '#e07f94', Ni: '#58b860', Cu: '#c67f3b', Zn: '#7d80b0',
  Li: '#b77be0', B: '#f0a8a0', Br: '#a53a2c', I: '#8a2f96', Zr: '#8fc7c9', Ag: '#b9bec6', Au: '#e6bd2f', Pt: '#c3c5d2', La: '#74c6e8', Pb: '#5b5f68',
}

const Z = new Map(SYMBOLS.map((s, i) => [s, i]))

/** Reads "C", "ca", "C1" or an atomic number as an element symbol. Unknown input becomes "X". */
export function toSymbol(raw: string): string {
  if (/^\d+$/.test(raw)) return SYMBOLS[+raw] ?? 'X'
  const s = raw.replace(/[^A-Za-z].*$/, '')
  const two = s.charAt(0).toUpperCase() + s.charAt(1).toLowerCase()
  if (Z.has(two)) return two
  return Z.has(two[0]) ? two[0] : 'X'
}
export const covalentRadius = (s: string): number => COVALENT[Z.get(s) ?? 0] ?? 1.5
/** 2 Å where neither source has a value, as for most transition metals. */
export const vdwRadius = (s: string): number => VDW[s] ?? 2
export const atomicMass = (s: string): number => MASS[Z.get(s) ?? 0] ?? 12.011
export const elementColor = (s: string): string => COLORS[s] ?? '#c06fb0'
const NOT_METAL = new Set('X H He B C N O F Ne Si P S Cl Ar Ge As Se Br Kr Sb Te I Xe At Rn'.split(' '))
export const isMetal = (s: string): boolean => !NOT_METAL.has(s)
