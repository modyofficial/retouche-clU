MediaPipe Tasks Vision 1.5.0 assets

- `face_landmarker.task` is the official Face Landmarker model from https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task
- WASM runtime files under `wasm/` are copied from `@mediapipe/tasks-vision` 1.5.0.
- The runtime package is Apache-2.0 licensed. MediaPipe model family and documentation: https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker/web_js

Model inference is performed locally in the browser. The service worker caches runtime/model requests as they are fetched for subsequent offline use.
