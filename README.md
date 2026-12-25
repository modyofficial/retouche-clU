# RETOUCH — Portrait Studio

Arabic-first, mobile-first portrait editing app. The current app runs as an installable web app and processes selected images in the browser; it does not upload images.

## Run locally

```sh
npm install
npm run dev
```

On Windows, double-click `START-WINDOWS.cmd`.

Create a production build with `npm run build`; serve `dist/` over HTTPS or localhost to install it from a supported browser. The app shell is cached after first load, and selected photos remain local to the device/browser.

## Working in this build

- Open JPG, PNG, WEBP and other browser-decodable image files, including drag/drop.
- Local image adjustments: exposure, contrast, warmth, tint, saturation, edge-aware skin smoothing with face-derived mask (eyes and lips excluded), and sharpening.
- On-device face-landmark analysis through MediaPipe Tasks Vision; model and WASM assets are served locally and cached after first use.
- Press-and-hold before/after comparison.
- Manual clone-stamp retouching and dodge/burn brushes with adjustable size and strength.
- Up to 25 undoable editor states for image adjustments and brush strokes, plus independently toggleable adjustment/brush layers.
- PNG or high-quality JPEG export at the loaded image's pixel dimensions.
- RTL interface and responsive phone layout.

## Known boundaries

The face mask is derived from face landmarks, not a trained pixel-level skin parser; it is feathered and excludes eye and lip contours. The retouch brush is a basic manual clone stamp, not content-aware healing. History is limited to the latest 25 editor states; layer controls toggle adjustment and brush groups rather than providing Photoshop-style blend modes or arbitrary layer composition. Crop/transform, RAW/color-managed workflow, and a native Android APK are not implemented yet. This build can be installed from a mobile browser as a PWA after it is served securely; the app shell is cached after the first visit, and all local face-model/WASM assets are cached when face analysis first runs.

The image attached in the conversation is not available as a local source file in the workspace. `public/retouch-icon.svg` is a temporary original approximation of the cyan/pink wand and portrait direction, not the user's exact supplied artwork.
