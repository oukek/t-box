import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../api/package.json', import.meta.url))
const sharp = require('sharp')

const root = new URL('../docs/app-store/1.0.0/promo/', import.meta.url)
const report = []
for (const [device, width, height] of [['iphone', 1320, 2868], ['ipad', 2064, 2752]]) {
  const output = new URL(`upload/${device}/`, root)
  await mkdir(output, { recursive: true })
  for (const file of (await readdir(new URL(device + '/', root))).filter((name) => name.endsWith('.png')).sort()) {
    // Preserve the generated originals; normalize only pixel dimensions and RGB encoding for upload.
    const source = new URL(`${device}/${file}`, root)
    await sharp(source.pathname).resize(width, height, { fit: 'contain', background: '#faf6ee' }).flatten({ background: '#faf6ee' }).removeAlpha().toColourspace('srgb').png().toFile(new URL(file, output).pathname)
    const metadata = await sharp(new URL(file, output).pathname).metadata()
    if (metadata.width !== width || metadata.height !== height || metadata.hasAlpha) {
      throw new Error(`Invalid upload image: ${device}/${file}`)
    }
    report.push({ device, file, width, height })
  }
}
await writeFile(new URL('upload/manifest.json', root), JSON.stringify(report, null, 2) + '\n')
console.info(`Exported ${report.length} RGB PNGs with App Store dimensions`)
