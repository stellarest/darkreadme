/**
 * Small binary-image helpers for the region analysis: chessboard distance
 * transforms and connected-component labeling. Masks are one byte per pixel,
 * zero or non-zero.
 */

/**
 * For every pixel of the mask: chessboard distance to the nearest pixel
 * outside the mask, capped at `cap` (at most 255). Pixels outside the mask
 * get 0. The area beyond the image edge counts as inside the mask, so a shape
 * that runs off the image is not eroded from that side.
 */
export function depthInside(
  mask: Uint8Array,
  width: number,
  height: number,
  cap: number,
): Uint8Array {
  const d = new Uint8Array(mask.length);
  for (let i = 0; i < d.length; i++) d[i] = mask[i] ? cap : 0;
  // Forward pass: north-west, north, north-east, west.
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      let v = d[i] as number;
      if (v === 0) continue;
      if (x > 0) {
        const n = (d[i - 1] as number) + 1;
        if (n < v) v = n;
      }
      if (y > 0) {
        let n = (d[i - width] as number) + 1;
        if (n < v) v = n;
        if (x > 0) {
          n = (d[i - width - 1] as number) + 1;
          if (n < v) v = n;
        }
        if (x + 1 < width) {
          n = (d[i - width + 1] as number) + 1;
          if (n < v) v = n;
        }
      }
      d[i] = v;
    }
  }
  // Backward pass: south-east, south, south-west, east.
  for (let y = height - 1; y >= 0; y--) {
    const row = y * width;
    for (let x = width - 1; x >= 0; x--) {
      const i = row + x;
      let v = d[i] as number;
      if (v === 0) continue;
      if (x + 1 < width) {
        const n = (d[i + 1] as number) + 1;
        if (n < v) v = n;
      }
      if (y + 1 < height) {
        let n = (d[i + width] as number) + 1;
        if (n < v) v = n;
        if (x + 1 < width) {
          n = (d[i + width + 1] as number) + 1;
          if (n < v) v = n;
        }
        if (x > 0) {
          n = (d[i + width - 1] as number) + 1;
          if (n < v) v = n;
        }
      }
      d[i] = v;
    }
  }
  return d;
}

/**
 * For every pixel: chessboard distance to the nearest mask pixel, capped at
 * `cap`. Mask pixels get 0.
 */
export function distanceTo(
  mask: Uint8Array,
  width: number,
  height: number,
  cap: number,
): Uint8Array {
  const inverse = new Uint8Array(mask.length);
  let any = false;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) any = true;
    else inverse[i] = 1;
  }
  if (!any) return new Uint8Array(mask.length).fill(cap);
  // The distance to the mask is the depth inside its complement, except that
  // the area beyond the image edge must not count as a mask pixel: depthInside
  // already treats it as "inside", which is what is needed here.
  return depthInside(inverse, width, height, cap);
}

export interface Components {
  /** Label per pixel: 0 outside the mask, 1..count inside. */
  labels: Int32Array;
  count: number;
  /** Pixel count per label; index 0 is unused. */
  areas: Int32Array;
}

/** Label the connected components of a mask with 4- or 8-connectivity. */
export function labelComponents(
  mask: Uint8Array,
  width: number,
  height: number,
  connectivity: 4 | 8,
): Components {
  const labels = new Int32Array(mask.length);
  // Union-find over provisional labels.
  let parent = new Int32Array(1024);
  let next = 1;
  const find = (a: number): number => {
    let root = a;
    while ((parent[root] as number) !== root) root = parent[root] as number;
    while ((parent[a] as number) !== root) {
      const up = parent[a] as number;
      parent[a] = root;
      a = up;
    }
    return root;
  };
  const union = (a: number, b: number): number => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return ra;
    if (ra < rb) {
      parent[rb] = ra;
      return ra;
    }
    parent[ra] = rb;
    return rb;
  };
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      if (!mask[i]) continue;
      let label = 0;
      if (x > 0 && labels[i - 1]) label = labels[i - 1] as number;
      if (y > 0) {
        const up = labels[i - width] as number;
        if (up) label = label ? union(label, up) : up;
        if (connectivity === 8) {
          if (x > 0) {
            const nw = labels[i - width - 1] as number;
            if (nw) label = label ? union(label, nw) : nw;
          }
          if (x + 1 < width) {
            const ne = labels[i - width + 1] as number;
            if (ne) label = label ? union(label, ne) : ne;
          }
        }
      }
      if (!label) {
        if (next >= parent.length) {
          const grown = new Int32Array(parent.length * 2);
          grown.set(parent);
          parent = grown;
        }
        parent[next] = next;
        label = next++;
      }
      labels[i] = label;
    }
  }
  // Compact the roots to 1..count.
  const remap = new Int32Array(next);
  let count = 0;
  for (let l = 1; l < next; l++) {
    const root = find(l);
    if (!remap[root]) remap[root] = ++count;
    remap[l] = remap[root] as number;
  }
  const areas = new Int32Array(count + 1);
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i] as number;
    if (l) {
      const final = remap[l] as number;
      labels[i] = final;
      areas[final]!++;
    }
  }
  return { labels, count, areas };
}
