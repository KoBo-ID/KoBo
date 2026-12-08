export const HALF = 3.5;
export const CORE = 0.5;
export const SLAB_T = 0.25;
export const WALL_T = SLAB_T * 1.5;
export const CLEAR_W = HALF + CORE - WALL_T / 2;
export const CLEAR = CLEAR_W / 1.25;
export const FLOOR_H = CLEAR + SLAB_T;

export const HERO_ROOM = 4;

export const DOOR_X1 = CORE - WALL_T / 2;
export const DOOR_X0 = DOOR_X1 - 0.6;
export const DOOR_H = 2.05;

export const BACK_FACE = CORE + WALL_T / 2;
export const PART_FACE = CORE - WALL_T / 2;

export const ENTRY: [number, number] = [(DOOR_X0 + DOOR_X1) / 2, BACK_FACE + 0.4];
export const CORRIDOR: [number, number] = [(DOOR_X0 + DOOR_X1) / 2, BACK_FACE - 0.4];

const KEEP_OUT = { x0: DOOR_X0 - 0.2, x1: PART_FACE, z0: BACK_FACE, z1: BACK_FACE + 0.8 };
const AUTHORED_BOUNDS = { core: 0.375, half: 3.375, back: 0.45, part: 0.3 };
const RESIDENT_RADIUS = 0.25;
const NAV_GRID_STEP = 0.25;
const SEGMENT_SAMPLE_STEP = 0.06;
const ENTRY_PROXIMITY_THRESHOLD = 0.12;
const MIN_WANDER_ENTRY_DISTANCE = 0.6;
const UNVISITED_NODE = -2;
const BOUNDARY_EPSILON = 1e-6;
const OVERLAP_TOLERANCE = 0.02;
const MIN_WANDER_POINTS = 10;
const REBASE_SNAP_TOLERANCE = 0.01;

export type Kind =
  | 'bed'
  | 'nightstand'
  | 'wardrobe'
  | 'desk'
  | 'shelf'
  | 'plant'
  | 'dresser'
  | 'sofa';

export const FOOTPRINT: Record<Kind, [number, number]> = {
  bed: [1.0, 2.0],
  nightstand: [0.45, 0.45],
  wardrobe: [1.0, 0.6],
  desk: [1.1, 1.1],
  shelf: [0.9, 0.35],
  plant: [0.45, 0.45],
  dresser: [1.1, 0.5],
  sofa: [1.6, 0.8],
};

export interface Item {
  k: Kind;
  x: number;
  z: number;
  r: 0 | 90 | 180 | 270;
}

export interface Layout {
  items: Item[];
  rug: [number, number];
  art: number;
}

const createItem = (
  kind: Kind,
  itemX: number,
  itemZ: number,
  rotation: Item['r'] = 0,
): Item => ({
  k: kind,
  x: itemX,
  z: itemZ,
  r: rotation,
});

