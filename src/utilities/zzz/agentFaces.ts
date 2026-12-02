/**
 * Face box per agent cutout (data/zzz-cutouts/<id>.png, i.e. nanoka's M6
 * mindscape trimmed to its figures): [centre x, centre y, height], each as a
 * fraction of the cutout's width / height. The face runs from the hairline to
 * the chin; for art with several figures it is the agent's own face.
 *
 * Measured by eye on the cutouts drawn over a labelled grid, then checked on
 * an overview sheet of every agent at the record card's slab size.
 */
export type FaceBox = readonly [x: number, y: number, h: number];

export const AGENT_FACES: Record<string, FaceBox> = {
  "1091": [0.58, 0.46, 0.3],
  "1341": [0.52, 0.6, 0.42],
  "1411": [0.63, 0.6, 0.26],
  "1431": [0.335, 0.37, 0.24],
  "1481": [0.58, 0.28, 0.28],
  "1491": [0.43, 0.28, 0.26],
  "1511": [0.42, 0.32, 0.26],
  "1561": [0.365, 0.2, 0.22],
  "1581": [0.54, 0.25, 0.22],
  "1641": [0.27, 0.5, 0.3],
};
