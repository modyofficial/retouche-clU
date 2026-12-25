import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Aperture, ArrowDownToLine, Brush, Check, ChevronDown, Eye, Film, Focus, ImagePlus, Layers2, Maximize, Menu, Minus, Moon, Palette, Plus, Redo2, RotateCcw, Sparkles, Sun, Undo2, WandSparkles } from 'lucide-react'
import { FaceLandmarker, FilesetResolver, type NormalizedLandmark } from '@mediapipe/tasks-vision'
import { Capacitor } from '@capacitor/core'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import { Media } from '@capacitor-community/media'
import { analyzeScene, applyLensBlur, type Scene } from './lensBlur'

type Tab = 'portrait' | 'light' | 'color' | 'detail' | 'effects' | 'lens'
type Values = {
  smooth: number
  brightness: number
  contrast: number
  highlights: number
  shadows: number
  warmth: number
  tint: number
  vibrance: number
  saturation: number
  sharpness: number
  clarity: number
  vignette: number
  grain: number
  blur: number
  aperture: number
  focus: number
}
type Control = { key: keyof Values; label: string; hint: string; min: number; max: number }
type Brushes = 'heal' | 'dodge' | 'burn' | 'smooth' | 'erase' | 'blurAdd' | 'blurErase'
const MAPS = ['dodge', 'burn', 'smooth', 'blurAdd', 'blurErase'] as const
type Maps = Record<(typeof MAPS)[number], Uint8Array>
const makeMaps = (n: number) => Object.fromEntries(MAPS.map(k => [k, new Uint8Array(n)])) as Maps
// shared by live painting and undo/redo replay
const stampMaps = (maps: Maps, layer: HTMLCanvasElement, d: BrushDab) => {
  const W = layer.width, H = layer.height, soft = d.soft ?? 1
  const targets = d.tool === 'erase' ? MAPS.map(k => maps[k]) : [maps[d.tool as keyof Maps]]
  for (let y = Math.max(0, Math.floor(d.y - d.radius)); y <= Math.min(H - 1, Math.ceil(d.y + d.radius)); y++) for (let x = Math.max(0, Math.floor(d.x - d.radius)); x <= Math.min(W - 1, Math.ceil(d.x + d.radius)); x++) {
    const dist = Math.hypot(x - d.x, y - d.y) / d.radius
    if (dist >= 1) continue
    const amt = d.strength * Math.min(1, (1 - dist) / Math.max(.02, soft)), i = y * W + x
    for (const m of targets) m[i] = d.tool === 'erase' ? m[i] * (1 - amt) : m[i] + (255 - m[i]) * amt
  }
  if (d.tool === 'erase') { const c = layer.getContext('2d')!; c.save(); c.globalCompositeOperation = 'destination-out'; c.beginPath(); c.arc(d.x, d.y, d.radius, 0, Math.PI * 2); c.fill(); c.restore() }
}
type BrushDab = { tool: Brushes; soft?: number; x: number; y: number; radius: number; sourceX: number; sourceY: number; strength: number }
type EditSnapshot = { values: Values; dabs: BrushDab[] }
type PresetDef = { id: string; label: string; values: Partial<Values> }
type SourceImage = HTMLImageElement | HTMLCanvasElement
// big phone shots (48MP+) are downscaled to a safe working size so they never crash the editor
const MAX_WORK_EDGE = 4096
const MAX_INPUT_BYTES = 80 * 1024 * 1024
type RenderState = {
  compCanvas: HTMLCanvasElement | null
  compData: ImageData | null
  compDirty: boolean
  lastClone: boolean
  softCanvas: HTMLCanvasElement | null
  softKey: string
  softData: Uint8ClampedArray | null
  halfCanvas: HTMLCanvasElement | null
  fullCanvas: HTMLCanvasElement | null
  clarityKey: string
  clarityData: Uint8ClampedArray | null
  outData: ImageData | null
}
const createRenderState = (): RenderState => ({ compCanvas: null, compData: null, compDirty: true, lastClone: true, softCanvas: null, softKey: '', softData: null, halfCanvas: null, fullCanvas: null, clarityKey: '', clarityData: null, outData: null })
const PREVIEW_EDGE = 1440

const initial: Values = { smooth: 0, brightness: 0, contrast: 0, highlights: 0, shadows: 0, warmth: 0, tint: 0, vibrance: 0, saturation: 0, sharpness: 0, clarity: 0, vignette: 0, grain: 0, blur: 0, aperture: 70, focus: 100 }

const sections: Record<Tab, { title: string; blurb: string; controls: Control[] }> = {
  portrait: { title: 'رتوش البورتريه', blurb: 'حلّل الوجه لتنعيم البشرة بقناع دقيق', controls: [{ key: 'smooth', label: 'تنعيم البشرة', hint: 'تنعيم لطيف مع الحفاظ على التفاصيل', min: 0, max: 100 }] },
  light: { title: 'الإضاءة', blurb: 'تحكم دقيق بنتيجة طبيعية', controls: [{ key: 'brightness', label: 'التعريض', hint: 'توازن سطوع الصورة', min: -100, max: 100 }, { key: 'contrast', label: 'التباين', hint: 'عمق وتفاصيل الإضاءة', min: -100, max: 100 }, { key: 'highlights', label: 'الإضاءات', hint: 'استعادة تفاصيل المناطق المضيئة', min: -100, max: 100 }, { key: 'shadows', label: 'الظلال', hint: 'فتح أو تعميق المناطق الغامقة', min: -100, max: 100 }] },
  color: { title: 'الألوان', blurb: 'تحكم دقيق بنتيجة طبيعية', controls: [{ key: 'warmth', label: 'حرارة اللون', hint: 'من بارد إلى دافئ', min: -100, max: 100 }, { key: 'tint', label: 'صبغة اللون', hint: 'توازن الأخضر والماجنتا', min: -100, max: 100 }, { key: 'vibrance', label: 'الحيوية', hint: 'تشبع ذكي يحمي درجات البشرة', min: -100, max: 100 }, { key: 'saturation', label: 'التشبع', hint: 'قوة الألوان العامة', min: -100, max: 100 }] },
  detail: { title: 'التفاصيل', blurb: 'تحكم دقيق بنتيجة طبيعية', controls: [{ key: 'sharpness', label: 'حدة التفاصيل', hint: 'إبراز التفاصيل الدقيقة', min: 0, max: 100 }, { key: 'clarity', label: 'الوضوح المحلي', hint: 'تباين موضعي يبرز الملامح', min: -100, max: 100 }] },
  lens: { title: 'بلور العدسة', blurb: 'أول مرة محتاجة نت لتحميل موديل العمق', controls: [{ key: 'blur', label: 'قوة البلور', hint: 'خلفية ناعمة مع بوكيه', min: 0, max: 100 }, { key: 'aperture', label: 'فتحة العدسة', hint: 'أوسع = بلور أكتر', min: 0, max: 100 }, { key: 'focus', label: 'الفوكس', hint: 'من البعيد (0) للقريب (100)', min: 0, max: 100 }] },
  effects: { title: 'التأثيرات', blurb: 'لمسة سينمائية احترافية', controls: [{ key: 'vignette', label: 'تظليل الأطراف', hint: 'فينييت يركّز العين على الوجه', min: 0, max: 100 }, { key: 'grain', label: 'حبيبات الفيلم', hint: 'ملمس فيلمي ناعم للصورة', min: 0, max: 100 }] },
}

const PRESETS: PresetDef[] = [
  { id: 'original', label: 'أصلي', values: {} },
  { id: 'soft', label: 'بورتريه ناعم', values: { brightness: 3, contrast: 6, highlights: -8, shadows: 10, warmth: 6, vibrance: 8, sharpness: 12, clarity: 4 } },
  { id: 'studio', label: 'استوديو', values: { brightness: 7, contrast: 10, highlights: -6, shadows: 8, warmth: 4, vibrance: 10, sharpness: 14, clarity: 8, vignette: 12 } },
  { id: 'cinema', label: 'سينمائي دافئ', values: { brightness: -2, contrast: 18, highlights: -18, shadows: 12, warmth: 22, tint: 3, vibrance: 10, saturation: -6, sharpness: 10, clarity: 8, vignette: 24, grain: 12 } },
  { id: 'cool', label: 'بارد', values: { contrast: 12, highlights: -8, shadows: 10, warmth: -18, tint: -4, vibrance: 8, saturation: -6, sharpness: 10, clarity: 6, vignette: 16 } },
  { id: 'film', label: 'فيلم', values: { contrast: 12, highlights: -12, shadows: 16, warmth: 10, vibrance: 6, saturation: -10, sharpness: 8, clarity: 4, vignette: 28, grain: 22 } },
  { id: 'bw', label: 'أبيض وأسود', values: { contrast: 20, highlights: -10, shadows: 8, saturation: -100, sharpness: 12, clarity: 12, vignette: 18, grain: 8 } },
  { id: 'dramatic', label: 'درامي', values: { contrast: 26, highlights: -22, shadows: -10, warmth: 4, vibrance: 6, saturation: -6, sharpness: 14, clarity: 18, vignette: 30 } },
]

