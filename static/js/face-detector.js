// Browser-side face landmarks (MediaPipe Tasks Vision). Replaces the old /detect-face upload.
// The library, its WASM runtime and the model are static files served from /static
// (copied from node_modules by scripts/vendor_mediapipe.cjs at build time).

const VENDOR = "/static/vendor/mediapipe";
const MODEL = "/static/models/face_landmarker.task";

// MediaPipe returns facial transformation matrices as packed 4x4 data. The server-side
// Python wrapper reshaped the same data using the matrix layout; the JS API exposes the
// raw packed values, which are column-major (the same layout three.js expects).
// If yaw/pitch/roll ever look mirrored, set this to false.
const COLUMN_MAJOR = true;

let landmarkerPromise = null;

function loadLandmarker() {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      // Computed URL: keeps esbuild from trying to bundle the library, and loads it only
      // when the camera is actually used.
      const { FilesetResolver, FaceLandmarker } = await import(
        new URL(VENDOR + "/vision_bundle.mjs", location.href).href
      );
      const fileset = await FilesetResolver.forVisionTasks(VENDOR + "/wasm");
      const create = (delegate) =>
        FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL, delegate },
          runningMode: "VIDEO",
          numFaces: 2,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        });
      try {
        return await create("GPU");
      } catch {
        return await create("CPU");
      }
    })().catch((error) => {
      landmarkerPromise = null; // allow a retry on the next detection cycle
      throw error;
    });
  }
  return landmarkerPromise;
}

function det3(m) {
  return (
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
  );
}

function inverse3(m) {
  const d = det3(m);
  if (!Number.isFinite(d) || Math.abs(d) < 1e-12) return null;
  const c = (a, b, e, f) => a * f - b * e;
  return [
    [
      c(m[1][1], m[1][2], m[2][1], m[2][2]) / d,
      -c(m[0][1], m[0][2], m[2][1], m[2][2]) / d,
      c(m[0][1], m[0][2], m[1][1], m[1][2]) / d,
    ],
    [
      -c(m[1][0], m[1][2], m[2][0], m[2][2]) / d,
      c(m[0][0], m[0][2], m[2][0], m[2][2]) / d,
      -c(m[0][0], m[0][2], m[1][0], m[1][2]) / d,
    ],
    [
      c(m[1][0], m[1][1], m[2][0], m[2][1]) / d,
      -c(m[0][0], m[0][1], m[2][0], m[2][1]) / d,
      c(m[0][0], m[0][1], m[1][0], m[1][1]) / d,
    ],
  ];
}

// Nearest rotation matrix (removes the scale in MediaPipe's transform). Newton iteration
// for the polar factor: R <- (R + R^-T) / 2. Equivalent to the previous SVD-based result.
export function rotationFromTransform(matrix) {
  if (!matrix || !matrix.data || matrix.data.length < 16) return null;
  const { data } = matrix;
  const at = (row, col) => (COLUMN_MAJOR ? data[col * 4 + row] : data[row * 4 + col]);
  let r = [0, 1, 2].map((i) => [0, 1, 2].map((j) => at(i, j)));
  if (!r.flat().every(Number.isFinite) || det3(r) <= 0) return null;
  for (let step = 0; step < 50; step++) {
    const inv = inverse3(r);
    if (!inv) return null;
    let delta = 0;
    const next = r.map((row, i) =>
      row.map((value, j) => {
        const updated = (value + inv[j][i]) / 2;
        delta = Math.max(delta, Math.abs(updated - value));
        return updated;
      }),
    );
    r = next;
    if (delta < 1e-10) break;
  }
  return r.flat().every(Number.isFinite) ? r : null;
}

const EXPRESSION_GROUPS = {
  mouth_corners_up: ["mouthSmileLeft", "mouthSmileRight"],
  brows_raised: ["browInnerUp", "browOuterUpLeft", "browOuterUpRight"],
  brows_lowered: ["browDownLeft", "browDownRight"],
  jaw_open: ["jawOpen"],
};

// Visible movement coefficients for exactly one face; otherwise null.
export function expressionObservations(blendshapes, faceCount) {
  if (faceCount !== 1 || !blendshapes || blendshapes.length !== 1) return null;
  const scores = new Map(blendshapes[0].categories.map((c) => [c.categoryName, Number(c.score)]));
  const output = {};
  for (const [name, keys] of Object.entries(EXPRESSION_GROUPS)) {
    const values = keys.map((key) => scores.get(key));
    if (values.some((v) => v === undefined || !Number.isFinite(v) || v < 0 || v > 1)) return null;
    output[name] = Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 1e4) / 1e4;
  }
  return output;
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));

// Same result shape the backend used to return, in `width` x `height` pixel coordinates.
export async function detectFace(video, width, height) {
  const landmarker = await loadLandmarker();
  const result = landmarker.detectForVideo(video, performance.now());
  const faces = (result.faceLandmarks || []).map((points) => {
    const xs = points.map((p) => clamp01(p.x));
    const ys = points.map((p) => clamp01(p.y));
    return {
      x: Math.trunc(Math.min(...xs) * width),
      y: Math.trunc(Math.min(...ys) * height),
      width: Math.trunc((Math.max(...xs) - Math.min(...xs)) * width),
      height: Math.trunc((Math.max(...ys) - Math.min(...ys)) * height),
    };
  });
  const matrices = result.facialTransformationMatrixes || [];
  return {
    width,
    height,
    face_count: faces.length,
    faces,
    rotation: faces.length === 1 && matrices.length === 1 ? rotationFromTransform(matrices[0]) : null,
    expressions: expressionObservations(result.faceBlendshapes, faces.length),
  };
}
