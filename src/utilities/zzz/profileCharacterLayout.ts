import { createCanvas } from "@napi-rs/canvas";
import path from "node:path";
import { ANNOTATED_FACE_X } from "./profileCharacterFaceX.js";

export const FORMAL_ART_PLACEMENT = {
  x: -80,
  width: 1080,
  canvasWidth: 1000,
} as const;
export const FORMAL_FACE_THRESHOLDS = { left: 0.38, right: 0.62 } as const;
export interface FormalArtIdentity {
  kind: "local-m6" | "wiki" | "portrait";
  key: string;
}

/** Keys describe the actual loaded asset, including the Wiki painting stage. */
export function identifyFormalArt(
  source: string,
  kind: FormalArtIdentity["kind"],
): FormalArtIdentity {
  return {
    kind,
    key: /^https?:/.test(source)
      ? source
      : path
          .relative(path.resolve("src/assets"), path.resolve(source))
          .split(path.sep)
          .join("/"),
  };
}

const REVIEWED_FACE_X: Record<string, Record<string, number>> = {
  "1251": { "images/icons/mindscape/1251.png": 0.5 },
  "1121": { "images/icons/mindscape/1121.png": 0.42 },
  "1311": { "images/icons/mindscape/1311.png": 0.47 },
  "1421": { "images/icons/mindscape/1421.png": 0.7 },
  "1331": { "images/icons/mindscape/1331.png": 0.33 },
  "1061": { "images/icons/mindscape/1061.png": 0.43 },
  "1141": {
    "images/icons/mindscape/1141.png": 0.77,
    "images/zzz/wiki_paintings/28/2.png": 0.77,
  },
  "1181": {
    "images/icons/mindscape/1181.png": 0.7,
    "images/zzz/wiki_paintings/27/2.png": 0.7,
  },
  "1191": {
    "images/icons/mindscape/1191.png": 0.66,
    "images/zzz/wiki_paintings/29/2.png": 0.66,
  },
  "1221": { "images/zzz/wiki_paintings/529/2.png": 0.7 },
  "1261": { "images/zzz/wiki_paintings/368/2.png": 0.68 },
  "1381": {
    "images/icons/mindscape/1381.png": 0.72,
    "images/zzz/wiki_paintings/618/2.png": 0.72,
  },
  "1541": { "images/zzz/wiki_paintings/1072/2.png": 0.75 },
  "1051": { "images/zzz/wiki_paintings/909/2.png": 0.74 },
  "1481": { "images/zzz/wiki_paintings/932/2.png": 0.73 },
};

/**
 * Guess the main face's x (0–1) on art without a reviewed coordinate.
 * Anime skin is light, warm and low-saturation; a face is the skin next to
 * eyes/brows (dark or strongly saturated pixels), and sits higher than hands
 * and legs. Take the strongest column peak rather than the mean, so art with
 * several figures lands on one face instead of between them.
 */
export function estimateFaceXFromImage(image: any): number {
  const width = 240;
  const height = 100;
  const sample = createCanvas(width, height);
  const context = sample.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;
  const at = (x: number, y: number) => (y * width + x) * 4;
  const isSkin = (index: number) => {
    const red = pixels[index]!,
      green = pixels[index + 1]!,
      blue = pixels[index + 2]!;
    const maximum = Math.max(red, green, blue),
      minimum = Math.min(red, green, blue);
    const saturation = maximum ? (maximum - minimum) / maximum : 0;
    const luminance = (red + green + blue) / 3;
    return (
      red >= green &&
      green >= blue - 4 &&
      red - blue >= 12 &&
      red - blue <= 110 &&
      saturation > 0.06 &&
      saturation < 0.45 &&
      luminance > 150 &&
      luminance < 245
    );
  };
  const isEyeLike = (index: number) => {
    const maximum = Math.max(pixels[index]!, pixels[index + 1]!, pixels[index + 2]!);
    const minimum = Math.min(pixels[index]!, pixels[index + 1]!, pixels[index + 2]!);
    return maximum < 90 || (maximum > 120 && (maximum - minimum) / maximum > 0.55);
  };

  const columns = new Float64Array(width);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!isSkin(at(x, y))) continue;
      let nearEye = false;
      for (let dy = -3; dy <= 3 && !nearEye; dy += 1) {
        for (let dx = -3; dx <= 3; dx += 1) {
          const nx = x + dx,
            ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          if (isEyeLike(at(nx, ny))) {
            nearEye = true;
            break;
          }
        }
      }
      columns[x] += (1.5 - y / height) * (nearEye ? 3 : 0.3);
    }
  }

  const radius = 12;
  let best = 0;
  let bestX = width / 2;
  for (let x = 0; x < width; x += 1) {
    let score = 0;
    for (let k = -radius; k <= radius; k += 1) {
      const column = x + k;
      if (column >= 0 && column < width)
        score += columns[column]! * (1 - Math.abs(k) / (radius + 1));
    }
    if (score > best) {
      best = score;
      bestX = x;
    }
  }
  if (best < 4) return 0.5;
  return Math.max(0, Math.min(1, bestX / width));
}

/** Resolve source-image coordinates before choosing a side on the final canvas. */
export function resolveFormalCharacterLayout(
  character: { id?: unknown },
  image: any,
  art: FormalArtIdentity,
) {
  const reviewed =
    art.kind === "portrait"
      ? undefined
      : (REVIEWED_FACE_X[String(character.id)]?.[art.key] ??
        ANNOTATED_FACE_X[String(character.id)]?.[art.key]);
  const faceX = reviewed ?? estimateFaceXFromImage(image);
  return {
    ...layoutForFaceX(faceX),
    source: reviewed === undefined ? "alpha-heuristic" : "reviewed-asset",
    art,
  };
}

export function layoutForFaceX(faceX: number) {
  const normalizedX = Number.isFinite(faceX)
    ? Math.max(0, Math.min(1, faceX))
    : 0.5;
  const faceCanvasX =
    FORMAL_ART_PLACEMENT.x + normalizedX * FORMAL_ART_PLACEMENT.width;
  const canvasRatio = faceCanvasX / FORMAL_ART_PLACEMENT.canvasWidth;
  const faceSide =
    canvasRatio > FORMAL_FACE_THRESHOLDS.right
      ? "right"
      : canvasRatio < FORMAL_FACE_THRESHOLDS.left
        ? "left"
        : "center";
  const infoSide = faceSide === "right" ? "left" : "right";
  return {
    faceX: normalizedX,
    faceCanvasX,
    faceSide,
    infoSide,
    moduleX: infoSide === "left" ? 15 : 690,
  } as const;
}
