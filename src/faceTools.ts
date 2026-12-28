// أدوات ملامح تلقائية مبنية على نقاط الوجه، من غير فرشة
type Pt = { x: number; y: number }
export type FaceValues = { eyeSize: number; slim: number; eyeLight: number; teeth: number; lips: number }

const EYES = [[33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7], [362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382]]
const MOUTH_IN = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95]
const MOUTH_OUT = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146]

// يعدّل بكسلات منطقة محددة بحواف ناعمة
function tint(ctx: CanvasRenderingContext2D, shapes: Pt[][], holes: Pt[][], feather: number, edit: (d: Uint8ClampedArray, i: number, m: number) => void) {
  const all = shapes.flat(), pad = Math.ceil(feather * 2)
  const x0 = Math.max(0, Math.floor(Math.min(...all.map(p => p.x)) - pad)), y0 = Math.max(0, Math.floor(Math.min(...all.map(p => p.y)) - pad))
  const w = Math.min(ctx.canvas.width, Math.ceil(Math.max(...all.map(p => p.x)) + pad)) - x0
  const h = Math.min(ctx.canvas.height, Math.ceil(Math.max(...all.map(p => p.y)) + pad)) - y0
  if (w < 2 || h < 2) return
  const mask = document.createElement('canvas'); mask.width = w; mask.height = h
  const g = mask.getContext('2d', { willReadFrequently: true })!
  g.filter = `blur(${feather}px)`
  const path = (s: Pt[]) => { s.forEach((p, i) => i ? g.lineTo(p.x - x0, p.y - y0) : g.moveTo(p.x - x0, p.y - y0)); g.closePath() }
  g.beginPath(); shapes.forEach(path); holes.forEach(path); g.fill('evenodd')
  const m = g.getImageData(0, 0, w, h).data, img = ctx.getImageData(x0, y0, w, h)
  for (let i = 0; i < img.data.length; i += 4) if (m[i + 3]) edit(img.data, i, m[i + 3] / 255)
  ctx.putImageData(img, x0, y0)
}

// تشويه موضعي: move بترجع إزاحة مكان أخذ البكسل
function warp(ctx: CanvasRenderingContext2D, c: Pt, R: number, move: (dx: number, dy: number, fall: number) => [number, number]) {
  const x0 = Math.max(0, Math.floor(c.x - R)), y0 = Math.max(0, Math.floor(c.y - R))
  const w = Math.min(ctx.canvas.width, Math.ceil(c.x + R)) - x0, h = Math.min(ctx.canvas.height, Math.ceil(c.y + R)) - y0
  if (w < 2 || h < 2) return
  const out = ctx.getImageData(x0, y0, w, h), src = new Uint8ClampedArray(out.data)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = x + x0 - c.x, dy = y + y0 - c.y, q = (dx * dx + dy * dy) / (R * R)
    if (q >= 1) continue
    const [ox, oy] = move(dx, dy, (1 - q) * (1 - q))
    const sx = Math.max(0, Math.min(w - 1.001, x + ox)), sy = Math.max(0, Math.min(h - 1.001, y + oy))
    const ix = sx | 0, iy = sy | 0, fx = sx - ix, fy = sy - iy, a = (iy * w + ix) * 4, b = a + w * 4, o = (y * w + x) * 4
    for (let n = 0; n < 3; n++) out.data[o + n] = (src[a + n] * (1 - fx) + src[a + 4 + n] * fx) * (1 - fy) + (src[b + n] * (1 - fx) + src[b + 4 + n] * fx) * fy
  }
  ctx.putImageData(out, x0, y0)
}

export function applyFaceTools(canvas: HTMLCanvasElement, points: Pt[] | null, v: FaceValues) {
  if (!points || !(v.eyeSize || v.slim || v.eyeLight || v.teeth || v.lips)) return
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const at = (i: number) => ({ x: points[i].x * canvas.width, y: points[i].y * canvas.height })
  const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y)
  const faceW = dist(at(234), at(454)), soft = Math.max(.6, faceW * .006)
  const eyes = EYES.map(e => e.map(at))

  if (v.eyeLight) tint(ctx, eyes, [], soft, (d, i, m) => {
    const k = m * v.eyeLight / 100
    for (let n = 0; n < 3; n++) d[i + n] += ((d[i + n] - 110) * .25 + 14) * k
  })
  if (v.teeth) tint(ctx, [MOUTH_IN.map(at)], [], soft, (d, i, m) => {
    const r = d[i], g = d[i + 1], b = d[i + 2]
    if (r + g + b < 240 || r - g > 55) return // الفم الغامق واللثة واللسان
    const k = m * v.teeth / 100, yellow = Math.max(0, (r + g) / 2 - b)
    d[i] = r + 10 * k; d[i + 1] = g + 12 * k; d[i + 2] = b + (yellow * .75 + 14) * k
  })
  if (v.lips) tint(ctx, [MOUTH_OUT.map(at)], [MOUTH_IN.map(at)], soft * 1.5, (d, i, m) => {
    const k = m * v.lips / 100, l = .3 * d[i] + .59 * d[i + 1] + .11 * d[i + 2]
    d[i] += ((d[i] - l) * .45 + 8) * k; d[i + 1] += ((d[i + 1] - l) * .45 - 6) * k; d[i + 2] += (d[i + 2] - l) * .45 * k
  })
  if (v.eyeSize) for (const eye of eyes) {
    const c = { x: (eye[0].x + eye[8].x) / 2, y: (eye[0].y + eye[8].y) / 2 }, s = v.eyeSize / 100 * .22
    warp(ctx, c, dist(eye[0], eye[8]) * 1.15, (dx, dy, f) => [-dx * s * f, -dy * s * f])
  }
  if (v.slim) for (const id of [132, 172, 361, 397]) {
    const p = at(id), nose = at(1), len = dist(p, nose) || 1, amt = faceW * .035 * v.slim / 100
    const ux = (nose.x - p.x) / len, uy = (nose.y - p.y) / len
    warp(ctx, p, faceW * .28, (_x, _y, f) => [-ux * amt * f, -uy * amt * f])
  }
}