const AUTHORED: Layout[] = [
  {
    items: [
      createItem('bed', -2.8, 1.45),
      createItem('nightstand', -2.0, 0.675),
      createItem('wardrobe', -1.2, 0.75),
      createItem('desk', -0.25, 2.4, 270),
      createItem('plant', -2.0, 3.05),
    ],
    rug: [-1.4, 2.3],
    art: -2.8,
  },
  {
    items: [
      createItem('bed', -2.325, 2.7, 90),
      createItem('desk', -1.5, 1.0),
      createItem('wardrobe', -2.8, 0.75),
      createItem('shelf', 0.125, 2.2, 270),
    ],
    rug: [-0.9, 1.9],
    art: -1.5,
  },
  {
    items: [
      createItem('bed', -0.7, 2.7, 270),
      createItem('nightstand', 0.075, 1.9, 270),
      createItem('desk', -2.6, 1.0),
      createItem('wardrobe', -1.4, 0.75),
      createItem('sofa', -2.925, 2.5, 90),
    ],
    rug: [-1.6, 2.0],
    art: -2.6,
  },
  {
    items: [
      createItem('bed', -2.0, 1.45),
      createItem('nightstand', -1.15, 0.675),
      createItem('wardrobe', -3.025, 1.0, 90),
      createItem('desk', -0.25, 2.65, 270),
      createItem('plant', -2.6, 3.0),
    ],
    rug: [-1.2, 2.4],
    art: -2.0,
  },
  {
    items: [
      createItem('bed', -2.325, 1.0, 90),
      createItem('desk', -1.0, 2.775, 180),
      createItem('wardrobe', 0.0, 2.6, 270),
      createItem('plant', -3.0, 1.95),
    ],
    rug: [-1.8, 2.1],
    art: -1.0,
  },
  {
    items: [
      createItem('bed', -2.8, 1.45),
      createItem('desk', -1.5, 1.0),
      createItem('wardrobe', 0.0, 1.9, 270),
      createItem('sofa', -1.2, 2.925, 180),
      createItem('plant', -3.0, 3.0),
    ],
    rug: [-1.4, 2.0],
    art: -2.8,
  },
  {
    items: [
      createItem('bed', -0.7, 2.7, 270),
      createItem('desk', -2.775, 1.2, 90),
      createItem('wardrobe', -1.6, 0.75),
      createItem('plant', -3.1, 3.1),
    ],
    rug: [-1.6, 1.9],
    art: -1.6,
  },
  {
    items: [
      createItem('bed', -2.325, 2.775, 90),
      createItem('nightstand', -3.1, 1.95),
      createItem('desk', -0.25, 2.6, 270),
      createItem('wardrobe', -2.8, 0.75),
      createItem('dresser', -1.6, 0.7),
    ],
    rug: [-1.4, 1.7],
    art: -1.6,
  },
  {
    items: [
      createItem('bed', -2.8, 1.45),
      createItem('nightstand', -2.0, 0.675),
      createItem('shelf', -1.3, 0.625),
      createItem('desk', -1.6, 2.775, 180),
      createItem('plant', -3.0, 3.0),
    ],
    rug: [-1.4, 1.9],
    art: -2.8,
  },
  {
    items: [
      createItem('sofa', -0.1, 2.4, 270),
      createItem('bed', -2.8, 1.45),
      createItem('wardrobe', -1.75, 0.75),
      createItem('dresser', -1.5, 3.075, 180),
      createItem('plant', -3.0, 3.0),
    ],
    rug: [-1.4, 2.1],
    art: -2.8,
  },
  {
    items: [
      createItem('bed', -2.325, 2.1, 90),
      createItem('nightstand', -3.1, 3.05),
      createItem('desk', -2.7, 1.0),
      createItem('wardrobe', -1.4, 0.75),
      createItem('sofa', -0.5, 2.925, 180),
      createItem('plant', 0.0, 2.0),
    ],
    rug: [-0.9, 1.9],
    art: -2.7,
  },
  {
    items: [
      createItem('bed', -2.85, 1.5),
      createItem('shelf', 0.125, 2.2, 270),
      createItem('desk', -1.2, 2.8, 180),
      createItem('plant', -0.1, 3.1),
    ],
    rug: [-1.2, 2.0],
    art: -0.9,
  },
];

interface RemapCoordinateOptions {
  coordinate: number;
  sourceMin: number;
  sourceMax: number;
  targetMin: number;
  targetMax: number;
  halfExtent: number;
}

function remapCoordinate(options: RemapCoordinateOptions): number {
  const { coordinate, sourceMin, sourceMax, targetMin, targetMax, halfExtent } = options;

  if (coordinate - halfExtent <= sourceMin + REBASE_SNAP_TOLERANCE) {
    return targetMin + halfExtent;
  }
  if (coordinate + halfExtent >= sourceMax - REBASE_SNAP_TOLERANCE) {
    return targetMax - halfExtent;
  }

  const ratio = (coordinate - sourceMin) / (sourceMax - sourceMin);
  const projected = targetMin + ratio * (targetMax - targetMin);

  return Math.min(targetMax - halfExtent, Math.max(targetMin + halfExtent, projected));
}

