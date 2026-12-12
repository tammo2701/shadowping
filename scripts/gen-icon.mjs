// Generiert rasterfähige App-Icons (PNG) aus dem icon.svg-Design.
// iOS ignoriert SVG als apple-touch-icon und braucht ein PNG.
// Ausführen: node scripts/gen-icon.mjs
import { deflateSync } from 'node:zlib'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public')

// ── PNG-Encoder (RGBA, Filter None, zlib) ──
let crcTable
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c
    }
  }
  let crc = -1
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff]
  return (crc ^ -1) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])))
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function encodePNG(size, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8  // Bit-Tiefe
  ihdr[9] = 6  // Farbtyp RGBA
  ihdr[10] = 0 // Kompression
  ihdr[11] = 0 // Filter
  ihdr[12] = 0 // Interlace
  const stride = size * 4
  const raw = Buffer.alloc((stride + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0 // Filter None pro Zeile
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const idat = deflateSync(raw, { level: 9 })
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))])
}

// ── icon.svg nachmalen (viewBox 512 → size) ──
function drawIcon(size) {
  const k = size / 512
  const cx = 256 * k, cy = 256 * k
  const ringR = 88 * k
  const half = 9 * k            // halbe Strichstärke (stroke-width 18/2)
  const dotR = 26 * k
  const corner = 110 * k        // Eckenradius des Hintergrunds

  const ticks = [
    [256, 96, 256, 168], [256, 344, 256, 416],
    [96, 256, 168, 256], [344, 256, 416, 256],
  ].map(([a, b, c, d]) => ({ x1: a * k, y1: b * k, x2: c * k, y2: d * k }))

  const roundedHit = (x, y) => {
    const minX = corner, maxX = size - corner
    if (x >= minX && x <= maxX && y >= minX && y <= maxX) return true
    const cxr = Math.min(Math.max(x, minX), maxX)
    const cyr = Math.min(Math.max(y, minX), maxX)
    return Math.hypot(x - cxr, y - cyr) <= corner
  }
  const segDist = (x, y, s) => {
    const dx = s.x2 - s.x1, dy = s.y2 - s.y1
    const l2 = dx * dx + dy * dy
    let t = 0
    if (l2 > 0) t = Math.max(0, Math.min(1, ((x - s.x1) * dx + (y - s.y1) * dy) / l2))
    return Math.hypot(x - (s.x1 + t * dx), y - (s.y1 + t * dy))
  }

  const rgba = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      let r = 0, g = 0, b = 0, a = 0
      if (roundedHit(x, y)) {
        r = 15; g = 23; b = 42; a = 255   // #0f172a
        const d = Math.hypot(x - cx, y - cy)
        if (Math.abs(d - ringR) <= half || d <= dotR) { r = 255; g = 255; b = 255 }
        else if (ticks.some(t => segDist(x, y, t) <= half)) { r = 255; g = 255; b = 255 }
      }
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a
    }
  }
  return rgba
}

mkdirSync(outDir, { recursive: true })
for (const size of [180, 512]) {
  const file = join(outDir, `icon-${size}.png`)
  writeFileSync(file, encodePNG(size, drawIcon(size)))
  console.log(`✓ ${file} (${size}x${size})`)
}
