import { fileURLToPath } from 'node:url'
import { withDpi } from '../src/figure/png.ts'
import type { Figure } from '../src/index.ts'

const FONTS = ['Regular', 'Bold', 'Italic'].map(f => fileURLToPath(new URL(`../fonts/LiberationSans-${f}.ttf`, import.meta.url)))
/** Latin, Greek, Cyrillic, and the punctuation the figure itself uses. The bundled font has all of these. */
const COVERED = /^[\u0020-\u007e\u00a0-\u036f\u0386-\u0513\u2013\u2014\u2018-\u201d\u2212\s]*$/
/** 200 million pixels is 800 MB in memory. */
const MAX_PIXELS = 2e8

/** Renders a figure without a browser. The fonts come with this package, so every computer draws the same picture. */
export async function toPng(fig: Figure, dpi: number): Promise<{ png: Uint8Array; width: number; height: number; notes: string[] }> {
  const px = (mm: number) => Math.round((mm / 25.4) * dpi)
  if (px(fig.widthMm) * px(fig.heightMm) > MAX_PIXELS) throw new Error(`${px(fig.widthMm)} × ${px(fig.heightMm)} pixels is too large. Lower --dpi or figure.width.`)
  const { Resvg } = await import('@resvg/resvg-js').catch(e => { throw new Error(`PNG needs the optional package @resvg/resvg-js, which could not be loaded here (${(e as Error).message.split('\n')[0]}). Run npm install, or write an .svg instead.`) })
  // resvg leaves out characters without a glyph, so other scripts need the fonts of this computer.
  const text = [...fig.svg.matchAll(/>([^<]+)</g)].map(m => m[1]).join('')
  const system = !COVERED.test(text)
  const img = new Resvg(fig.svg.replace('font-family="Arial, Helvetica, sans-serif"', 'font-family="Liberation Sans"'), {
    fitTo: { mode: 'width', value: px(fig.widthMm) }, background: '#ffffff',
    font: { fontFiles: FONTS, loadSystemFonts: system, defaultFontFamily: 'Liberation Sans' },
  }).render()
  return {
    png: withDpi(img.asPng(), dpi), width: img.width, height: img.height,
    notes: system ? ['Some characters are not in the bundled font. They use a font of this computer, or are missing if it has none. Look at the picture.'] : [],
  }
}
