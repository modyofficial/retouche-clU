import { pipeline } from '@huggingface/transformers'
import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision'

export type Scene = { w: number; h: number; depth: Float32Array; person: Float32Array; subject: number }
const sized = (src: CanvasImageSource, w: number, h: number) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h
  const x = c.getContext('2d', { willReadFrequently: true })!; x.drawImage(src, 0, 0, w, h)
  return { c, x }
}
let depthModel: Promise<any> | null = null
let segmenter: Promise<ImageSegmenter> | null = null

// depth: downloaded once, then served from the browser cache. person: bundled MediaPipe model.
export async function analyzeScene(img: HTMLCanvasElement): Promise<Scene> {
  const s = Math.min(1, 900 / Math.max(img.width, img.height))
  const w = Math.max(1, Math.round(img.width * s)), h = Math.max(1, Math.round(img.height * s))
  const small = sized(img, w, h).c
  depthModel ??= (pipeline('depth-estimation', 'onnx-community/depth-anything-v2-small', { dtype: 'q8' }) as Promise<any>).catch(e => { depthModel = null; throw e })
  segmenter ??= FilesetResolver.forVisionTasks('/vision/wasm').then(v => ImageSegmenter.createFromOptions(v, { baseOptions: { modelAssetPath: '/vision/selfie_multiclass_256x256.tflite' }, runningMode: 'IMAGE', outputConfidenceMasks: true, outputCategoryMask: false })).catch(e => { segmenter = null; throw e })
  const out = await (await depthModel)(small.toDataURL('image/jpeg', .92))
  const d = out.depth, dc = document.createElement('canvas'); dc.width = d.width; dc.height = d.height
  const dx = dc.getContext('2d')!, di = dx.createImageData(d.width, d.height)
  for (let i = 0; i < d.width * d.height; i++) { di.data[i * 4] = d.data[i * d.channels]; di.data[i * 4 + 3] = 255 }
  dx.putImageData(di, 0, 0)
  const dd = sized(dc, w, h).x.getImageData(0, 0, w, h).data
  const depth = new Float32Array(w * h), person = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) depth[i] = dd[i * 4] / 255
  const res = (await segmenter).segment(small), m = res.confidenceMasks![0]
  const bg = m.getAsFloat32Array()
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) person[y * w + x] = 1 - bg[Math.floor(y * m.height / h) * m.width + Math.floor(x * m.width / w)]
  res.close()
  let sum = 0, n = 0
  for (let i = 0; i < w * h; i++) if (person[i] > .9) { sum += depth[i]; n++ }
  return { w, h, depth, person, subject: n > w * h * .02 ? sum / n : -1 }
}

// disc bokeh. Subject pixels are excluded from background samples, which prevents the halo.
export function applyLensBlur(dst: HTMLCanvasElement, sc: Scene, blur: number, aperture: number, focus: number, add: Uint8Array | null, erase: Uint8Array | null, fw: number, fh: number) {
  if (!blur) return
  const { w, h, depth, person } = sc
  const src = sized(dst, w, h).x.getImageData(0, 0, w, h).data
  const layer = document.createElement('canvas'); layer.width = w; layer.height = h
  const lx = layer.getContext('2d')!, li = lx.createImageData(w, h), o = li.data
  const f = focus / 100
  const keep = sc.subject < 0 ? 0 : Math.max(0, 1 - Math.abs(f - sc.subject) / .25)
  const maxR = Math.max(w, h) * .03 * (blur / 100) * (.3 + .7 * aperture / 100)
  const N = 48, ox = new Float32Array(N), oy = new Float32Array(N)
  for (let k = 0; k < N; k++) { const r = Math.sqrt((k + .5) / N), a = k * 2.39996; ox[k] = r * Math.cos(a); oy[k] = r * Math.sin(a) }
  for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
    const mp = Math.floor(y * fh / h) * fw + Math.floor(x * fw / w)
    const plus = add ? add[mp] / 255 : 0, minus = erase ? erase[mp] / 255 : 0
    const guard = person[p] * keep
    let amt = Math.min(1, Math.abs(depth[p] - f) * 2.2) * (1 - guard)
    amt = Math.max(amt, plus) * (1 - minus)
    const R = maxR * amt
    if (R < .6) continue
    let r = 0, g = 0, b = 0, t = 0
    for (let k = 0; k < N; k++) {
      const sx = Math.max(0, Math.min(w - 1, (x + ox[k] * R) | 0)), sy = Math.max(0, Math.min(h - 1, (y + oy[k] * R) | 0))
      const q = sy * w + sx, i = q * 4
      const l = (src[i] + src[i + 1] + src[i + 2]) / 765
      const wt = Math.max(.001, 1 - person[q] * keep) * (1 + 6 * l * l * l * l * l * l)
      r += src[i] * wt; g += src[i + 1] * wt; b += src[i + 2] * wt; t += wt
    }
    const i = p * 4
    o[i] = r / t; o[i + 1] = g / t; o[i + 2] = b / t
    o[i + 3] = 255 * Math.min(1, R / 1.5) * (1 - guard * (1 - plus))
  }
  lx.putImageData(li, 0, 0)
  const ctx = dst.getContext('2d')!
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(layer, 0, 0, dst.width, dst.height)
}