const NOISE = (() => {
  const arr = new Int8Array(4096)
  let seed = 0x9e3779b9
  for (let i = 0; i < arr.length; i++) { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; arr[i] = (seed & 255) - 128 }
  return arr
})()

// ---------- face analysis helpers ----------
const srcW = (img: SourceImage) => img instanceof HTMLCanvasElement ? img.width : img.naturalWidth
const srcH = (img: SourceImage) => img instanceof HTMLCanvasElement ? img.height : img.naturalHeight
// robust detection: direct -> contrast-boosted -> rotated 90/180/270 (handles sideways phone shots & low light)
const findFacePoints = (lm: FaceLandmarker, img: SourceImage): NormalizedLandmark[] | null => {
  const w = srcW(img), h = srcH(img)
  const direct = lm.detect(img).faceLandmarks[0]
  if (direct) return direct
  const scale = Math.min(1, 1024 / Math.max(w, h))
  const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale))
  const passes: { rot: number; boost: boolean }[] = [{ rot: 0, boost: true }, { rot: 90, boost: false }, { rot: 270, boost: false }, { rot: 180, boost: false }, { rot: 90, boost: true }, { rot: 270, boost: true }]
  for (const pass of passes) {
    const rotated = pass.rot === 90 || pass.rot === 270
    const c = document.createElement('canvas'); c.width = rotated ? ch : cw; c.height = rotated ? cw : ch
    const ctx = c.getContext('2d', { willReadFrequently: true })!
    ctx.save(); ctx.translate(c.width / 2, c.height / 2); ctx.rotate(pass.rot * Math.PI / 180); ctx.translate(-cw / 2, -ch / 2)
    if (pass.boost) ctx.filter = 'contrast(1.28) brightness(1.12) saturate(1.15)'
    ctx.drawImage(img, 0, 0, cw, ch)
    ctx.restore()
    let pts: NormalizedLandmark[] | undefined
    try { pts = lm.detect(c).faceLandmarks[0] } catch { pts = undefined }
    if (!pts) continue
    if (pass.rot === 0) return pts
    if (pass.rot === 90) return pts.map(p => ({ x: p.y, y: 1 - p.x, z: p.z, visibility: p.visibility }))
    if (pass.rot === 180) return pts.map(p => ({ x: 1 - p.x, y: 1 - p.y, z: p.z, visibility: p.visibility }))
    return pts.map(p => ({ x: 1 - p.y, y: p.x, z: p.z, visibility: p.visibility }))
  }
  return null
}

// skin mask built from landmarks: full oval + outward margin so the whole face (jaw, cheeks, forehead) is covered,
// eyes / brows / lips / nostrils carved out sharp, then feathered relative to face size
const buildFaceMask = (points: NormalizedLandmark[], w: number, h: number): Uint8Array => {
  const maskCanvas = document.createElement('canvas'); maskCanvas.width = w; maskCanvas.height = h
  const mctx = maskCanvas.getContext('2d', { willReadFrequently: true })!
  const at = (i: number) => { const p = points[i]; return { x: p.x * w, y: p.y * h } }
  const cheekA = at(234), cheekB = at(454)
  const faceW = Math.max(20, Math.hypot(cheekB.x - cheekA.x, cheekB.y - cheekA.y))
  const tracePath = (ctx: CanvasRenderingContext2D, idx: number[], path: NormalizedLandmark[] = points) => {
    ctx.beginPath(); idx.forEach((index, position) => { const p = path[index]; if (!p) return; const x = p.x * w, y = p.y * h; if (position === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y) }); ctx.closePath()
  }
  const ovalIdx = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]
  // white: whole face oval, grown outward by ~4% of face width on every side
  tracePath(mctx, ovalIdx); mctx.fillStyle = '#fff'; mctx.fill()
  mctx.lineJoin = 'round'; mctx.lineCap = 'round'; mctx.strokeStyle = '#fff'; mctx.lineWidth = Math.max(2, faceW * 0.08); mctx.stroke()
  // black: features that must stay sharp
  const carve = (idx: number[], grow: number) => { tracePath(mctx, idx); mctx.fillStyle = '#000'; mctx.fill(); if (grow > 0) { mctx.strokeStyle = '#000'; mctx.lineWidth = grow; mctx.stroke() } }
  carve([33, 160, 158, 133, 153, 144], faceW * 0.014)   // left eye
  carve([362, 385, 387, 263, 373, 380], faceW * 0.014)  // right eye
  carve([61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185], faceW * 0.012) // lips
  carve([70, 63, 105, 66, 107, 55, 65, 52, 53, 46], faceW * 0.03)   // left eyebrow
  carve([300, 293, 334, 296, 336, 285, 295, 282, 283, 276], faceW * 0.03) // right eyebrow
  carve([98, 97, 2, 326, 327, 294], faceW * 0.008)      // nostrils
  // feather relative to the face size so small selfies and big portraits both get a soft edge
  const feather = document.createElement('canvas'); feather.width = w; feather.height = h
  const fctx = feather.getContext('2d', { willReadFrequently: true })!
  const featherPx = Math.max(2, Math.min(48, Math.round(faceW * 0.03)))
  fctx.filter = `blur(${featherPx}px)`; fctx.drawImage(maskCanvas, 0, 0); fctx.filter = 'none'
  const pixels = fctx.getImageData(0, 0, w, h).data, alpha = new Uint8Array(w * h)
  for (let i = 0; i < alpha.length; i++) alpha[i] = pixels[i * 4]
  return alpha
}

// fallback "smart retouch" mask when no face is found: soft skin-tone detection within a centre-weighted ellipse
const buildSmartMask = (img: SourceImage): Uint8Array => {
  const w = srcW(img), h = srcH(img)
  const sc = Math.min(1, 300 / Math.max(w, h))
  const sw = Math.max(8, Math.round(w * sc)), sh = Math.max(8, Math.round(h * sc))
  const small = document.createElement('canvas'); small.width = sw; small.height = sh
  const sctx = small.getContext('2d', { willReadFrequently: true })!
  sctx.drawImage(img, 0, 0, sw, sh)
  const sd = sctx.getImageData(0, 0, sw, sh).data
  const mc = document.createElement('canvas'); mc.width = sw; mc.height = sh
  const mctx = mc.getContext('2d', { willReadFrequently: true })!
  const md = mctx.createImageData(sw, sh)
  let skinCount = 0
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const i = (y * sw + x) * 4, r = sd[i], g = sd[i + 1], b = sd[i + 2]
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b
    const ycc = cb > 72 && cb < 132 && cr > 132 && cr < 178
    const rgb = r > 60 && g > 28 && b > 15 && r > b && r - g > 8 && Math.max(r, g, b) - Math.min(r, g, b) > 10
    const dx = (x / sw - 0.5) * 2, dy = (y / sh - 0.47) * 2
    const center = Math.max(0, 1 - (dx * dx * 0.72 + dy * dy * 0.5))
    const skin = ycc && rgb ? 1 : 0
    if (skin && center > 0.05) skinCount++
    md.data[i] = 255; md.data[i + 1] = 255; md.data[i + 2] = 255
    md.data[i + 3] = Math.round(255 * skin * Math.min(1, center * 2.4))
  }
  mctx.putImageData(md, 0, 0)
  if (skinCount / (sw * sh) < 0.01) {
    // no skin tones at all (B&W or stylised shot): soft centre ellipse
    const grd = mctx.createRadialGradient(sw / 2, sh * 0.47, 0, sw / 2, sh * 0.47, Math.min(sw, sh) * 0.45)
    grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.62, 'rgba(255,255,255,.85)'); grd.addColorStop(1, 'rgba(255,255,255,0)')
    mctx.fillStyle = grd; mctx.fillRect(0, 0, sw, sh)
  }
  const full = document.createElement('canvas'); full.width = w; full.height = h
  const fctx = full.getContext('2d', { willReadFrequently: true })!
  fctx.imageSmoothingEnabled = true
  fctx.filter = `blur(${Math.max(2, Math.round(sw * 0.03))}px)`
  fctx.drawImage(mc, 0, 0, sw, sh, 0, 0, w, h)
  fctx.filter = 'none'
  const px = fctx.getImageData(0, 0, w, h).data, alpha = new Uint8Array(w * h)
  for (let i = 0; i < alpha.length; i++) alpha[i] = px[i * 4]
  return alpha
}