function rebaseLayout(layout: Layout): Layout {
  const mapX = (coordX: number, halfExtent = 0) =>
    remapCoordinate({
      coordinate: coordX,
      sourceMin: -AUTHORED_BOUNDS.half,
      sourceMax: AUTHORED_BOUNDS.part,
      targetMin: -HALF,
      targetMax: PART_FACE,
      halfExtent,
    });
  const mapZ = (coordZ: number, halfExtent = 0) =>
    remapCoordinate({
      coordinate: coordZ,
      sourceMin: AUTHORED_BOUNDS.back,
      sourceMax: AUTHORED_BOUNDS.half,
      targetMin: BACK_FACE,
      targetMax: HALF,
      halfExtent,
    });

  return {
    items: layout.items.map((item) => {
      const bounds = footprint(item);

      return {
        ...item,
        x: mapX(item.x, (bounds.x1 - bounds.x0) / 2),
        z: mapZ(item.z, (bounds.z1 - bounds.z0) / 2),
      };
    }),
    rug: [mapX(layout.rug[0]), mapZ(layout.rug[1])],
    art: mapX(layout.art),
  };
}

export const LAYOUTS: Layout[] = AUTHORED.map(rebaseLayout);

export interface Box2 {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export function footprint(item: Item): Box2 {
  const [width, depth] = FOOTPRINT[item.k];
  const isSideways = item.r === 90 || item.r === 270;
  const extentX = isSideways ? depth : width;
  const extentZ = isSideways ? width : depth;
  const halfExtentX = extentX / 2;
  const halfExtentZ = extentZ / 2;

  return {
    x0: item.x - halfExtentX,
    x1: item.x + halfExtentX,
    z0: item.z - halfExtentZ,
    z1: item.z + halfExtentZ,
  };
}

function isBlocked(layout: Layout, posX: number, posZ: number): boolean {
  const isOutsideWalkableBounds =
    posX < -HALF + 0.3 ||
    posX > PART_FACE - 0.22 ||
    posZ < BACK_FACE + 0.22 ||
    posZ > HALF - 0.3;

  if (isOutsideWalkableBounds) {
    return true;
  }

  for (const item of layout.items) {
    const bounds = footprint(item);
    const overlapsItem =
      posX > bounds.x0 - RESIDENT_RADIUS &&
      posX < bounds.x1 + RESIDENT_RADIUS &&
      posZ > bounds.z0 - RESIDENT_RADIUS &&
      posZ < bounds.z1 + RESIDENT_RADIUS;

    if (overlapsItem) {
      return true;
    }
  }

  return false;
}

export function segmentClear(
  layout: Layout,
  start: [number, number],
  end: [number, number],
): boolean {
  const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
  const steps = Math.max(2, Math.ceil(length / SEGMENT_SAMPLE_STEP));

  for (let i = 0; i <= steps; i++) {
    const ratio = i / steps;
    const sampleX = start[0] + (end[0] - start[0]) * ratio;
    const sampleZ = start[1] + (end[1] - start[1]) * ratio;

    if (isBlocked(layout, sampleX, sampleZ)) {
      return false;
    }
  }

  return true;
}

export interface NavMesh {
  pts: [number, number][];
  wander: number[];
  route: (startIndex: number, endIndex: number) => [number, number][];
}

function collectWalkablePoints(layout: Layout): [number, number][] {
  const points: [number, number][] = [ENTRY];

  for (let gridX = -HALF + 0.3; gridX <= PART_FACE - 0.2; gridX += NAV_GRID_STEP) {
    for (let gridZ = BACK_FACE + 0.25; gridZ <= HALF - 0.3; gridZ += NAV_GRID_STEP) {
      const point: [number, number] = [
        Math.round(gridX * 1000) / 1000,
        Math.round(gridZ * 1000) / 1000,
      ];
      const distanceToEntry = Math.hypot(point[0] - ENTRY[0], point[1] - ENTRY[1]);

      if (distanceToEntry < ENTRY_PROXIMITY_THRESHOLD) {
        continue;
      }

      if (!isBlocked(layout, point[0], point[1])) {
        points.push(point);
      }
    }
  }

  return points;
}

function buildAdjacency(layout: Layout, points: [number, number][]): number[][] {
  const adjacency: number[][] = points.map(() => []);
  const maxLinkDistance = NAV_GRID_STEP * 1.5;

  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const distance = Math.hypot(points[i][0] - points[j][0], points[i][1] - points[j][1]);

      if (distance <= maxLinkDistance && segmentClear(layout, points[i], points[j])) {
        adjacency[i].push(j);
        adjacency[j].push(i);
      }
    }
  }

  return adjacency;
}

