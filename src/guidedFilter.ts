// Guided filter: يلزق حواف الماسك على حواف الصورة الحقيقية (شعر، كتف، أصابع)
export function guidedFilter(guide: Float32Array, src: Float32Array, w: number, h: number, r: number, eps: number) {
  const sat = new Float64Array((w + 1) * (h + 1))
  const mean = (a: Float32Array) => {
    for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += a[y * w + x]; sat[(y + 1) * (w + 1) + x + 1] = sat[y * (w + 1) + x + 1] + row } }
    const out = new Float32Array(w * h)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1)
      out[y * w + x] = (sat[y1 * (w + 1) + x1] - sat[y0 * (w + 1) + x1] - sat[y1 * (w + 1) + x0] + sat[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0))
    }
    return out
  }
  const mI = mean(guide), mP = mean(src), II = mean(guide.map(v => v * v)), IP = mean(guide.map((v, i) => v * src[i]))
  const a = new Float32Array(w * h), b = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) { a[i] = (IP[i] - mI[i] * mP[i]) / (II[i] - mI[i] * mI[i] + eps); b[i] = mP[i] - a[i] * mI[i] }
  const mA = mean(a), mB = mean(b)
  return guide.map((v, i) => Math.max(0, Math.min(1, mA[i] * v + mB[i])))
}