export default function App() {
  const canvas = useRef<HTMLCanvasElement>(null), input = useRef<HTMLInputElement>(null), imageRef = useRef<SourceImage | null>(null)
  const loadSeq = useRef(0), analyzing = useRef(false), analyzeRef = useRef<() => void>(() => {})
  const retouchLayer = useRef<HTMLCanvasElement | null>(null), maps = useRef<Maps | null>(null), scene = useRef<Scene | null>(null), sceneBusy = useRef(false), faceMask = useRef<Uint8Array | null>(null), landmarker = useRef<FaceLandmarker | null>(null), dabs = useRef<BrushDab[]>([]), activeDabs = useRef<BrushDab[]>([]), history = useRef<EditSnapshot[]>([{ values: initial, dabs: [] }]), historyIndex = useRef(0)
  // ---- fast render pipeline refs (reused buffers, composite + blur caches) ----
  const previewState = useRef<RenderState>(createRenderState())
  const rafRef = useRef(0), histRef = useRef<HTMLCanvasElement>(null), histBins = useRef(new Uint32Array(64))
  const [fileName, setFileName] = useState(''), [values, setValues] = useState(initial), [tab, setTab] = useState<Tab>('portrait'), [before, setBefore] = useState(false), [tool, setTool] = useState<'adjust' | Brushes>('adjust'), [brushSize, setBrushSize] = useState(22), [brushStrength, setBrushStrength] = useState(25), [format, setFormat] = useState<'jpeg' | 'png'>('jpeg'), [busy, setBusy] = useState(false), [analysis, setAnalysis] = useState<'idle' | 'loading' | 'ready' | 'smart' | 'none' | 'error'>('idle'), [historyVersion, setHistoryVersion] = useState(0), [layerPanelOpen, setLayerPanelOpen] = useState(false), [layerEnabled, setLayerEnabled] = useState({ adjustments: true, clone: true, dodge: true, burn: true }), [toast, setToast] = useState(''), [menuOpen, setMenuOpen] = useState(false), [preset, setPreset] = useState('original'), [imgDims, setImgDims] = useState<{ w: number; h: number } | null>(null)
  const [thumb, setThumb] = useState('')
  const [softness, setSoftness] = useState(80), [sceneVersion, setSceneVersion] = useState(0)
  const layerEnabledRef = useRef(layerEnabled)
  layerEnabledRef.current = layerEnabled
  const toastTimer = useRef(0)
  const notify = (message: string) => { setToast(message); window.clearTimeout(toastTimer.current); toastTimer.current = window.setTimeout(() => setToast(''), 2600) }
  const stageRef = useRef<HTMLDivElement>(null), wrapRef = useRef<HTMLDivElement>(null), clusterRef = useRef<HTMLDivElement>(null), zoomLabel = useRef<HTMLSpanElement>(null), brushCursorRef = useRef<HTMLDivElement>(null)
  const view = useRef({ k: 1, tx: 0, ty: 0 }), fitRef = useRef({ w: 0, h: 0 }), toolRef = useRef(tool)
  toolRef.current = tool
  // k = 1 (100%) always means "fit": the image is contained & centred inside .image-wrap.
  // The wrap is now the full visible stage area (absolute inset), the canvas is absolutely centred inside it
  // and its CSS width/height are set explicitly in px from JS — never from intrinsic pixels or vw/dvh guesses.
  const applyView = () => {
    const c = canvas.current; if (!c) return
    const { k, tx, ty } = view.current
    c.style.transform = `translate(-50%, -50%) translate(${tx}px, ${ty}px) scale(${k})`
    if (zoomLabel.current) zoomLabel.current.textContent = `${Math.round(k * 100)}%`
    const cl = clusterRef.current
    if (cl) { cl.classList.toggle('at-min', k <= 1.001); cl.classList.toggle('at-max', k >= 7.999) }
    c.style.cursor = toolRef.current === 'adjust' && k > 1 ? 'grab' : 'crosshair'
  }
  const clampView = (v: { k: number; tx: number; ty: number }) => {
    const wrap = wrapRef.current; if (!wrap) return
    const { w: fw, h: fh } = fitRef.current, wr = wrap.getBoundingClientRect()
    const mx = Math.max(0, (fw * v.k - wr.width) / 2)
    const my = Math.max(0, (fh * v.k - wr.height) / 2)
    v.tx = Math.max(-mx, Math.min(mx, v.tx)); v.ty = Math.max(-my, Math.min(my, v.ty))
  }
  // contain: scale the image so the whole frame fits inside the wrap (upscales small images too, never stretches)
  const layoutImage = () => {
    const wrap = wrapRef.current, img = imageRef.current, c = canvas.current
    if (!wrap || !img || !c) return
    // fractional box (clientWidth/Height round to integers and can overshoot the real box by a subpixel)
    const wr = wrap.getBoundingClientRect(), bw = wr.width, bh = wr.height
    if (bw < 2 || bh < 2) return
    const iw = srcW(img), ih = srcH(img)
    const s = Math.min(bw / iw, bh / ih)
    const fw = Math.max(1, Math.floor(iw * s * 100) / 100), fh = Math.max(1, Math.floor(ih * s * 100) / 100)
    fitRef.current = { w: fw, h: fh }
    c.style.width = `${fw}px`; c.style.height = `${fh}px`
    const v = view.current
    if (v.k <= 1.001) view.current = { k: 1, tx: 0, ty: 0 }
    else clampView(v)
    applyView()
  }
  const zoomAt = (factor: number, clientX: number, clientY: number) => {
    const c = canvas.current, wrap = wrapRef.current
    if (!c || !wrap || !imageRef.current) return
    const v = view.current
    const nk = Math.max(1, Math.min(8, v.k * factor))
    if (Math.abs(nk - v.k) < 0.0005) return
    const r = wrap.getBoundingClientRect()
    const ax = clientX - r.left, ay = clientY - r.top, cx = r.width / 2, cy = r.height / 2
    // keep the image pixel under the pointer anchored while scaling
    const ux = (ax - cx - v.tx) / v.k, uy = (ay - cy - v.ty) / v.k
    v.k = nk
    v.tx = ax - cx - ux * nk; v.ty = ay - cy - uy * nk
    if (nk <= 1.0005) { v.k = 1; v.tx = 0; v.ty = 0 }
    clampView(v); applyView()
  }
  const zoomFromButton = (factor: number) => { const w = wrapRef.current; if (!w) return; const r = w.getBoundingClientRect(); zoomAt(factor, r.left + r.width / 2, r.top + r.height / 2) }
  const fitView = () => { view.current = { k: 1, tx: 0, ty: 0 }; layoutImage(); applyView() }

  // ---- luminance histogram (drawn after every render) ----
  const drawHistogram = useCallback((data: Uint8ClampedArray, pixels: number) => {
    const hc = histRef.current; if (!hc) return
    const hctx = hc.getContext('2d'); if (!hctx) return
    const bins = histBins.current; bins.fill(0)
    const step = Math.max(1, Math.floor(pixels / 30000))
    for (let p = 0; p < pixels; p += step) {
      const i = p * 4
      const bin = ((0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) * 0.2470588) | 0
      bins[bin < 0 ? 0 : bin > 63 ? 63 : bin]++
    }
    let max = 1
    for (let i = 0; i < 64; i++) if (bins[i] > max) max = bins[i]
    const W = hc.width, H = hc.height
    hctx.clearRect(0, 0, W, H)
    hctx.beginPath(); hctx.moveTo(0, H)
    for (let i = 0; i < 64; i++) {
      const x = (i / 63) * W
      const y = H - Math.sqrt(bins[i] / max) * (H - 5) - 1
      if (i === 0) hctx.lineTo(x, y); else hctx.lineTo(x, y)
    }
    hctx.lineTo(W, H); hctx.closePath()
    const grad = hctx.createLinearGradient(0, 0, 0, H)
    grad.addColorStop(0, 'rgba(255, 130, 196, .62)')
    grad.addColorStop(0.55, 'rgba(168, 85, 247, .38)')
    grad.addColorStop(1, 'rgba(168, 85, 247, .04)')
    hctx.fillStyle = grad; hctx.fill()
    hctx.strokeStyle = 'rgba(255, 180, 225, .9)'; hctx.lineWidth = 1.4; hctx.stroke()
  }, [])

  // ---- render pipeline: composite cache -> blur caches -> cached output buffer -> putImageData ----
  // Works at any resolution: preview uses a capped proxy (fast on phones), export uses full resolution.
  const paint = useCallback((st: RenderState, dst: HTMLCanvasElement, v: Values, showBefore: boolean, w: number, h: number, withHist: boolean) => {
    const img = imageRef.current; if (!img) return
    const fw = srcW(img), fh = srcH(img)
    if (dst.width !== w || dst.height !== h) { dst.width = w; dst.height = h }
    const ctx = dst.getContext('2d', { willReadFrequently: true }); if (!ctx) return
    if (showBefore) {
      ctx.drawImage(img, 0, 0, w, h)
      if (withHist) {
        const sw = 96, sh = Math.max(1, Math.round(96 * h / w))
        const sc = document.createElement('canvas'); sc.width = sw; sc.height = sh
        const sctx = sc.getContext('2d', { willReadFrequently: true })!
        sctx.drawImage(img, 0, 0, sw, sh)
        drawHistogram(sctx.getImageData(0, 0, sw, sh).data, sw * sh)
      }
      return
    }
    const le = layerEnabledRef.current
    if (st.lastClone !== le.clone) { st.lastClone = le.clone; st.compDirty = true }
    if (st.compDirty || !st.compData || st.compData.width !== w || st.compData.height !== h) {
      let comp = st.compCanvas
      if (!comp) { comp = document.createElement('canvas'); st.compCanvas = comp }
      if (comp.width !== w || comp.height !== h) { comp.width = w; comp.height = h }
      const cctx = comp.getContext('2d', { willReadFrequently: true })!
      cctx.clearRect(0, 0, w, h); cctx.drawImage(img, 0, 0, w, h)
      if (le.clone && retouchLayer.current) cctx.drawImage(retouchLayer.current, 0, 0, w, h)
      st.compData = cctx.getImageData(0, 0, w, h)
      st.compDirty = false
    }
    const src = st.compData.data
    if (!st.outData || st.outData.width !== w || st.outData.height !== h) st.outData = ctx.createImageData(w, h)
    const out = st.outData, d = out.data
    d.set(src)

    const a = le.adjustments ? v : initial
    // --- blur sources (cached: dragging light/color sliders reuses them) ---
    const face = faceMask.current
    const smoothMap = maps.current?.smooth.some(x => x) ? maps.current.smooth : null
    const smoothOn = (a.smooth > 0 && !!face) || !!smoothMap
    let soft: Uint8ClampedArray | null = null
    if (smoothOn || a.sharpness > 0) {
      const key = `${smoothOn}|${a.smooth}|${a.sharpness}|${w}x${h}`
      if (st.softKey === key && st.softData) soft = st.softData
      else {
        const level = a.smooth / 100
        const radius = Math.max(1.1, Math.min(11, w / 320)) * (smoothOn ? 0.75 + level * 0.55 : 0.62)
        let sc = st.softCanvas
        if (!sc) { sc = document.createElement('canvas'); st.softCanvas = sc }
        if (sc.width !== w || sc.height !== h) { sc.width = w; sc.height = h }
        const sctx = sc.getContext('2d', { willReadFrequently: true })!
        sctx.clearRect(0, 0, w, h)
        sctx.filter = `blur(${radius.toFixed(2)}px)`; sctx.drawImage(img, 0, 0, w, h); sctx.filter = 'none'
        soft = sctx.getImageData(0, 0, w, h).data
        st.softKey = key; st.softData = soft
      }
    }
    let clarity: Uint8ClampedArray | null = null
    if (a.clarity > 0) {
      const key = `${w}x${h}`
      if (st.clarityKey === key && st.clarityData) clarity = st.clarityData
      else {
        const hw = Math.max(2, Math.round(w / 2)), hh = Math.max(2, Math.round(h / 2))
        let half = st.halfCanvas
        if (!half) { half = document.createElement('canvas'); st.halfCanvas = half }
        if (half.width !== hw || half.height !== hh) { half.width = hw; half.height = hh }
        const hctx = half.getContext('2d', { willReadFrequently: true })!
        const cr = Math.max(2, Math.min(20, hw * 0.012))
        hctx.clearRect(0, 0, hw, hh)
        hctx.filter = `blur(${cr.toFixed(2)}px)`; hctx.drawImage(img, 0, 0, hw, hh); hctx.filter = 'none'
        let full = st.fullCanvas
        if (!full) { full = document.createElement('canvas'); st.fullCanvas = full }
        if (full.width !== w || full.height !== h) { full.width = w; full.height = h }
        const fctx = full.getContext('2d', { willReadFrequently: true })!
        fctx.clearRect(0, 0, w, h); fctx.imageSmoothingEnabled = true
        fctx.drawImage(half, 0, 0, hw, hh, 0, 0, w, h)
        clarity = fctx.getImageData(0, 0, w, h).data
        st.clarityKey = key; st.clarityData = clarity
      }
    }
    // mask sampling map when rendering a proxy smaller than the original
    const scaled = fw !== w || fh !== h
    let xmap: Int32Array | null = null, rmap: Int32Array | null = null
    if (scaled) {
      xmap = new Int32Array(w); rmap = new Int32Array(h)
      for (let x = 0; x < w; x++) xmap[x] = Math.min(fw - 1, (x * fw / w) | 0)
      for (let y = 0; y < h; y++) rmap[y] = Math.min(fh - 1, (y * fh / h) | 0) * fw
    }
    let vx: Float32Array | null = null, vy: Float32Array | null = null
    const vig = a.vignette / 100
    if (vig > 0) {
      vx = new Float32Array(w); vy = new Float32Array(h)
      for (let x = 0; x < w; x++) { const t = (x / (w - 1)) * 2 - 1; vx[x] = t * t }
      for (let y = 0; y < h; y++) { const t = (y / (h - 1)) * 2 - 1; vy[y] = t * t }
    }

    // --- shading parameters ---
    const exposure = Math.pow(2, (a.brightness / 100) * 1.05)
    const contrast = 1 + (a.contrast / 100) * 0.85
    const warm = a.warmth * 0.45, tint = a.tint * 0.25
    const satM = 1 + a.saturation / 100, vib = a.vibrance / 100
    const hl = a.highlights / 100, sh = a.shadows / 100
    const sharpAmt = (a.sharpness / 100) * 0.9, clAmt = (a.clarity / 100) * 0.65
    const smoothLevel = a.smooth / 100
    const smoothAmt = smoothOn ? Math.min(0.8, Math.pow(smoothLevel, 0.88) * 0.8) : 0
    const edgeRange = Math.max(14, Math.min(52, fw * 0.042))
    const vigAmt = vig * 0.78, grainAmt = (a.grain / 100) * 0.16
    const dodgeMap = le.dodge ? maps.current?.dodge : null, burnMap = le.burn ? maps.current?.burn : null
    const doTone = a.brightness !== 0 || a.warmth !== 0 || a.tint !== 0
    const doHS = hl !== 0 || sh !== 0
    const doContrast = contrast !== 1
    const doSat = satM !== 1 || vib !== 0
    const doVig = vigAmt > 0 && !!vx && !!vy
    const doGrain = grainAmt > 0
    const softData = soft
    const work = smoothOn || (sharpAmt > 0 && !!softData) || !!clarity || !!dodgeMap || !!burnMap || doTone || doHS || doContrast || doSat || doVig || doGrain
    if (work) {
      let p = 0
      for (let y = 0; y < h; y++) {
        const vyy = vy ? vy[y] : 0
        const rowBase = rmap ? rmap[y] : 0
        for (let x = 0; x < w; x++, p++) {
          const i = p << 2
          let r = d[i], g = d[i + 1], b = d[i + 2]
          const mp = xmap ? rowBase + xmap[x] : p
          if (dodgeMap) { const dv = dodgeMap[mp]; if (dv) { const k = dv * (0.48 / 255); r += (255 - r) * k; g += (255 - g) * k; b += (255 - b) * k } }
          if (burnMap) { const bv = burnMap[mp]; if (bv) { const k = 1 - bv * (0.42 / 255); r *= k; g *= k; b *= k } }
          if (smoothOn && softData) {
            const hand = smoothMap ? smoothMap[mp] / 255 : 0, auto = face ? face[mp] / 255 * smoothAmt : 0
            const m = Math.max(auto, hand * .85)
            if (m > 0.004) {
              const dr = d[i] - softData[i], dg = d[i + 1] - softData[i + 1], db = d[i + 2] - softData[i + 2]
              const edge = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db))
              if (edge < edgeRange) {
                const rw = 1 - edge / edgeRange
                const k = m * rw
                r += (softData[i] - r) * k; g += (softData[i + 1] - g) * k; b += (softData[i + 2] - b) * k
              }
            }
          }
          if (sharpAmt && softData) { r += (d[i] - softData[i]) * sharpAmt; g += (d[i + 1] - softData[i + 1]) * sharpAmt; b += (d[i + 2] - softData[i + 2]) * sharpAmt }
          if (clarity) { r += (r - clarity[i]) * clAmt; g += (g - clarity[i + 1]) * clAmt; b += (b - clarity[i + 2]) * clAmt }
          if (doTone) { r = r * exposure + warm + tint; g = g * exposure - tint * 0.6; b = b * exposure - warm + tint }
          if (doHS) {
            let lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
            if (lum < 0) lum = 0; else if (lum > 1) lum = 1
            if (sh) { const wgt = 1 - lum; const k = sh * wgt * wgt * 0.55; if (sh > 0) { r += (255 - r) * k; g += (255 - g) * k; b += (255 - b) * k } else { r *= 1 + k; g *= 1 + k; b *= 1 + k } }
            if (hl) { const k = hl * lum * lum * 0.55; if (hl > 0) { r += (255 - r) * k; g += (255 - g) * k; b += (255 - b) * k } else { r *= 1 + k; g *= 1 + k; b *= 1 + k } }
          }
          if (doContrast) { r = (r - 128) * contrast + 128; g = (g - 128) * contrast + 128; b = (b - 128) * contrast + 128 }
          if (doSat) {
            const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
            if (vib) {
              const mx = r > g ? (r > b ? r : b) : (g > b ? g : b)
              const mn = r < g ? (r < b ? r : b) : (g < b ? g : b)
              const curSat = (mx - mn) / 255
              const s2 = 1 + vib * (1 - (curSat > 1 ? 1 : curSat < 0 ? 0 : curSat))
              r = lum + (r - lum) * s2; g = lum + (g - lum) * s2; b = lum + (b - lum) * s2
            }
            if (satM !== 1) { r = lum + (r - lum) * satM; g = lum + (g - lum) * satM; b = lum + (b - lum) * satM }
          }
          if (doVig && vx) {
            const d2 = vx[x] + vyy
            let t = (d2 - 0.3) / 1.05
            if (t > 0) {
              if (t > 1) t = 1
              t = t * t * (3 - 2 * t)
              const k = 1 - vigAmt * t
              r *= k; g *= k; b *= k
            }
          }
          if (doGrain) { const n = NOISE[(p ^ (p >> 11)) & 4095] * grainAmt; r += n; g += n; b += n }
          d[i] = r; d[i + 1] = g; d[i + 2] = b
        }
      }
    }
    ctx.putImageData(out, 0, 0)
    if (scene.current) applyLensBlur(dst, scene.current, a.blur, a.aperture, a.focus, maps.current?.blurAdd ?? null, maps.current?.blurErase ?? null, fw, fh)
    if (withHist) drawHistogram(d, w * h)
  }, [drawHistogram])

  // preview always renders at a capped proxy size (<= 1440px long edge) for smooth dragging on phones
  const renderNow = useCallback((v: Values, showBefore = false) => {
    const c = canvas.current, img = imageRef.current
    if (!c || !img) return
    const s = Math.min(1, PREVIEW_EDGE / Math.max(srcW(img), srcH(img)))
    paint(previewState.current, c, v, showBefore, Math.max(1, Math.round(srcW(img) * s)), Math.max(1, Math.round(srcH(img) * s)), true)
  }, [paint])

  // coalesce slider bursts into one render per animation frame
  const scheduleRender = useCallback((v: Values, showBefore = false) => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = requestAnimationFrame(() => { rafRef.current = 0; renderNow(v, showBefore) })
  }, [renderNow])

  useEffect(() => { if (imageRef.current) scheduleRender(values, before) }, [values, before, layerEnabled, historyVersion, sceneVersion, scheduleRender])
  useEffect(() => {
    const img = imageRef.current
    if (!(img instanceof HTMLCanvasElement) || !values.blur || scene.current || sceneBusy.current) return
    sceneBusy.current = true; notify('بنحلل العمق… أول مرة محتاجة نت')
    analyzeScene(img).then(sc => { if (imageRef.current !== img) return; scene.current = sc; if (sc.subject >= 0) setValues(v => ({ ...v, focus: Math.round(sc.subject * 100) })); setSceneVersion(n => n + 1); notify('البلور جاهز') })
      .catch(e => { console.error(e); notify('تعذر تحميل موديل البلور — اتأكد من النت') }).finally(() => { sceneBusy.current = false })
  }, [values.blur, fileName])
  useEffect(() => () => { if (rafRef.current) cancelAnimationFrame(rafRef.current) }, [])

  // ---- zoom / pinch / pan gestures on the stage ----
  useEffect(() => {
    const stage = stageRef.current; if (!stage) return
    const pts = new Map<number, { x: number; y: number }>()
    let pinchPrev = 0
    let panFrom: { px: number; py: number; tx: number; ty: number } | null = null
    const onWheel = (e: WheelEvent) => { if (!imageRef.current) return; e.preventDefault(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY) }
    const onDblClick = (e: MouseEvent) => { if (!imageRef.current || (e.target as HTMLElement).closest('button')) return; if (view.current.k > 1.05) fitView(); else zoomAt(2.6 / view.current.k, e.clientX, e.clientY) }
    const down = (e: PointerEvent) => {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinchPrev = Math.hypot(a.x - b.x, a.y - b.y) || 1; panFrom = null }
      else if (pts.size === 1 && toolRef.current === 'adjust' && view.current.k > 1) panFrom = { px: e.clientX, py: e.clientY, tx: view.current.tx, ty: view.current.ty }
    }
    const move = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pinchPrev && pts.size >= 2) {
        const a = [...pts.values()]; const d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1
        zoomAt(d / pinchPrev, (a[0].x + a[1].x) / 2, (a[0].y + a[1].y) / 2); pinchPrev = d
      } else if (panFrom) { view.current.tx = panFrom.tx + (e.clientX - panFrom.px); view.current.ty = panFrom.ty + (e.clientY - panFrom.py); clampView(view.current); applyView() }
    }
    const up = (e: PointerEvent) => { pts.delete(e.pointerId); if (pts.size < 2) pinchPrev = 0; if (pts.size === 0) panFrom = null }
    stage.addEventListener('wheel', onWheel, { passive: false })
    stage.addEventListener('dblclick', onDblClick)
    stage.addEventListener('pointerdown', down)
    stage.addEventListener('pointermove', move)
    stage.addEventListener('pointerup', up)
    stage.addEventListener('pointercancel', up)
    return () => { stage.removeEventListener('wheel', onWheel); stage.removeEventListener('dblclick', onDblClick); stage.removeEventListener('pointerdown', down); stage.removeEventListener('pointermove', move); stage.removeEventListener('pointerup', up); stage.removeEventListener('pointercancel', up) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // refit synchronously after any React-driven layout change (analysis text, switching to a tab with more sliders…)
  useLayoutEffect(() => { layoutImage() })

  // re-fit the image whenever the visible stage area changes: window resize, rotation, soft keyboard, sidebar/panel changes
  useEffect(() => {
    const wrap = wrapRef.current; if (!wrap || typeof ResizeObserver === 'undefined') return
    let raf = 0
    // ResizeObserver fires before paint: refit synchronously so the image never shows a clipped frame
    const ro = new ResizeObserver(() => layoutImage())
    ro.observe(wrap)
    const relayout = () => { if (raf) cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { raf = 0; layoutImage() }) }
    window.addEventListener('resize', relayout)
    window.addEventListener('orientationchange', relayout)
    window.visualViewport?.addEventListener('resize', relayout)
    return () => { if (raf) cancelAnimationFrame(raf); ro.disconnect(); window.removeEventListener('resize', relayout); window.removeEventListener('orientationchange', relayout); window.visualViewport?.removeEventListener('resize', relayout) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ---- history ----
  const commitHistory = (nextValues: Values = values, nextDabs: BrushDab[] = dabs.current) => {
    const current = history.current[historyIndex.current]
    if (current && Object.keys(nextValues).every(key => current.values[key as keyof Values] === nextValues[key as keyof Values]) && JSON.stringify(current.dabs) === JSON.stringify(nextDabs)) return
    const entries = history.current.slice(0, historyIndex.current + 1)
    entries.push({ values: { ...nextValues }, dabs: [...nextDabs] })
    if (entries.length > 26) entries.shift()
    history.current = entries; historyIndex.current = entries.length - 1; setHistoryVersion(v => v + 1)
  }
  const restoreHistory = (index: number) => {
    const entry = history.current[index], img = imageRef.current, layer = retouchLayer.current
    if (!entry || !img || !layer) return
    historyIndex.current = index; dabs.current = [...entry.dabs]
    layer.getContext('2d')?.clearRect(0, 0, layer.width, layer.height); MAPS.forEach(k => maps.current?.[k].fill(0))
    for (const dab of entry.dabs) {
      if (dab.tool === 'heal') {
        const ctx = layer.getContext('2d')!; ctx.save(); ctx.beginPath(); ctx.arc(dab.x, dab.y, dab.radius, 0, Math.PI * 2); ctx.clip(); ctx.drawImage(img, dab.sourceX, dab.sourceY, dab.radius * 2, dab.radius * 2, dab.x - dab.radius, dab.y - dab.radius, dab.radius * 2, dab.radius * 2); ctx.restore()
      } else if (maps.current) stampMaps(maps.current, layer, dab)
    }
    previewState.current.compDirty = true
    setValues(entry.values); setPreset(findPreset(entry.values)); renderNow(entry.values); setHistoryVersion(v => v + 1)
  }
  const undo = () => { if (historyIndex.current > 0) restoreHistory(historyIndex.current - 1) }
  const redo = () => { if (historyIndex.current < history.current.length - 1) restoreHistory(historyIndex.current + 1) }

  const loadImage = async (file?: File) => {
    if (!file) return
    const looksImage = file.type.startsWith('image/') || file.type === '' || /\.(jpe?g|png|webp|bmp|gif|avif|heic|heif)$/i.test(file.name)
    if (!looksImage) { notify('الملف ده مش صورة — اختار JPG أو PNG أو WEBP'); return }
    const token = ++loadSeq.current
    notify('جاري تجهيز الصورة…')
    let url = URL.createObjectURL(file)
    const decodeEl = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image(); im.decoding = 'async'; im.onload = () => resolve(im); im.onerror = () => reject(new Error('decode failed')); im.src = src
    })
    type Decoded = { source: HTMLCanvasElement; w: number; h: number }
    // Working canvas = pixels AFTER EXIF orientation, capped to a safe max edge for very large photos.
    const toCanvas = (src: CanvasImageSource, iw: number, ih: number): Decoded => {
      const s = Math.min(1, MAX_WORK_EDGE / Math.max(iw, ih))
      const cw = Math.max(1, Math.round(iw * s)), ch = Math.max(1, Math.round(ih * s))
      const c = document.createElement('canvas'); c.width = cw; c.height = ch
      const cx = c.getContext('2d'); if (!cx) throw new Error('canvas unavailable')
      cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high'
      cx.drawImage(src, 0, 0, cw, ch)
      return { source: c, w: cw, h: ch }
    }
    // Explicit EXIF orientation: createImageBitmap(..., imageOrientation:'from-image') bakes rotation into real pixels,
    // so dimensions, face-landmark mask, brush coordinates and export all share the same upright coordinate space.
    const decodeBitmap = async (blob: Blob): Promise<Decoded | null> => {
      if (typeof createImageBitmap !== 'function') return null
      let bmp: ImageBitmap | null = null
      try {
        try { bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' } as ImageBitmapOptions) }
        catch { bmp = await createImageBitmap(blob) }
        if (!bmp.width || !bmp.height) return null
        return toCanvas(bmp, bmp.width, bmp.height)
      } catch { return null } finally { try { bmp?.close() } catch { /* already closed */ } }
    }
    const decodeImgUrl = async (src: string): Promise<Decoded> => {
      // HTMLImageElement fallback (modern browsers apply EXIF orientation to <img> too)
      const image = await decodeEl(src)
      if (!image.naturalWidth || !image.naturalHeight) throw new Error('empty image')
      return toCanvas(image, image.naturalWidth, image.naturalHeight)
    }
    const tryDecode = async (blob: Blob, src: string) => (await decodeBitmap(blob)) ?? (await decodeImgUrl(src))
    try {
      let blob: Blob = file, convertedHere = false
      let decoded: Decoded
      try { decoded = await tryDecode(blob, url) } catch (err) {
        // HEIC / HEIF from iPhone or Samsung gallery: convert to JPEG on-device, then decode
        if (/heic|heif/i.test(file.type) || /\.(heic|heif)$/i.test(file.name)) {
          notify('بنحوّل صيغة HEIC…')
          const mod = await import('heic2any')
          const out = await mod.default({ blob: file, toType: 'image/jpeg', quality: 0.95 })
          blob = Array.isArray(out) ? out[0] : out
          URL.revokeObjectURL(url); url = URL.createObjectURL(blob); convertedHere = true
          decoded = await tryDecode(blob, url)
        } else throw err
      }
      if (token !== loadSeq.current) return
      const source = decoded.source, w = decoded.w, h = decoded.h
      imageRef.current = source; faceMask.current = null
      const layer = document.createElement('canvas'); layer.width = w; layer.height = h; retouchLayer.current = layer
      maps.current = makeMaps(w * h); scene.current = null
      dabs.current = []; activeDabs.current = []; history.current = [{ values: initial, dabs: [] }]; historyIndex.current = 0
      previewState.current = createRenderState()
      setHistoryVersion(v => v + 1); setAnalysis('idle'); setFileName(file.name); setImgDims({ w, h }); setValues(initial); setPreset('original'); setBefore(false); setTool('adjust')
      // start from 100% = fit (contain, centred) for every new image
      view.current = { k: 1, tx: 0, ty: 0 }
      layoutImage()
      renderNow(initial)
      requestAnimationFrame(() => { if (imageRef.current === source) layoutImage() })
      const small = document.createElement('canvas'), ratio = Math.min(1, 160 / Math.max(w, h))
      small.width = Math.max(1, Math.round(w * ratio)); small.height = Math.max(1, Math.round(h * ratio))
      small.getContext('2d')?.drawImage(source, 0, 0, small.width, small.height); setThumb(small.toDataURL())
      if (convertedHere) notify(`اتحوّلت الصورة من HEIC لـ JPG (${w} × ${h})`)
      // auto face analysis right after load so smoothing is ready without an extra tap
      window.setTimeout(() => { if (imageRef.current === source) analyzeRef.current() }, 80)
    } catch (error) {
      if (token === loadSeq.current) {
        console.error('Image open failed', error)
        notify('مش قادر أفتح الصورة دي — جرّب JPG أو PNG أو WEBP')
      }
    } finally { URL.revokeObjectURL(url) }
  }

  const analyzeFace = async () => {
    const img = imageRef.current
    if (!img || analyzing.current) return
    analyzing.current = true
    setAnalysis('loading')
    try {
      if (!landmarker.current) {
        const localModelFiles = ['/vision/face_landmarker.task', '/vision/wasm/vision_wasm_internal.js', '/vision/wasm/vision_wasm_internal.wasm', '/vision/wasm/vision_wasm_module_internal.js', '/vision/wasm/vision_wasm_module_internal.wasm']
        if ('caches' in window && !Capacitor.isNativePlatform()) {
          const modelCache = await caches.open('retouch-model-v1')
          for (const path of localModelFiles) {
            if (!await modelCache.match(path)) {
              const response = await fetch(path)
              if (!response.ok) throw new Error(`Unable to load local vision asset: ${path}`)
              await modelCache.put(path, response.clone())
            }
          }
        }
        const vision = await FilesetResolver.forVisionTasks('/vision/wasm')
        landmarker.current = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: '/vision/face_landmarker.task', delegate: 'CPU' },
          runningMode: 'IMAGE', numFaces: 1,
          minFaceDetectionConfidence: 0.2, minFacePresenceConfidence: 0.2, minTrackingConfidence: 0.2,
        })
      }
      if (imageRef.current !== img) return
      let points: NormalizedLandmark[] | null = null
      try { points = findFacePoints(landmarker.current, img) } catch (e) { console.warn('landmark pass failed', e) }
      if (imageRef.current !== img) return
      if (points) {
        faceMask.current = buildFaceMask(points, srcW(img), srcH(img))
        setAnalysis('ready'); renderNow(values, false)
      } else {
        // no face found: never leave the user stuck — smart skin-tone mask keeps smoothing available
        faceMask.current = buildSmartMask(img)
        setAnalysis('smart'); renderNow(values, false)
        notify('ملقتش وجه واضح — شغّلنا التنعيم الذكي للبشرة')
      }
    } catch (error) {
      console.error('Face analysis failed', error); setAnalysis('error'); notify('تعذر تحليل الوجه — جرّب مرة ثانية')
    } finally { analyzing.current = false }
  }
  analyzeRef.current = analyzeFace

  const presetTarget = (p: PresetDef, smooth: number): Values => p.id === 'original' ? { ...initial } : { ...initial, smooth, ...p.values }
  const findPreset = (v: Values) => PRESETS.find(p => { const target = presetTarget(p, v.smooth); return (Object.keys(initial) as (keyof Values)[]).every(k => target[k] === v[k]) })?.id ?? ''

  const exportImage = async () => {
    const img = imageRef.current
    if (!img || !fileName || busy) return
    setBusy(true)
    try {
      // full-resolution render into an offscreen canvas (preview proxy never limits export quality)
      const off = document.createElement('canvas')
      paint(createRenderState(), off, values, false, srcW(img), srcH(img), false)
      const mime = format === 'png' ? 'image/png' : 'image/jpeg'
      const blob = await new Promise<Blob | null>(resolve => { try { off.toBlob(resolve, mime, format === 'jpeg' ? .95 : undefined) } catch { resolve(null) } })
      if (!blob) throw new Error('toBlob returned no data')
      const name = `${fileName.replace(/\.[^.]+$/, '')}-retouch.${format === 'png' ? 'png' : 'jpg'}`
      if (Capacitor.isNativePlatform()) {
        const base64 = await new Promise<string>((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(String(fr.result).split(',')[1] || ''); fr.onerror = () => reject(fr.error); fr.readAsDataURL(blob) })
        const saved = await Filesystem.writeFile({ path: name, data: base64, directory: Directory.Cache })
        try {
          const find = async () => (await Media.getAlbums()).albums.find(x => x.name === 'RETOUCH')
          let album = await find()
          if (!album) { await Media.createAlbum({ name: 'RETOUCH' }); album = await find() }
          await Media.savePhoto({ path: saved.uri, albumIdentifier: album?.identifier })
          notify('اتحفظت في المعرض / RETOUCH ✓')
        } catch (e) {
          console.error(e)
          await Share.share({ title: 'RETOUCH', files: [saved.uri] }).catch(() => {})
          notify('مقدرتش أحفظ في المعرض — احفظها من المشاركة')
        }
        return
      }
      const file = new File([blob], name, { type: mime })
      if (navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file], title: 'RETOUCH' }); notify(`اتصدّرت الصورة بصيغة ${format.toUpperCase()} ✓`); return }
        catch (err) { if ((err as DOMException)?.name === 'AbortError') return }
      }
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url; a.download = name; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 5000)
      notify(`اتحفظت الصورة بصيغة ${format.toUpperCase()}`)
    } catch (error) {
      console.error('Export failed', error)
      notify('مش قادر نحفظ الصورة هنا — جرّب صيغة PNG أو افتح التطبيق من المتصفح')
    } finally { setBusy(false) }
  }

  const applyDab = (dab: BrushDab, live: boolean) => {
    const img = imageRef.current, layer = retouchLayer.current, c = canvas.current
    if (!img || !layer || !c) return
    if (dab.tool === 'heal') {
      const stamp = (target: HTMLCanvasElement, source: CanvasImageSource) => { const ctx = target.getContext('2d')!; ctx.save(); ctx.beginPath(); ctx.arc(dab.x, dab.y, dab.radius, 0, Math.PI * 2); ctx.clip(); ctx.drawImage(source, dab.sourceX, dab.sourceY, dab.radius * 2, dab.radius * 2, dab.x - dab.radius, dab.y - dab.radius, dab.radius * 2, dab.radius * 2); ctx.restore() }
      stamp(layer, img)
      if (live) { const ctx = c.getContext('2d'); if (!ctx) return; ctx.save(); ctx.scale(c.width / (srcW(img) || c.width), c.height / (srcH(img) || c.height)); stamp(c, c); ctx.restore() }
      return
    }
    if (!maps.current) return
    stampMaps(maps.current, layer, dab)
    if (live) { const ctx = c.getContext('2d'); if (!ctx) return; const fw = srcW(img), fh = srcH(img); ctx.save(); ctx.scale(c.width / fw, c.height / fh); ctx.fillStyle = dab.tool === 'burn' ? 'rgba(0,0,0,.06)' : 'rgba(255,120,200,.08)'; ctx.beginPath(); ctx.arc(dab.x, dab.y, dab.radius, 0, Math.PI * 2); ctx.fill(); ctx.restore() }
  }
  const brushAt = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary) return
    const c = canvas.current, img = imageRef.current
    if (tool === 'adjust' || !c || !img) return
    const fw = srcW(img), fh = srcH(img)
    const rect = c.getBoundingClientRect(), x = (e.clientX - rect.left) * fw / rect.width, y = (e.clientY - rect.top) * fh / rect.height, radius = Math.max(1, brushSize * fw / rect.width)
    const dab: BrushDab = { tool, x, y, radius, sourceX: Math.max(0, Math.min(fw - radius * 2, x - radius * 1.6)), sourceY: Math.max(0, Math.min(fh - radius * 2, y - radius * 1.6)), strength: brushStrength / 100 * (tool === 'dodge' || tool === 'burn' ? .15 : .6), soft: softness / 100 }
    activeDabs.current.push(dab); applyDab(dab, true)
  }
  const finishBrush = () => {
    if (!activeDabs.current.length) return
    const landed = activeDabs.current
    activeDabs.current = []
    dabs.current = [...dabs.current, ...landed]
    if (landed.some(d => d.tool === 'heal' || d.tool === 'erase')) previewState.current.compDirty = true
    commitHistory(values, dabs.current)
    scheduleRender(values)
  }
  const resetAdjustments = () => { setValues(initial); setPreset('original'); commitHistory(initial) }
  const resetEdits = () => {
    const layer = retouchLayer.current
    if (layer) layer.getContext('2d')?.clearRect(0, 0, layer.width, layer.height)
    MAPS.forEach(k => maps.current?.[k].fill(0)); dabs.current = []
    previewState.current.compDirty = true
    setValues(initial); setPreset('original'); commitHistory(initial, []); renderNow(initial)
  }
  const set = (key: keyof Values, value: number) => { setValues(v => ({ ...v, [key]: value })); setPreset('') }
  const applyPreset = (p: PresetDef) => {
    if (!fileName) return
    const next = presetTarget(p, values.smooth)
    setValues(next); setPreset(p.id); commitHistory(next)
  }
  const pct = (c: Control) => `${(((values[c.key] - c.min) / (c.max - c.min)) * 100).toFixed(1)}%`
  const tabs: { id: Tab; label: string; icon: typeof Sparkles }[] = [{ id: 'portrait', label: 'البورتريه', icon: Sparkles }, { id: 'light', label: 'الإضاءة', icon: Aperture }, { id: 'color', label: 'الألوان', icon: Palette }, { id: 'detail', label: 'التفاصيل', icon: Focus }, { id: 'effects', label: 'تأثيرات', icon: Film }, { id: 'lens', label: 'بلور', icon: Focus }]
  const activeTab = sections[tab]
  const stepBrushCursor = (e: React.PointerEvent<HTMLDivElement>) => {
    const cur = brushCursorRef.current
    if (cur) { const r = e.currentTarget.getBoundingClientRect(); cur.style.left = `${e.clientX - r.left}px`; cur.style.top = `${e.clientY - r.top}px`; cur.style.opacity = tool !== 'adjust' && fileName ? '1' : '0' }
    if (tool !== 'adjust' && e.buttons === 1) brushAt(e)
  }
  return <main className="app-shell">
    <header className="topbar"><div className="brand"><div className="brand-icon"><WandSparkles size={21}/></div><div><strong>RETOUCH<span>.</span></strong><small>PORTRAIT STUDIO</small></div></div><div className="top-actions"><button className="menu-btn" aria-label="القائمة" aria-expanded={menuOpen} onClick={() => setMenuOpen(true)}><Menu size={19}/></button><label className="format-select"><span>صيغة</span><select value={format} onChange={e => setFormat(e.target.value as 'jpeg' | 'png')}><option value="jpeg">JPG</option><option value="png">PNG</option></select></label><button className="export" onClick={exportImage} disabled={!fileName || busy}><ArrowDownToLine size={17}/><span>{busy ? 'جاري التصدير…' : 'تصدير'}</span></button></div></header>
    <section className="workspace">
      <aside className="sidebar"><div className="side-heading"><div><h1>مساحة العمل</h1><p>رتوش احترافي، بتفاصيلك</p></div></div>
        <div className="project-card"><div className="project-thumb">{fileName ? <img src={thumb} alt=""/> : <ImagePlus size={20}/>}</div><div className="project-meta"><strong>{fileName || 'مشروع جديد'}</strong><small>{fileName ? 'الصورة الأصلية' : 'ابدأ بصورة بورتريه'}</small></div><ChevronDown size={16} className="muted"/></div>
        <div className="tool-tabs">{tabs.map(t => <button key={t.id} data-id={t.id} className={`tool-tab ${tab === t.id ? 'selected' : ''}`} onClick={() => { setTab(t.id); setTool('adjust') }}><t.icon size={18}/><span>{t.label}</span>{tab === t.id && <i/>}</button>)}</div>
        <div className="presets"><div className="presets-head"><span>لوكات جاهزة</span><small>{preset && preset !== 'original' ? 'مطبّق ✓' : 'بضغطة واحدة'}</small></div><div className="presets-row">{PRESETS.map(p => <button key={p.id} disabled={!fileName} className={`preset-chip ${fileName && preset === p.id ? 'active' : ''}`} onClick={() => applyPreset(p)}>{p.label}</button>)}</div></div>
        <div className="control-heading"><div><h2>{tool === 'heal' ? 'فرشاة إزالة العيوب' : tool === 'dodge' ? 'تفتيح موضعي' : tool === 'burn' ? 'تغميق موضعي' : tool === 'smooth' ? 'تنعيم يدوي' : tool === 'erase' ? 'ممحاة' : tool === 'blurAdd' ? 'زيادة البلور' : tool === 'blurErase' ? 'مسح البلور' : activeTab.title}</h2><p>{tool !== 'adjust' ? 'ارسم فوق الصورة — التأثير قابل للتعديل' : tab === 'portrait' ? (analysis === 'ready' ? 'القناع جاهز: الوجه كله، والعين والحواجب والشفايف محميين' : analysis === 'smart' ? 'تنعيم ذكي للبشرة — ملقتش وجه واضح في الصورة' : analysis === 'loading' ? 'جاري تحليل الوجه…' : analysis === 'error' ? 'تعذر التحليل — اضغط إعادة المحاولة' : activeTab.blurb) : activeTab.blurb}</p></div><div className="heading-actions">{tool === 'adjust' && tab === 'portrait' && <button className="analyze-button" disabled={!fileName || analysis === 'loading'} onClick={analyzeFace}><Sparkles size={14}/>{analysis === 'loading' ? 'جاري التحليل…' : analysis === 'ready' || analysis === 'smart' ? 'إعادة التحليل' : 'حلّل الوجه'}</button>}<button className="reset" onClick={resetAdjustments} disabled={!fileName}><RotateCcw size={15}/> إعادة</button></div></div>
        {tool !== 'adjust' ? <><div className="slider-control"><div className="slider-label"><span>حجم الفرشاة</span><b>{brushSize}px</b></div><input type="range" min="8" max="80" value={brushSize} style={{ '--pct': `${((brushSize - 8) / 72) * 100}%` } as React.CSSProperties} onChange={e => setBrushSize(+e.target.value)} /></div><div className="slider-control"><div className="slider-label"><span>نعومة الحافة</span><b>{softness}%</b></div><input type="range" min="0" max="100" value={softness} style={{ '--pct': `${softness}%` } as React.CSSProperties} onChange={e => setSoftness(+e.target.value)} /></div>{tool !== 'heal' && <div className="slider-control"><div className="slider-label"><span>قوة التأثير</span><b>{brushStrength}%</b></div><input type="range" min="5" max="100" value={brushStrength} style={{ '--pct': `${((brushStrength - 5) / 95) * 100}%` } as React.CSSProperties} onChange={e => setBrushStrength(+e.target.value)} /></div>}</> : activeTab.controls.map(control => <div className="slider-control" key={control.key}><div className="slider-label"><div><span>{control.label}</span><small>{control.hint}</small></div><b>{values[control.key] > 0 ? '+' : ''}{values[control.key]}</b></div><input disabled={!fileName || (control.key === 'smooth' && analysis !== 'ready' && analysis !== 'smart')} type="range" min={control.min} max={control.max} value={values[control.key]} style={{ '--pct': pct(control) } as React.CSSProperties} onChange={e => set(control.key, +e.target.value)} onPointerUp={() => commitHistory()} onKeyUp={() => commitHistory()}/></div>)}
        <div className="side-bottom"><div className="local-note"><span className="secure-dot"/><span>معالجة محلية — صورك على جهازك</span></div><button className="import-btn" onClick={() => input.current?.click()}><ImagePlus size={18}/>{fileName ? 'استبدال الصورة' : 'افتح صورة للبدء'}</button></div>
      </aside>
      <section className="canvas-area"><div className="canvas-toolbar"><div className="crumb"><span>مساحة العمل</span><b>/</b><strong>{fileName || 'رتوش جديد'}</strong></div><div className="canvas-actions" data-history-version={historyVersion}><button className="history-button" title="تراجع" aria-label="تراجع" onClick={undo} disabled={!fileName || historyIndex.current === 0}><Undo2 size={16}/></button><button className="history-button" title="إعادة" aria-label="إعادة" onClick={redo} disabled={!fileName || historyIndex.current >= history.current.length - 1}><Redo2 size={16}/></button><button className={`tool-button ${tool === 'heal' ? 'active' : ''}`} data-accent="heal" onClick={() => setTool(tool === 'heal' ? 'adjust' : 'heal')} title="رتوش موضعي"><Brush size={17}/><span>كلون ستامب</span></button><button className={`tool-button ${tool === 'dodge' ? 'active' : ''}`} data-accent="dodge" onClick={() => setTool(tool === 'dodge' ? 'adjust' : 'dodge')} title="تفتيح موضعي"><Sun size={17}/><span>تفتيح</span></button><button className={`tool-button ${tool === 'burn' ? 'active' : ''}`} data-accent="burn" onClick={() => setTool(tool === 'burn' ? 'adjust' : 'burn')} title="تغميق موضعي"><Moon size={17}/><span>تغميق</span></button>
