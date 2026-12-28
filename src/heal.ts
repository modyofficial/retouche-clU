// Healing brush: keeps the source texture, matches tone and light to the skin around the target.
export function healPatch(img: CanvasImageSource, sx: number, sy: number, tx: number, ty: number, r: number) {
  const size = Math.max(4, Math.ceil(r * 2)), mid = size / 2
  const read = (x: number, y: number) => {
    const c = document.createElement('canvas'); c.width = c.height = size
    const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(img, x, y, size, size, 0, 0, size, size)
    return { c, g, data: g.getImageData(0, 0, size, size) }
  }
  const src = read(sx, sy), dst = read(tx, ty), s = src.data.data, d = dst.data.data
  const edge = Array.from({ length: 32 }, (_, k) => {
    const x = Math.round(mid + Math.cos(k * Math.PI / 16) * (mid - 1.5)), y = Math.round(mid + Math.sin(k * Math.PI / 16) * (mid - 1.5))
    const i = (y * size + x) * 4
    return { x, y, diff: [d[i] - s[i], d[i + 1] - s[i + 1], d[i + 2] - s[i + 2]] }
  })
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4, dist = Math.hypot(x - mid, y - mid) / mid
    let a = 0, b = 0, c = 0, t = 0
    for (const p of edge) { const w = 1 / ((x - p.x) ** 2 + (y - p.y) ** 2 + 1); a += p.diff[0] * w; b += p.diff[1] * w; c += p.diff[2] * w; t += w }
    s[i] += a / t; s[i + 1] += b / t; s[i + 2] += c / t
    s[i + 3] = 255 * Math.max(0, Math.min(1, (1 - dist) / .3))
  }
  src.g.putImageData(src.data, 0, 0)
  return src.c
}
