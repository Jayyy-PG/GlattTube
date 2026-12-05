// Renders resources/icon.svg to a multi-size logo.ico.
// Run: node scripts/make-icon.mjs
import { readFileSync, writeFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { Resvg } from '@resvg/resvg-js'
import pngToIco from 'png-to-ico'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const svg = readFileSync(join(root, 'resources', 'icon.svg'))

const sizes = [256, 128, 64, 48, 32, 16]
const pngs = sizes.map((size) => {
  const r = new Resvg(svg, { fitTo: { mode: 'width', value: size } })
  return Buffer.from(r.render().asPng())
})

const ico = await pngToIco(pngs)
writeFileSync(join(root, 'logo.ico'), ico)
console.log('logo.ico written (' + sizes.join(', ') + ')')
