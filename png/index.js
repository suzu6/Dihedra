import { fileURLToPath } from 'node:url'
export { Resvg } from '@resvg/resvg-js'
export const fonts = ['Regular', 'Bold', 'Italic'].map(f => fileURLToPath(new URL(`fonts/LiberationSans-${f}.ttf`, import.meta.url)))
