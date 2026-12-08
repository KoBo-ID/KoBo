import {
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  CapsuleGeometry,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  Material,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  SphereGeometry,
  Timer,
  Vector2,
  WebGLRenderer,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

import {
  BACK_FACE,
  CLEAR,
  CORE,
  CORRIDOR,
  DOOR_H,
  DOOR_X0,
  DOOR_X1,
  ENTRY,
  FLOOR_H,
  HALF,
  HERO_ROOM,
  LAYOUTS,
  PART_FACE,
  SLAB_T,
  WALL_T,
  buildNav,
  type Item,
  type Layout,
  type NavMesh,
} from './layouts';

const FLOOR_COUNT = 3;
const ROOMS_PER_FLOOR = 4;
const FOCUS_FLOOR = 1;
const DOOR_WIDTH = DOOR_X1 - DOOR_X0;
const DOOR_OPEN_RADIANS = 1.6;
const FLOOR_TURN_SECONDS = 1.0;
const DEG_TO_RAD = Math.PI / 180;
const DAY_CYCLE_SECONDS = 100;
const BASE_MOOD = 0.3;
const BASE_WARMTH = 0.4;
const CAMERA_DISTANCE = 22;
const CAMERA_AZIMUTH = -45 * DEG_TO_RAD;
const CAMERA_ELEVATION = 10 * DEG_TO_RAD;
const MAX_FRAME_DELTA_SECONDS = 0.05;
const DOOR_TRANSITION_SECONDS = 0.6;
const HOP_DURATION_SECONDS = 0.7;
const WASH_TEXTURE_SIZE = 128;

type Vec3 = [number, number, number];
type Phase = 'away' | 'callDoor' | 'walk' | 'pause' | 'waitDoorOut';
type AfterWalk = 'inside' | 'arrived' | 'toDoor' | 'out';

interface DoorState {
  pivot: Group;
  value: number;
  target: number;
}

interface Resident {
  group: Group;
  room: number;
  nav: NavMesh;
  door: DoorState;
  phase: Phase;
  afterWalk: AfterWalk;
  timer: number;
  speed: number;
  path: [number, number][];
  position: [number, number];
  node: number;
  stops: number;
  heading: number;
  stride: number;
  hop: number;
  roomIndex: number;
}

interface RoomLight {
  lamp: MeshLambertMaterial;
  screen: MeshLambertMaterial;
  wash: MeshBasicMaterial;
  warm: number;
  hover: number;
  pulse: number;
  resident: Resident | null;
}

interface FloorState {
  group: Group;
  residents: Resident[];
  doors: DoorState[];
  turnIn: number;
  turning: number;
  fromY: number;
}

const createHslColor = (hue: number, saturation: number, lightness: number) =>
  new Color().setHSL(hue / 360, saturation / 100, lightness / 100);

function easeInOutBack(progress: number): number {
  const overshoot = 1.1;
  const scaledOvershoot = overshoot * 1.525;

  if (progress < 0.5) {
    const doubled = 2 * progress;
    return (Math.pow(doubled, 2) * ((scaledOvershoot + 1) * doubled - scaledOvershoot)) / 2;
  }

  const shifted = 2 * progress - 2;

  return (Math.pow(shifted, 2) * ((scaledOvershoot + 1) * shifted + scaledOvershoot) + 2) / 2;
}

const easeInOutSine = (progress: number) => -(Math.cos(Math.PI * progress) - 1) / 2;

function createRng(seed: number): () => number {
  let state = seed;

  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function lerpAngle(fromAngle: number, toAngle: number, factor: number): number {
  let delta = ((toAngle - fromAngle + Math.PI) % (Math.PI * 2)) - Math.PI;

  if (delta < -Math.PI) {
    delta += Math.PI * 2;
  }

  return fromAngle + delta * factor;
}

function toFloorCoords(
  roomQuarter: number,
  localX: number,
  localZ: number,
): [number, number] {
  const angle = roomQuarter * (Math.PI / 2);

  return [
    localX * Math.cos(angle) + localZ * Math.sin(angle),
    -localX * Math.sin(angle) + localZ * Math.cos(angle),
  ];
}

const PALETTE = {
  floor: createHslColor(36, 48, 90),
  slabEdge: createHslColor(178, 30, 60),
  ceiling: createHslColor(36, 40, 95),
  wallTints: [
    createHslColor(38, 60, 93),
    createHslColor(22, 62, 91),
    createHslColor(46, 55, 91),
    createHslColor(176, 30, 92),
  ],
  partition: createHslColor(178, 28, 60),
  door: createHslColor(16, 72, 66),
  handle: createHslColor(40, 80, 70),
  wood: createHslColor(30, 48, 70),
  woodDark: createHslColor(28, 40, 52),
  mattress: createHslColor(40, 40, 97),
  pillow: createHslColor(0, 0, 100),
  blankets: [
    createHslColor(14, 76, 68),
    createHslColor(178, 38, 58),
    createHslColor(40, 85, 70),
    createHslColor(8, 60, 74),
  ],
  sofas: [
    createHslColor(180, 35, 56),
    createHslColor(14, 60, 68),
    createHslColor(40, 50, 70),
  ],
  rugs: [
    createHslColor(176, 32, 78),
    createHslColor(32, 50, 80),
    createHslColor(14, 50, 82),
    createHslColor(150, 28, 78),
  ],
  wardrobe: createHslColor(30, 42, 84),
  seam: createHslColor(30, 20, 70),
  chair: createHslColor(178, 32, 56),
  pot: createHslColor(14, 55, 68),
  leaf: createHslColor(150, 42, 56),
  leafTones: [
    createHslColor(150, 42, 56),
    createHslColor(133, 36, 48),
    createHslColor(163, 34, 62),
    createHslColor(108, 32, 52),
  ],
  potTones: [
    createHslColor(14, 55, 68),
    createHslColor(32, 50, 76),
    createHslColor(178, 25, 70),
    createHslColor(8, 40, 78),
  ],
  art: createHslColor(36, 30, 97),
  artInner: [
    createHslColor(178, 40, 62),
    createHslColor(14, 70, 70),
    createHslColor(40, 80, 70),
    createHslColor(190, 40, 70),
  ],
  books: [
    createHslColor(14, 62, 66),
    createHslColor(178, 38, 56),
    createHslColor(40, 75, 68),
    createHslColor(28, 30, 45),
  ],
  lamp: createHslColor(40, 100, 78),
  screen: createHslColor(190, 70, 84),
  tv: createHslColor(200, 25, 45),
  coreLight: createHslColor(45, 90, 86),
  bodies: [
    createHslColor(14, 82, 62),
    createHslColor(38, 90, 60),
    createHslColor(188, 52, 38),
  ],
  head: createHslColor(28, 62, 80),
  pack: createHslColor(190, 40, 30),
};

const DAY = {
  sun: createHslColor(38, 100, 95),
  sky: createHslColor(190, 50, 93),
  ground: createHslColor(178, 42, 52),
  sunIntensity: 2.5,
  hemiIntensity: 1.05,
  sunY: 9.5,
};

const DUSK = {
  sun: createHslColor(30, 100, 76),
  sky: createHslColor(24, 85, 88),
  ground: createHslColor(190, 44, 48),
  sunIntensity: 2.3,
  hemiIntensity: 0.9,
  sunY: 5.5,
};

function createWashTexture(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = WASH_TEXTURE_SIZE;
  canvas.height = WASH_TEXTURE_SIZE;
  const context = canvas.getContext('2d');

  if (!context) {
    throw new Error('Expected 2D canvas context for light wash texture, got null');
  }

  const halfSize = WASH_TEXTURE_SIZE / 2;
  const gradient = context.createRadialGradient(
    halfSize,
    halfSize,
    0,
    halfSize,
    halfSize,
    halfSize,
  );
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.4, 'rgba(255,255,255,0.45)');
  gradient.addColorStop(0.8, 'rgba(255,255,255,0.07)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, WASH_TEXTURE_SIZE, WASH_TEXTURE_SIZE);

  return new CanvasTexture(canvas);
}

const createLambertMaterial = (color: Color) => new MeshLambertMaterial({ color });

function createEmissiveMaterial(color: Color, intensity: number): MeshLambertMaterial {
  const material = createLambertMaterial(color);
  material.emissive = color.clone();
  material.emissiveIntensity = intensity;

  return material;
}

function createMaterials() {
  const materials = {
    wallTints: PALETTE.wallTints.map(createLambertMaterial),
    partition: createLambertMaterial(PALETTE.partition),
    door: createLambertMaterial(PALETTE.door),
    handle: createLambertMaterial(PALETTE.handle),
    wood: createLambertMaterial(PALETTE.wood),
    woodDark: createLambertMaterial(PALETTE.woodDark),
    mattress: createLambertMaterial(PALETTE.mattress),
    pillow: createLambertMaterial(PALETTE.pillow),
    blankets: PALETTE.blankets.map(createLambertMaterial),
    sofas: PALETTE.sofas.map(createLambertMaterial),
    rugs: PALETTE.rugs.map(createLambertMaterial),
    wardrobe: createLambertMaterial(PALETTE.wardrobe),
    seam: createLambertMaterial(PALETTE.seam),
    chair: createLambertMaterial(PALETTE.chair),
    pot: createLambertMaterial(PALETTE.pot),
    leaf: createLambertMaterial(PALETTE.leaf),
    leafTones: PALETTE.leafTones.map(createLambertMaterial),
    potTones: PALETTE.potTones.map(createLambertMaterial),
    art: createLambertMaterial(PALETTE.art),
    artInner: PALETTE.artInner.map(createLambertMaterial),
    books: PALETTE.books.map(createLambertMaterial),
    bodies: PALETTE.bodies.map((color) => createEmissiveMaterial(color, 0.16)),
    head: createEmissiveMaterial(PALETTE.head, 0.22),
    pack: createLambertMaterial(PALETTE.pack),
    tv: createEmissiveMaterial(PALETTE.tv, 0.2),
    coreLight: createEmissiveMaterial(PALETTE.coreLight, 0.8),
  };
  const slabEdge = createLambertMaterial(PALETTE.slabEdge);
  const slabMaterials = [
    slabEdge,
    slabEdge,
    createLambertMaterial(PALETTE.floor),
    createLambertMaterial(PALETTE.ceiling),
    slabEdge,
    slabEdge,
  ];

  return { materials, slabMaterials };
}

type BuildingMaterials = ReturnType<typeof createMaterials>['materials'];

function createRoomLights(): RoomLight[] {
  return Array.from({ length: FLOOR_COUNT * ROOMS_PER_FLOOR }, () => ({
    lamp: createEmissiveMaterial(PALETTE.lamp, 1),
    screen: createEmissiveMaterial(PALETTE.screen, 0.4),
    wash: new MeshBasicMaterial({
      map: createWashTexture(),
      color: createHslColor(34, 100, 64),
      transparent: true,
      depthWrite: false,
      opacity: 0,
    }),
    warm: BASE_WARMTH,
    hover: 0,
    pulse: 0,
    resident: null,
  }));
}

function createSceneTools() {
  const unitBox = new BoxGeometry(1, 1, 1);
  const unitSphere = new SphereGeometry(1, 20, 14);
  const bodyGeometry = new CapsuleGeometry(0.17, 0.75, 4, 14);
  const headGeometry = new SphereGeometry(0.19, 18, 14);
  const washGeometry = new PlaneGeometry(1, 1);
  const hitMaterial = new MeshBasicMaterial({ visible: false });
  const roundedBoxCache = new Map<string, BufferGeometry>();

  const getRoundedBox = (size: Vec3, radius = 0.04): BufferGeometry => {
    const [width, height, depth] = size;
    const key = `${width}|${height}|${depth}|${radius}`;
    const cached = roundedBoxCache.get(key);

    if (cached) {
      return cached;
    }

    const clampedRadius = Math.min(radius, Math.min(width, height, depth) * 0.45);
    const geometry = new RoundedBoxGeometry(width, height, depth, 2, clampedRadius);
    roundedBoxCache.set(key, geometry);

    return geometry;
  };

  const addMesh = (
    parent: Object3D,
    geometry: BufferGeometry,
    material: Material | Material[],
    position: Vec3,
  ) => {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(position[0], position[1], position[2]);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    parent.add(mesh);

    return mesh;
  };

  const addShadowMesh = (
    parent: Object3D,
    geometry: BufferGeometry,
    material: Material | Material[],
    position: Vec3,
  ) => {
    const mesh = addMesh(parent, geometry, material, position);
    mesh.castShadow = true;

    return mesh;
  };

  const addBlock = (
    parent: Object3D,
    material: Material | Material[],
    size: Vec3,
    position: Vec3,
  ) => {
    const mesh = addShadowMesh(parent, unitBox, material, position);
    mesh.scale.set(size[0], size[1], size[2]);

    return mesh;
  };

  const addSpoke = (parent: Object3D, rotationY: number) => {
    const spokeGroup = new Group();
    spokeGroup.rotation.y = rotationY;
    parent.add(spokeGroup);

    return spokeGroup;
  };

  const addEllipsoid = (
    parent: Object3D,
    material: Material,
    radii: Vec3,
    position: Vec3,
  ) => {
    const mesh = addShadowMesh(parent, unitSphere, material, position);
    mesh.scale.set(radii[0], radii[1], radii[2]);

    return mesh;
  };

  return {
    unitBox,
    bodyGeometry,
    headGeometry,
    washGeometry,
    hitMaterial,
    getRoundedBox,
    addMesh,
    addShadowMesh,
    addBlock,
    addSpoke,
    addEllipsoid,
  };
}

type SceneTools = ReturnType<typeof createSceneTools>;
type FurnitureBuilder = (group: Group, roomIndex: number) => void;

function buildPlant(
  tools: SceneTools,
  materials: BuildingMaterials,
  group: Group,
  roomIndex: number,
): void {
  const { getRoundedBox, addShadowMesh, addSpoke, addEllipsoid } = tools;
  const primaryLeaf = materials.leafTones[roomIndex % 4];
  const secondaryLeaf = materials.leafTones[(roomIndex + 2) % 4];
  const potMaterial = materials.potTones[(roomIndex + 1) % 4];
  const root = new Group();
  root.rotation.y = ((roomIndex * 47) % 360) * DEG_TO_RAD;
  root.scale.setScalar(0.92 + ((roomIndex * 13) % 7) / 42);
  group.add(root);

  const addTaperedPot = () => {
    addShadowMesh(root, getRoundedBox([0.3, 0.3, 0.3], 0.05), potMaterial, [0, 0.15, 0]);
    addShadowMesh(root, getRoundedBox([0.38, 0.08, 0.38], 0.03), potMaterial, [0, 0.33, 0]);
  };
  const addRoundPot = () => {
    addEllipsoid(root, potMaterial, [0.19, 0.17, 0.19], [0, 0.17, 0]);
    addShadowMesh(root, getRoundedBox([0.33, 0.06, 0.33], 0.025), potMaterial, [0, 0.32, 0]);
  };
  const addCylinderPot = () =>
    addShadowMesh(root, getRoundedBox([0.3, 0.38, 0.3], 0.13), potMaterial, [0, 0.19, 0]);

  switch (roomIndex % 6) {
    case 0: {
      addTaperedPot();
      for (let i = 0; i < 6; i++) {
        const bladeHeight = 0.46 + ((i * 5) % 4) * 0.14;
        const leafMaterial = i % 2 ? primaryLeaf : secondaryLeaf;
        const blade = addShadowMesh(
          addSpoke(root, i * 1.05),
          getRoundedBox([0.08, bladeHeight, 0.03], 0.013),
          leafMaterial,
          [0, 0.36 + bladeHeight / 2, 0.06],
        );
        blade.rotation.x = -0.13;
      }
      break;
    }
    case 1: {
      addCylinderPot();
      for (let i = 0; i < 3; i++) {
        const spokeGroup = addSpoke(root, i * 2.2);
        const stemHeight = 0.4 + i * 0.1;
        const stem = addShadowMesh(
          spokeGroup,
          getRoundedBox([0.035, stemHeight, 0.035], 0.014),
          secondaryLeaf,
          [0, 0.38 + stemHeight / 2, 0.03],
        );
        stem.rotation.x = -0.18;
        const leaf = addShadowMesh(
          spokeGroup,
          getRoundedBox([0.3, 0.025, 0.25], 0.1),
          primaryLeaf,
          [0, 0.38 + stemHeight, 0.13],
        );
        leaf.rotation.x = 0.26;
      }
      break;
    }
    case 2: {
      addRoundPot();
      const blobs: [number, number, number, number][] = [
        [0, 0.56, 0, 0.21],
        [0.13, 0.5, 0.07, 0.15],
        [-0.12, 0.54, -0.06, 0.14],
        [0.05, 0.72, -0.11, 0.13],
        [-0.07, 0.7, 0.1, 0.12],
        [0.01, 0.84, 0.01, 0.1],
      ];
      for (const [offsetX, offsetY, offsetZ, radius] of blobs) {
        const leafMaterial = offsetX + offsetZ > 0 ? primaryLeaf : secondaryLeaf;
        addEllipsoid(
          root,
          leafMaterial,
          [radius, radius * 0.84, radius],
          [offsetX, offsetY, offsetZ],
        );
      }
      break;
    }
    case 3: {
      addTaperedPot();
      const trunk = addShadowMesh(
        root,
        getRoundedBox([0.06, 0.5, 0.06], 0.022),
        secondaryLeaf,
        [0, 0.62, 0],
      );
      trunk.rotation.z = 0.05;
      for (let i = 0; i < 5; i++) {
        const frond = addShadowMesh(
          addSpoke(root, i * 1.257),
          getRoundedBox([0.13, 0.025, 0.36], 0.055),
          primaryLeaf,
          [0, 0.86, 0.17],
        );
        frond.rotation.x = 0.42;
      }
      break;
    }
    case 4: {
      addCylinderPot();
      addShadowMesh(root, getRoundedBox([0.17, 0.62, 0.17], 0.08), primaryLeaf, [0, 0.69, 0]);
      for (const side of [1, -1]) {
        addShadowMesh(
          root,
          getRoundedBox([0.19, 0.08, 0.08], 0.035),
          primaryLeaf,
          [side * 0.12, 0.66, 0],
        );
        addShadowMesh(
          root,
          getRoundedBox([0.085, 0.24, 0.085], 0.04),
          primaryLeaf,
          [side * 0.18, 0.8, 0],
        );
      }
      break;
    }
    default: {
      addRoundPot();
      addEllipsoid(root, primaryLeaf, [0.2, 0.14, 0.2], [0, 0.44, 0]);
      for (let i = 0; i < 4; i++) {
        const drape = addShadowMesh(
          addSpoke(root, i * 1.55),
          getRoundedBox([0.07, 0.3, 0.03], 0.014),
          secondaryLeaf,
          [0, 0.34, 0.16],
        );
        drape.rotation.x = 0.55;
      }
    }
  }
}

function createFurnitureKit(
  tools: SceneTools,
  materials: BuildingMaterials,
  lights: RoomLight[],
): Record<Item['k'], FurnitureBuilder> {
  const { getRoundedBox, addMesh, addShadowMesh, addSpoke, addEllipsoid } = tools;

  return {
    bed: (group, roomIndex) => {
      addShadowMesh(group, getRoundedBox([1.0, 0.3, 2.0], 0.07), materials.wood, [0, 0.15, 0]);
      addMesh(group, getRoundedBox([0.94, 0.2, 1.9], 0.07), materials.mattress, [0, 0.4, 0.03]);
      addMesh(
        group,
        getRoundedBox([0.98, 0.08, 1.2], 0.04),
        materials.blankets[roomIndex % 4],
        [0, 0.53, 0.38],
      );
      addMesh(group, getRoundedBox([0.6, 0.12, 0.32], 0.06), materials.pillow, [0, 0.56, -0.7]);
      addShadowMesh(
        group,
        getRoundedBox([1.0, 0.95, 0.08], 0.03),
        materials.woodDark,
        [0, 0.475, -0.96],
      );
    },
    nightstand: (group, roomIndex) => {
      addShadowMesh(group, getRoundedBox([0.45, 0.5, 0.45], 0.05), materials.wood, [0, 0.25, 0]);
      addMesh(group, getRoundedBox([0.08, 0.22, 0.08], 0.02), materials.woodDark, [0, 0.61, 0]);
      addMesh(group, getRoundedBox([0.26, 0.18, 0.26], 0.06), lights[roomIndex].lamp, [0, 0.81, 0]);
    },
    wardrobe: (group) => {
      addShadowMesh(
        group,
        getRoundedBox([1.0, 1.9, 0.6], 0.04),
        materials.wardrobe,
        [0, 0.95, 0],
      );
      addMesh(group, getRoundedBox([0.015, 1.75, 0.015], 0.005), materials.seam, [0, 0.95, 0.3]);
      addMesh(
        group,
        getRoundedBox([0.03, 0.16, 0.03], 0.01),
        materials.handle,
        [-0.07, 1.0, 0.31],
      );
      addMesh(
        group,
        getRoundedBox([0.03, 0.16, 0.03], 0.01),
        materials.handle,
        [0.07, 1.0, 0.31],
      );
    },
    desk: (group, roomIndex) => {
      addShadowMesh(
        group,
        getRoundedBox([1.1, 0.06, 0.55], 0.02),
        materials.wood,
        [0, 0.75, -0.275],
      );
      addMesh(
        group,
        getRoundedBox([0.05, 0.72, 0.5], 0.02),
        materials.woodDark,
        [-0.5, 0.36, -0.275],
      );
      addMesh(
        group,
        getRoundedBox([0.05, 0.72, 0.5], 0.02),
        materials.woodDark,
        [0.5, 0.36, -0.275],
      );
      addMesh(group, getRoundedBox([0.34, 0.02, 0.24], 0.008), materials.seam, [-0.1, 0.79, -0.28]);
      addMesh(
        group,
        getRoundedBox([0.34, 0.22, 0.015], 0.006),
        lights[roomIndex].screen,
        [-0.1, 0.91, -0.4],
      );
      addMesh(
        group,
        getRoundedBox([0.13, 0.12, 0.13], 0.025),
        materials.potTones[roomIndex % 4],
        [0.4, 0.84, -0.4],
      );
      if (roomIndex % 2) {
        addEllipsoid(
          group,
          materials.leafTones[roomIndex % 4],
          [0.1, 0.07, 0.1],
          [0.4, 0.95, -0.4],
        );
        addEllipsoid(
          group,
          materials.leafTones[(roomIndex + 2) % 4],
          [0.06, 0.05, 0.06],
          [0.43, 1.0, -0.37],
        );
      } else {
        for (let i = 0; i < 3; i++) {
          const blade = addShadowMesh(
            addSpoke(group, 0.4 + i * 2.1),
            getRoundedBox([0.045, 0.17, 0.025], 0.01),
            materials.leafTones[(roomIndex + i) % 4],
            [0.4, 0.98, -0.4],
          );
          blade.position.z = -0.4;
          blade.rotation.x = -0.12;
        }
      }
      addShadowMesh(
        group,
        getRoundedBox([0.45, 0.07, 0.45], 0.04),
        materials.chair,
        [0.0, 0.46, 0.25],
      );
      addShadowMesh(
        group,
        getRoundedBox([0.45, 0.42 + (roomIndex % 2) * 0.08, 0.06], 0.03),
        materials.chair,
        [0.0, 0.72, 0.47],
      );
      addMesh(
        group,
        getRoundedBox([0.08, 0.42, 0.08], 0.02),
        materials.woodDark,
        [0.0, 0.21, 0.25],
      );
    },
    shelf: (group, roomIndex) => {
      addMesh(group, getRoundedBox([0.04, 1.7, 0.35], 0.01), materials.wood, [-0.43, 0.85, 0]);
      addShadowMesh(group, getRoundedBox([0.04, 1.7, 0.35], 0.01), materials.wood, [0.43, 0.85, 0]);
      for (const shelfY of [0.04, 0.6, 1.15, 1.68]) {
        addMesh(group, getRoundedBox([0.9, 0.04, 0.35], 0.01), materials.wood, [0, shelfY, 0]);
      }
      const rowHeights = [0.06, 0.62, 1.17];
      for (let row = 0; row < 3; row++) {
        const bookY = rowHeights[row] + 0.12;
        const bookCount = 3 + ((roomIndex + row) % 3);
        for (let bookIndex = 0; bookIndex < bookCount; bookIndex++) {
          addMesh(
            group,
            getRoundedBox([0.08, 0.24, 0.24], 0.015),
            materials.books[(roomIndex + row + bookIndex) % 4],
            [-0.3 + bookIndex * 0.1, bookY, 0],
          );
        }
      }
    },
    plant: (group, roomIndex) => buildPlant(tools, materials, group, roomIndex),
    dresser: (group) => {
      addShadowMesh(group, getRoundedBox([1.1, 0.8, 0.5], 0.03), materials.wood, [0, 0.4, 0]);
      addMesh(group, getRoundedBox([1.0, 0.012, 0.01], 0.004), materials.seam, [0, 0.3, 0.25]);
      addMesh(group, getRoundedBox([1.0, 0.012, 0.01], 0.004), materials.seam, [0, 0.55, 0.25]);
      addMesh(group, getRoundedBox([0.12, 0.06, 0.12], 0.02), materials.woodDark, [0, 0.83, -0.1]);
      addShadowMesh(group, getRoundedBox([0.75, 0.44, 0.04], 0.015), materials.tv, [0, 1.08, -0.1]);
    },
    sofa: (group, roomIndex) => {
      const sofaMaterial = materials.sofas[roomIndex % 3];
      addShadowMesh(group, getRoundedBox([1.6, 0.42, 0.8], 0.06), sofaMaterial, [0, 0.21, 0]);
      addShadowMesh(group, getRoundedBox([1.6, 0.5, 0.2], 0.06), sofaMaterial, [0, 0.62, -0.3]);
      addMesh(group, getRoundedBox([0.18, 0.55, 0.8], 0.05), sofaMaterial, [-0.71, 0.3, 0]);
      addMesh(group, getRoundedBox([0.18, 0.55, 0.8], 0.05), sofaMaterial, [0.71, 0.3, 0]);
      addMesh(
        group,
        getRoundedBox([0.62, 0.12, 0.55], 0.05),
        materials.pillow,
        [-0.33, 0.48, 0.06],
      );
      addMesh(
        group,
        getRoundedBox([0.62, 0.12, 0.55], 0.05),
        materials.pillow,
        [0.33, 0.48, 0.06],
      );
    },
  };
}

interface BuildRoomOptions {
  floor: Group;
  quarter: number;
  layout: Layout;
  roomIndex: number;
  tools: SceneTools;
  materials: BuildingMaterials;
  lights: RoomLight[];
  furnitureKit: Record<Item['k'], FurnitureBuilder>;
  hitBoxes: Mesh[];
}

function buildRoom(options: BuildRoomOptions): DoorState {
  const { floor, quarter, layout, roomIndex, tools, materials, lights, furnitureKit, hitBoxes } =
    options;
  const { getRoundedBox, addMesh, addShadowMesh, addBlock, unitBox, washGeometry, hitMaterial } =
    tools;

  const room = new Group();
  room.rotation.y = quarter * (Math.PI / 2);
  floor.add(room);
  const wallMaterial = materials.wallTints[roomIndex % 4];

  const partitionStartZ = CORE + WALL_T / 2;
  addBlock(
    room,
    materials.partition,
    [WALL_T, CLEAR, HALF - partitionStartZ],
    [CORE, CLEAR / 2, (partitionStartZ + HALF) / 2],
  );

  const leftWallStartX = -CORE - WALL_T / 2;
  addBlock(
    room,
    wallMaterial,
    [DOOR_X0 - leftWallStartX, CLEAR, WALL_T],
    [(leftWallStartX + DOOR_X0) / 2, CLEAR / 2, CORE],
  );
  addBlock(
    room,
    wallMaterial,
    [DOOR_WIDTH, CLEAR - DOOR_H, WALL_T],
    [(DOOR_X0 + DOOR_X1) / 2, (DOOR_H + CLEAR) / 2, CORE],
  );

  const pivot = new Group();
  pivot.position.set(DOOR_X1, 0, CORE);
  room.add(pivot);
  addShadowMesh(
    pivot,
    getRoundedBox([DOOR_WIDTH - 0.03, DOOR_H - 0.015, 0.06], 0.02),
    materials.door,
    [-DOOR_WIDTH / 2, DOOR_H / 2, 0],
  );
  addMesh(
    pivot,
    getRoundedBox([0.04, 0.04, 0.11], 0.015),
    materials.handle,
    [-DOOR_WIDTH + 0.09, DOOR_H * 0.48, 0],
  );

  addMesh(
    room,
    getRoundedBox([1.4, 0.02, 1.0], 0.01),
    materials.rugs[(roomIndex + 1) % 4],
    [layout.rug[0], 0.01, layout.rug[1]],
  );
  addMesh(
    room,
    getRoundedBox([0.7, 0.5, 0.04], 0.015),
    materials.art,
    [layout.art, 1.95, BACK_FACE + 0.02],
  );
  addMesh(
    room,
    getRoundedBox([0.6, 0.4, 0.02], 0.008),
    materials.artInner[roomIndex % 4],
    [layout.art, 1.95, BACK_FACE + 0.045],
  );

  for (const item of layout.items) {
    const itemGroup = new Group();
    itemGroup.position.set(item.x, 0, item.z);
    itemGroup.rotation.y = item.r * DEG_TO_RAD;
    room.add(itemGroup);
    furnitureKit[item.k](itemGroup, roomIndex);
  }

  const wash = new Mesh(washGeometry, lights[roomIndex].wash);
  wash.scale.set(3.3, 2.5, 1);
  wash.position.set((-HALF + PART_FACE) / 2, CLEAR * 0.52, BACK_FACE + 0.015);
  wash.renderOrder = 2;
  room.add(wash);

  const hitBox = new Mesh(unitBox, hitMaterial);
  hitBox.scale.set(HALF + PART_FACE, CLEAR, HALF - BACK_FACE);
  hitBox.position.set((-HALF + PART_FACE) / 2, CLEAR / 2, (BACK_FACE + HALF) / 2);
  hitBox.userData.roomIndex = roomIndex;
  room.add(hitBox);
  hitBoxes.push(hitBox);

  return { pivot, value: 0, target: 0 };
}

function createLightingRig(scene: Scene, target: { x: number; y: number; z: number }) {
  const hemiLight = new HemisphereLight(DAY.sky, DAY.ground, DAY.hemiIntensity);
  scene.add(hemiLight);

  const coolFill = new DirectionalLight(createHslColor(186, 60, 78), 0.5);
  coolFill.position.set(target.x + 4, target.y + 3, target.z + 10);
  coolFill.target.position.set(target.x, target.y, target.z);
  scene.add(coolFill, coolFill.target);

  const sunLight = new DirectionalLight(DAY.sun, DAY.sunIntensity);
  sunLight.position.set(target.x - 6.5, target.y + DAY.sunY, target.z + 7.5);
  sunLight.target.position.set(target.x, target.y - 0.5, target.z - 0.8);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.bias = -0.0005;
  sunLight.shadow.normalBias = 0.05;
  sunLight.shadow.intensity = 0.78;
  const shadowCamera = sunLight.shadow.camera;
  shadowCamera.left = -5.5;
  shadowCamera.right = 5.5;
  shadowCamera.top = 5.5;
  shadowCamera.bottom = -5.5;
  shadowCamera.near = 0.5;
  shadowCamera.far = 40;
  scene.add(sunLight, sunLight.target);

  return { hemiLight, sunLight };
}

function placeResident(resident: Resident): void {
  const [floorX, floorZ] = toFloorCoords(
    resident.room,
    resident.position[0],
    resident.position[1],
  );
  const bobOffset =
    resident.phase === 'walk' ? Math.abs(Math.sin(resident.stride * 5.2)) * 0.035 : 0;
  const hopOffset = resident.hop >= 0 ? Math.sin(Math.PI * resident.hop) * 0.34 : 0;

  resident.group.position.set(floorX, bobOffset + hopOffset, floorZ);
  resident.group.rotation.y = resident.heading + resident.room * (Math.PI / 2);
}

function walkResidentTo(
  resident: Resident,
  path: [number, number][],
  afterWalk: AfterWalk,
): void {
  resident.path = path;
  resident.afterWalk = afterWalk;
  resident.phase = 'walk';
}

function pickNextStop(resident: Resident, nextRandom: () => number): number {
  const wanderNodes = resident.nav.wander;

  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = wanderNodes[Math.floor(nextRandom() * wanderNodes.length)];
    const candidatePoint = resident.nav.pts[candidate];
    const distance = Math.hypot(
      candidatePoint[0] - resident.position[0],
      candidatePoint[1] - resident.position[1],
    );

    if (candidate !== resident.node && distance > 0.9) {
      return candidate;
    }
  }

  return wanderNodes[Math.floor(nextRandom() * wanderNodes.length)];
}

function finishResidentWalk(
  resident: Resident,
  heroRoomIndex: number,
  nextRandom: () => number,
): void {
  switch (resident.afterWalk) {
    case 'inside':
      resident.door.target = 0;
      resident.node = 0;
      resident.stops = 2 + Math.floor(nextRandom() * 4);
      resident.phase = 'pause';
      resident.timer = 0.3 + nextRandom() * 1.2;
      break;
    case 'arrived':
      resident.phase = 'pause';
      resident.timer =
        nextRandom() < 0.25 ? 4 + nextRandom() * 5 : 0.6 + nextRandom() * 2.8;
      if (nextRandom() < 0.5) {
        resident.heading += (nextRandom() - 0.5) * Math.PI;
      }
      break;
    case 'toDoor':
      resident.door.target = 1;
      resident.phase = 'waitDoorOut';
      break;
    case 'out':
      resident.door.target = 0;
      resident.group.visible = false;
      resident.phase = 'away';
      resident.timer =
        resident.roomIndex === heroRoomIndex
          ? 0.8 + nextRandom() * 2
          : 2 + nextRandom() * 11;
      break;
  }
}

function stepResidentWalk(
  resident: Resident,
  deltaSeconds: number,
  heroRoomIndex: number,
  nextRandom: () => number,
): void {
  let remainingDistance = resident.speed * deltaSeconds;

  while (remainingDistance > 0 && resident.path.length > 0) {
    const [targetX, targetZ] = resident.path[0];
    const deltaX = targetX - resident.position[0];
    const deltaZ = targetZ - resident.position[1];
    const distance = Math.hypot(deltaX, deltaZ);

    if (distance > 1e-4) {
      resident.heading = lerpAngle(
        resident.heading,
        Math.atan2(deltaX, deltaZ),
        Math.min(1, deltaSeconds * 10),
      );
    }

    const distanceToEntry = Math.hypot(
      ENTRY[0] - resident.position[0],
      ENTRY[1] - resident.position[1],
    );

    if (resident.afterWalk === 'toDoor' && distanceToEntry < 1.1) {
      resident.door.target = 1;
    }

    if (distance <= remainingDistance) {
      resident.position = [targetX, targetZ];
      resident.path.shift();
      remainingDistance -= distance;
    } else {
      resident.position = [
        resident.position[0] + (deltaX / distance) * remainingDistance,
        resident.position[1] + (deltaZ / distance) * remainingDistance,
      ];
      resident.stride += remainingDistance;
      remainingDistance = 0;
    }
  }

  if (resident.path.length === 0) {
    finishResidentWalk(resident, heroRoomIndex, nextRandom);
  }
}

function stepResident(
  resident: Resident,
  deltaSeconds: number,
  heroRoomIndex: number,
  nextRandom: () => number,
): void {
  switch (resident.phase) {
    case 'away':
      resident.timer -= deltaSeconds;
      if (resident.timer <= 0) {
        resident.position = [CORRIDOR[0], CORRIDOR[1]];
        resident.heading = 0;
        resident.group.visible = true;
        resident.door.target = 1;
        resident.phase = 'callDoor';
      }
      break;
    case 'callDoor':
      if (resident.door.value > 0.9) {
        walkResidentTo(resident, [ENTRY], 'inside');
      }
      break;
    case 'waitDoorOut':
      if (resident.door.value > 0.9) {
        walkResidentTo(resident, [CORRIDOR], 'out');
      }
      break;
    case 'pause':
      resident.timer -= deltaSeconds;
      if (resident.timer <= 0) {
        if (resident.stops > 0 && resident.nav.wander.length > 0) {
          resident.stops -= 1;
          const nextNode = pickNextStop(resident, nextRandom);
          walkResidentTo(resident, resident.nav.route(resident.node, nextNode), 'arrived');
          resident.node = nextNode;
        } else {
          walkResidentTo(resident, resident.nav.route(resident.node, 0), 'toDoor');
          resident.node = 0;
        }
      }
      break;
    case 'walk':
      stepResidentWalk(resident, deltaSeconds, heroRoomIndex, nextRandom);
      break;
  }

  placeResident(resident);
}

function stepFloor(
  floorState: FloorState,
  deltaSeconds: number,
  heroRoomIndex: number,
  nextRandom: () => number,
): void {
  if (floorState.turning >= 0) {
    floorState.turning += deltaSeconds;
    const progress = Math.min(1, floorState.turning / FLOOR_TURN_SECONDS);
    floorState.group.rotation.y = floorState.fromY + (Math.PI / 2) * easeInOutBack(progress);

    if (progress >= 1) {
      floorState.group.rotation.y = floorState.fromY + Math.PI / 2;
      floorState.turning = -1;
      floorState.turnIn = 14 + nextRandom() * 14;
    }

    return;
  }

  floorState.turnIn -= deltaSeconds;

  if (floorState.turnIn <= 0) {
    floorState.fromY = floorState.group.rotation.y;
    floorState.turning = 0;
    return;
  }

  for (const door of floorState.doors) {
    const stepRate = deltaSeconds / DOOR_TRANSITION_SECONDS;
    door.value =
      door.target > door.value
        ? Math.min(door.target, door.value + stepRate)
        : Math.max(door.target, door.value - stepRate);
    door.pivot.rotation.y = DOOR_OPEN_RADIANS * easeInOutSine(door.value);
  }

  for (const resident of floorState.residents) {
    stepResident(resident, deltaSeconds, heroRoomIndex, nextRandom);
  }
}

function disposeScene(scene: Scene, renderer: WebGLRenderer, lights: RoomLight[]): void {
  const geometries = new Set<{ dispose(): void }>();
  const materials = new Set<Material>();

  scene.traverse((object) => {
    const mesh = object as Mesh;

    if (mesh.geometry) {
      geometries.add(mesh.geometry);
    }

    const materialEntry = mesh.material as Material | Material[] | undefined;

    if (Array.isArray(materialEntry)) {
      materialEntry.forEach((material) => materials.add(material));
    } else if (materialEntry) {
      materials.add(materialEntry);
    }
  });

  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => material.dispose());
  lights.forEach((light) => {
    light.wash.map?.dispose();
    light.wash.dispose();
  });
  scene.clear();
  renderer.dispose();
  renderer.forceContextLoss();
  renderer.domElement.remove();
}