function findPreviousNodes(adjacency: number[][], startIndex: number): number[] {
  const previous = new Array<number>(adjacency.length).fill(UNVISITED_NODE);
  previous[startIndex] = -1;
  const queue = [startIndex];

  while (queue.length > 0) {
    const current = queue.shift();

    if (current === undefined) {
      break;
    }

    for (const neighbor of adjacency[current]) {
      if (previous[neighbor] === UNVISITED_NODE) {
        previous[neighbor] = current;
        queue.push(neighbor);
      }
    }
  }

  return previous;
}

function simplifyRoute(
  layout: Layout,
  points: [number, number][],
  chain: number[],
): [number, number][] {
  const waypoints: [number, number][] = [];
  let anchor = points[chain[0]];
  let index = 1;

  while (index < chain.length) {
    let farthest = index;

    while (
      farthest + 1 < chain.length &&
      segmentClear(layout, anchor, points[chain[farthest + 1]])
    ) {
      farthest += 1;
    }

    waypoints.push(points[chain[farthest]]);
    anchor = points[chain[farthest]];
    index = farthest + 1;
  }

  return waypoints;
}

export function buildNav(layout: Layout): NavMesh {
  const pts = collectWalkablePoints(layout);
  const adjacency = buildAdjacency(layout, pts);
  const fromDoor = findPreviousNodes(adjacency, 0);
  const pointIndices = pts.map((_, index) => index);
  const wander = pointIndices.filter((index) => {
    const distanceToEntry = Math.hypot(pts[index][0] - ENTRY[0], pts[index][1] - ENTRY[1]);
    const isReachable = index !== 0 && fromDoor[index] !== UNVISITED_NODE;

    return isReachable && distanceToEntry > MIN_WANDER_ENTRY_DISTANCE;
  });

  const route = (startIndex: number, endIndex: number): [number, number][] => {
    const previous = findPreviousNodes(adjacency, startIndex);

    if (previous[endIndex] === UNVISITED_NODE) {
      return [pts[endIndex]];
    }

    const chain: number[] = [];

    for (let cursor = endIndex; cursor !== -1; cursor = previous[cursor]) {
      chain.push(cursor);
    }

    chain.reverse();

    return simplifyRoute(layout, pts, chain);
  };

  return { pts, wander, route };
}

export function validate(layout: Layout, label: string): string[] {
  const errors: string[] = [];
  const boxes = layout.items.map(footprint);

  boxes.forEach((box, index) => {
    const kind = layout.items[index].k;
    const isOutsideRoom =
      box.x0 < -HALF - BOUNDARY_EPSILON ||
      box.x1 > PART_FACE + BOUNDARY_EPSILON ||
      box.z0 < BACK_FACE - BOUNDARY_EPSILON ||
      box.z1 > HALF + BOUNDARY_EPSILON;

    if (isOutsideRoom) {
      errors.push(`${label}: ${kind} outside room`);
    }

    const blocksDoor =
      box.x0 < KEEP_OUT.x1 &&
      box.x1 > KEEP_OUT.x0 &&
      box.z0 < KEEP_OUT.z1 &&
      box.z1 > KEEP_OUT.z0;

    if (blocksDoor) {
      errors.push(`${label}: ${kind} blocks the door`);
    }

    for (let j = index + 1; j < boxes.length; j++) {
      const other = boxes[j];
      const overlapsOther =
        box.x0 < other.x1 - OVERLAP_TOLERANCE &&
        box.x1 > other.x0 + OVERLAP_TOLERANCE &&
        box.z0 < other.z1 - OVERLAP_TOLERANCE &&
        box.z1 > other.z0 + OVERLAP_TOLERANCE;

      if (overlapsOther) {
        errors.push(`${label}: ${kind} overlaps ${layout.items[j].k}`);
      }
    }
  });

  const wanderCount = buildNav(layout).wander.length;

  if (wanderCount < MIN_WANDER_POINTS) {
    errors.push(`${label}: only ${wanderCount} wander points`);
  }

  return errors;
}