<span className="toolbar-sep"/>
<button className={`tool-button in-drawer ${layerPanelOpen ? 'active' : ''}`} onClick={() => setLayerPanelOpen(v => !v)} aria-expanded={layerPanelOpen} disabled={!fileName} title="الطبقات"><Layers2 size={15}/><span>الطبقات</span></button>
<button className="tool-button in-drawer" onClick={resetEdits} disabled={!fileName} title="إعادة ضبط الكل"><RotateCcw size={15}/><span>إعادة</span></button>
</div></div>
        <div ref={stageRef} className={`preview-stage ${fileName ? 'has-image' : ''}`} role="region" aria-label="معاينة الصورة" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); loadImage(e.dataTransfer.files[0]) }} onPointerDown={e => { if (tool !== 'adjust' && fileName) { activeDabs.current = []; e.currentTarget.setPointerCapture(e.pointerId); brushAt(e) } }} onPointerMove={stepBrushCursor} onPointerUp={finishBrush} onPointerCancel={finishBrush} onPointerLeave={() => { if (brushCursorRef.current) brushCursorRef.current.style.opacity = '0' }}><div className="checker"/><div className="empty-state" style={{ display: fileName ? 'none' : 'flex' }}><h2 className="hello">هنظبط أنهي صورة النهارده؟</h2><button className="upload-tile" onClick={() => input.current?.click()}><ImagePlus size={27}/><span>اختار صورة بورتريه</span><small>JPG · PNG · WEBP — المعالجة على جهازك</small></button><div className="drop-note">أو اسحب الصورة وأفلتها هنا</div></div><div ref={wrapRef} className="image-wrap" style={{ visibility: fileName ? 'visible' : 'hidden' }}><canvas ref={canvas} aria-label="معاينة الصورة بعد التعديل"/></div>{fileName && <div className="preview-chip"><Check size={13}/> معاينة مباشرة</div>}<div className="histogram-card" style={{ display: fileName ? 'block' : 'none' }} aria-hidden="true"><span>هيستوجرام</span><canvas ref={histRef} width={256} height={56}/></div><div className="brush-cursor" ref={brushCursorRef} style={{ width: brushSize * 2, height: brushSize * 2, display: fileName && tool !== 'adjust' ? 'block' : 'none' }}/><button className={`compare ${before ? 'pressed' : ''}`} disabled={!fileName} onPointerDown={e => { e.stopPropagation(); e.preventDefault(); setBefore(true) }} onPointerUp={e => { e.stopPropagation(); setBefore(false) }} onPointerLeave={() => setBefore(false)} onClick={e => e.stopPropagation()}><Eye size={16}/><span>{before ? 'قبل' : 'اضغط للمقارنة'}</span></button><div className="zoom-cluster" ref={clusterRef} style={{ display: fileName ? 'flex' : 'none' }}><button data-bound="min" aria-label="تصغير" onClick={() => zoomFromButton(1 / 1.3)}><Minus size={14}/></button><span className="zoom-pct" ref={zoomLabel} title="100% = ملاءمة الصورة للشاشة">100%</span><button data-bound="max" aria-label="تكبير" onClick={() => zoomFromButton(1.3)}><Plus size={14}/></button><span className="divider"/><button aria-label="ملاءمة الصورة للشاشة" title="رجوع للملاءمة (100%)" onClick={fitView}><Maximize size={13}/></button></div>{layerPanelOpen && <div className="layers-panel" onPointerDown={e => e.stopPropagation()}><div className="layers-panel-head"><strong>طبقات التعديل</strong><button onClick={() => setLayerPanelOpen(false)} aria-label="إغلاق الطبقات">×</button></div>{([['adjustments', 'تعديلات الصورة'], ['clone', 'إزالة العيوب'], ['dodge', 'تفتيح موضعي'], ['burn', 'تغميق موضعي']] as const).map(([id, label]) => <div className="layer-row" key={id}><span className="layer-dot"/><span>{label}</span><button aria-label={`${layerEnabled[id] ? 'إخفاء' : 'إظهار'} ${label}`} aria-pressed={layerEnabled[id]} onClick={() => setLayerEnabled(v => ({ ...v, [id]: !v[id] }))}><Eye size={15}/></button></div>)}</div>}</div>
        <div className="bottom-bar">
          <div className="zoom">
            <span>ملاءمة</span><span className="divider"/>
            <span>{imgDims ? `${imgDims.w} × ${imgDims.h}` : '—'}</span>
          </div>
        </div>
      </section>
    </section>
    {menuOpen && <div className="drawer-backdrop" onClick={() => setMenuOpen(false)}><nav className="drawer" onClick={e => e.stopPropagation()}><div className="drawer-head"><strong>الأدوات</strong><button onClick={() => setMenuOpen(false)} aria-label="إغلاق">×</button></div>
      <div className="drawer-grid">{tabs.map(t => <button key={t.id} className={tool === 'adjust' && tab === t.id ? 'on' : ''} onClick={() => { setTab(t.id); setTool('adjust'); setMenuOpen(false) }}><t.icon size={20}/>{t.label}</button>)}{([['heal', 'كلون ستامب', Brush], ['dodge', 'تفتيح', Sun], ['burn', 'تغميق', Moon], ['smooth', 'فرشة تنعيم', Sparkles], ['erase', 'ممحاة', Brush], ['blurAdd', 'زود بلور', Aperture], ['blurErase', 'امسح بلور', Focus]] as const).map(([id, label, Icon]) => <button key={id} className={tool === id ? 'on' : ''} onClick={() => { setTool(id); setMenuOpen(false) }}><Icon size={20}/>{label}</button>)}</div>
      <button onClick={() => { setMenuOpen(false); input.current?.click() }}><ImagePlus size={18}/>{fileName ? 'استبدال الصورة' : 'افتح صورة'}</button><button disabled={!fileName} onClick={() => { setMenuOpen(false); setLayerPanelOpen(true) }}><Layers2 size={18}/>الطبقات</button><button disabled={!fileName} onClick={() => { setMenuOpen(false); resetEdits() }}><RotateCcw size={18}/>إعادة ضبط الكل</button><label>صيغة التصدير<select value={format} onChange={e => setFormat(e.target.value as 'jpeg' | 'png')}><option value="jpeg">JPG</option><option value="png">PNG</option></select></label></nav></div>}
    <input ref={input} type="file" accept="image/*,.heic,.heif" hidden onChange={e => { loadImage(e.target.files?.[0]); e.target.value = '' }}/>{toast && <div className="toast"><Check size={16}/>{toast}</div>}
  </main>
}