export function start(host: HTMLElement, onFirstFrame?: () => void): () => void {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({
      antialias: true,
      powerPreference: 'low-power',
      alpha: true,
      failIfMajorPerformanceCaveat: true,
    });
  } catch {
    return () => {};
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  host.appendChild(renderer.domElement);

  const scene = new Scene();
  const camera = new PerspectiveCamera(22, 1, 0.1, 200);
  const nextRandom = createRng(Math.floor(Math.random() * 1e9));
  const tools = createSceneTools();
  const { materials, slabMaterials } = createMaterials();
  const lights = createRoomLights();
  const furnitureKit = createFurnitureKit(tools, materials, lights);
  const hitBoxes: Mesh[] = [];
  const floors: FloorState[] = [];

  for (let floorIndex = 0; floorIndex < FLOOR_COUNT; floorIndex++) {
    const floorGroup = new Group();
    floorGroup.position.y = floorIndex * FLOOR_H;
    scene.add(floorGroup);
    tools.addBlock(
      floorGroup,
      slabMaterials,
      [HALF * 2, SLAB_T, HALF * 2],
      [0, -SLAB_T / 2, 0],
    );
    tools.addMesh(
      floorGroup,
      tools.getRoundedBox([0.5, 0.04, 0.5], 0.015),
      materials.coreLight,
      [0, CLEAR - 0.03, 0],
    );

    const doors: DoorState[] = [];
    const residents: Resident[] = [];

    for (let quarter = 0; quarter < ROOMS_PER_FLOOR; quarter++) {
      const roomIndex = floorIndex * ROOMS_PER_FLOOR + quarter;
      const layout = LAYOUTS[roomIndex];
      const door = buildRoom({
        floor: floorGroup,
        quarter,
        layout,
        roomIndex,
        tools,
        materials,
        lights,
        furnitureKit,
        hitBoxes,
      });
      doors.push(door);

      const residentGroup = new Group();
      tools.addShadowMesh(
        residentGroup,
        tools.bodyGeometry,
        materials.bodies[(roomIndex + floorIndex) % 3],
        [0, 0.565, 0],
      );
      tools.addShadowMesh(residentGroup, tools.headGeometry, materials.head, [0, 1.3, 0]);
      tools.addShadowMesh(
        residentGroup,
        tools.getRoundedBox([0.26, 0.36, 0.13], 0.05),
        materials.pack,
        [0, 0.78, -0.2],
      );
      residentGroup.visible = false;
      floorGroup.add(residentGroup);

      const nav = buildNav(layout);
      const resident: Resident = {
        group: residentGroup,
        room: quarter,
        nav,
        door,
        phase: 'away',
        afterWalk: 'out',
        timer: nextRandom() * 9,
        speed: 0.55 + nextRandom() * 0.45,
        path: [],
        position: [CORRIDOR[0], CORRIDOR[1]],
        node: 0,
        stops: 0,
        heading: 0,
        stride: 0,
        hop: -1,
        roomIndex,
      };
      lights[roomIndex].resident = resident;

      const startsInside =
        (roomIndex === HERO_ROOM || nextRandom() < 0.45) && nav.wander.length > 0;

      if (startsInside) {
        resident.node = nav.wander[Math.floor(nextRandom() * nav.wander.length)];
        resident.position = [...nav.pts[resident.node]] as [number, number];
        resident.phase = 'pause';
        resident.timer = nextRandom() * 4;
        resident.stops = 1 + Math.floor(nextRandom() * 3);
        resident.heading = nextRandom() * Math.PI * 2;
        residentGroup.visible = true;
      }

      residents.push(resident);
    }

    floors.push({
      group: floorGroup,
      residents,
      doors,
      turnIn: 6 + nextRandom() * 18,
      turning: -1,
      fromY: 0,
    });
  }

  tools.addBlock(
    scene,
    slabMaterials,
    [HALF * 2, SLAB_T, HALF * 2],
    [0, FLOOR_COUNT * FLOOR_H - SLAB_T / 2, 0],
  );

  const target = { x: -(HALF - CORE) / 2, y: FOCUS_FLOOR * FLOOR_H + 1.3, z: (HALF + CORE) / 2 };
  const aimCamera = (azimuth: number, elevation: number) => {
    camera.position.set(
      target.x + CAMERA_DISTANCE * Math.sin(azimuth) * Math.cos(elevation),
      target.y + CAMERA_DISTANCE * Math.sin(elevation),
      target.z + CAMERA_DISTANCE * Math.cos(azimuth) * Math.cos(elevation),
    );
    camera.lookAt(target.x, target.y, target.z);
  };
  aimCamera(CAMERA_AZIMUTH, CAMERA_ELEVATION);

  const { hemiLight, sunLight } = createLightingRig(scene, target);
  const cameraSway = { x: 0, y: 0 };
  let heroRoomIndex = HERO_ROOM;

  const handleResize = () => {
    const width = host.clientWidth || 1;
    const height = host.clientHeight || width;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  handleResize();
  const resizeObserver = new ResizeObserver(handleResize);
  resizeObserver.observe(host);

  let isOnScreen = true;
  const intersectionObserver = new IntersectionObserver((entries) => {
    isOnScreen = entries[entries.length - 1].isIntersecting;
  });
  intersectionObserver.observe(host);

  let isTabVisible = document.visibilityState !== 'hidden';
  const handleVisibilityChange = () => {
    isTabVisible = document.visibilityState !== 'hidden';
  };
  document.addEventListener('visibilitychange', handleVisibilityChange);

  let isFrozen = false;
  const reducedMotionQuery = matchMedia('(prefers-reduced-motion: reduce)');
  const handleMotionChange = () => {
    if (reducedMotionQuery.matches) {
      isFrozen = true;
    }
  };
  reducedMotionQuery.addEventListener('change', handleMotionChange);

  const raycaster = new Raycaster();
  const pointerNdc = new Vector2();
  const pointer = { x: 0, y: 0, hasMoved: false, isInsideWindow: false };
  const targetSway = { x: 0, y: 0 };
  let hoveredRoomIndex = -1;

  const pickRoom = (clientX: number, clientY: number) => {
    const bounds = host.getBoundingClientRect();
    const isOutsideBounds =
      clientX < bounds.left ||
      clientX > bounds.right ||
      clientY < bounds.top ||
      clientY > bounds.bottom;

    if (isOutsideBounds) {
      return -1;
    }

    pointerNdc.set(
      ((clientX - bounds.left) / bounds.width) * 2 - 1,
      -(((clientY - bounds.top) / bounds.height) * 2 - 1),
    );
    raycaster.setFromCamera(pointerNdc, camera);
    const hit = raycaster.intersectObjects(hitBoxes, false)[0];

    return hit ? (hit.object.userData.roomIndex as number) : -1;
  };

  const handlePointerMove = (event: PointerEvent) => {
    if (event.pointerType === 'touch') {
      return;
    }

    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.hasMoved = true;
    pointer.isInsideWindow = true;
  };

  const handlePointerLeave = () => {
    pointer.isInsideWindow = false;
    pointer.hasMoved = true;
  };

  const handleClick = (event: MouseEvent) => {
    const roomIndex = pickRoom(event.clientX, event.clientY);

    if (roomIndex < 0) {
      return;
    }

    const roomLight = lights[roomIndex];
    roomLight.pulse = 1;
    const resident = roomLight.resident;

    if (!resident) {
      return;
    }

    if (resident.phase === 'away') {
      resident.timer = 0;
    } else if (resident.phase === 'pause' && resident.hop < 0) {
      resident.hop = 0;
    }
  };

  window.addEventListener('pointermove', handlePointerMove, { passive: true });
  document.documentElement.addEventListener('pointerleave', handlePointerLeave, { passive: true });
  host.addEventListener('click', handleClick);

  for (const floorState of floors) {
    for (const resident of floorState.residents) {
      placeResident(resident);
    }
  }

  const timer = new Timer();
  let elapsedSeconds = 0;
  const mixedWashColor = new Color();
  const warmColor = new Color();
  let animationFrameId = 0;
  let isFirstFrame = true;
  let isStopped = false;

  const renderFrame = (timestamp: number) => {
    if (isStopped) {
      return;
    }

    animationFrameId = requestAnimationFrame(renderFrame);
    timer.update(timestamp);

    if (isFrozen || !isOnScreen || !isTabVisible) {
      return;
    }

    const deltaSeconds = Math.min(timer.getDelta(), MAX_FRAME_DELTA_SECONDS);
    elapsedSeconds += deltaSeconds;

    for (const floorState of floors) {
      stepFloor(floorState, deltaSeconds, heroRoomIndex, nextRandom);
    }

    if (pointer.hasMoved) {
      pointer.hasMoved = false;
      hoveredRoomIndex = pointer.isInsideWindow ? pickRoom(pointer.x, pointer.y) : -1;
      host.style.cursor = hoveredRoomIndex >= 0 ? 'pointer' : '';
      const hostRect = host.getBoundingClientRect();
      const halfViewportWidth = Math.max(1, window.innerWidth / 2);
      const edgeBlend = Math.max(0, Math.min(1, (pointer.x - (hostRect.left - 160)) / 160));
      const gain = pointer.isInsideWindow ? edgeBlend * edgeBlend * (3 - 2 * edgeBlend) : 0;
      const offsetX = (pointer.x - (hostRect.left + hostRect.width / 2)) / halfViewportWidth;
      const offsetY =
        (pointer.y - (hostRect.top + hostRect.height / 2)) / (window.innerHeight / 2);
      targetSway.x = Math.max(-1, Math.min(1, offsetX)) * gain;
      targetSway.y = Math.max(-1, Math.min(1, offsetY)) * gain;
    }

    const swayEase = 1 - Math.exp(-deltaSeconds * 3);
    cameraSway.x += (targetSway.x - cameraSway.x) * swayEase;
    cameraSway.y += (targetSway.y - cameraSway.y) * swayEase;
    aimCamera(
      CAMERA_AZIMUTH + (cameraSway.x * 3.5 + Math.sin(elapsedSeconds * 0.21) * 1.1) * DEG_TO_RAD,
      CAMERA_ELEVATION +
        (-cameraSway.y * 1.8 + Math.sin(elapsedSeconds * 0.17) * 0.5) * DEG_TO_RAD,
    );

    const quarterTurns = Math.round(floors[FOCUS_FLOOR].group.rotation.y / (Math.PI / 2));
    const frontQuarter = (4 - (quarterTurns % 4) + 4) % 4;
    const currentHeroRoom = FOCUS_FLOOR * ROOMS_PER_FLOOR + frontQuarter;

    if (currentHeroRoom !== heroRoomIndex) {
      heroRoomIndex = currentHeroRoom;
      const heroResident = lights[heroRoomIndex].resident;

      if (heroResident && heroResident.phase === 'away') {
        heroResident.timer = Math.min(heroResident.timer, 1.2);
      }
    }

    const dayWave = 0.5 - 0.5 * Math.cos((elapsedSeconds / DAY_CYCLE_SECONDS) * Math.PI * 2);
    const mood = BASE_MOOD + (1 - BASE_MOOD) * dayWave;
    sunLight.color.copy(DAY.sun).lerp(DUSK.sun, mood);
    sunLight.intensity = DAY.sunIntensity + (DUSK.sunIntensity - DAY.sunIntensity) * mood;
    sunLight.position.set(
      target.x - 6.5 + cameraSway.x * 1.6,
      target.y + DAY.sunY + (DUSK.sunY - DAY.sunY) * mood,
      target.z + 7.5,
    );
    hemiLight.color.copy(DAY.sky).lerp(DUSK.sky, mood);
    hemiLight.groundColor.copy(DAY.ground).lerp(DUSK.ground, mood);
    hemiLight.intensity = DAY.hemiIntensity + (DUSK.hemiIntensity - DAY.hemiIntensity) * mood;

    const warmthEase = 1 - Math.exp(-deltaSeconds * 3);
    lights.forEach((roomLight, roomIndex) => {
      const resident = roomLight.resident;
      const isResidentHome =
        resident && resident.group.visible && resident.phase !== 'callDoor' ? 1 : 0;
      const hoverTarget = hoveredRoomIndex === roomIndex ? 1 : 0;
      roomLight.hover += (hoverTarget - roomLight.hover) * (1 - Math.exp(-deltaSeconds * 6));
      roomLight.pulse *= Math.exp(-deltaSeconds * 1.4);
      const isLightAwake = elapsedSeconds > 0.8 + roomIndex * 0.1;
      const heroBoost = roomIndex === heroRoomIndex ? 0.18 : 0;
      const targetWarmth =
        BASE_WARMTH +
        0.38 * isResidentHome +
        0.35 * roomLight.hover +
        0.4 * roomLight.pulse +
        heroBoost +
        0.2 * mood;
      const effectiveWarmth = isLightAwake ? targetWarmth : BASE_WARMTH;
      roomLight.warm += (effectiveWarmth - roomLight.warm) * warmthEase;
      roomLight.lamp.emissiveIntensity = 0.45 + 1.7 * roomLight.warm;
      roomLight.screen.emissiveIntensity = 0.2 + 0.6 * roomLight.warm;
      roomLight.wash.opacity = Math.min(0.55, 0.05 + 0.4 * roomLight.warm);

      if (resident && resident.hop >= 0) {
        resident.hop += deltaSeconds / HOP_DURATION_SECONDS;

        if (resident.hop >= 1) {
          resident.hop = -1;
        }

        placeResident(resident);
      }
    });

    warmColor.setHSL((34 - 6 * mood) / 360, 1, 0.64);
    mixedWashColor.copy(warmColor);

    for (const roomLight of lights) {
      roomLight.wash.color.copy(mixedWashColor);
    }

    renderer.render(scene, camera);

    if (isFirstFrame) {
      isFirstFrame = false;
      onFirstFrame?.();
    }
  };

  animationFrameId = requestAnimationFrame(renderFrame);

  return () => {
    if (isStopped) {
      return;
    }

    isStopped = true;
    cancelAnimationFrame(animationFrameId);
    resizeObserver.disconnect();
    intersectionObserver.disconnect();
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    reducedMotionQuery.removeEventListener('change', handleMotionChange);
    window.removeEventListener('pointermove', handlePointerMove);
    document.documentElement.removeEventListener('pointerleave', handlePointerLeave);
    host.removeEventListener('click', handleClick);
    host.style.cursor = '';
    disposeScene(scene, renderer, lights);
  };
}
