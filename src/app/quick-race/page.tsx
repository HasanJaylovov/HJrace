"use client";

import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import * as THREE from "three";
import { createGltfLoader } from "@/lib/render/gltf-loader";

type DriveInput = { throttle: boolean; brake: boolean; left: boolean; right: boolean };
type Quality = "low" | "medium" | "high";
type CarPresetId = "byd-song-plus" | "cobalt" | "damas" | "onix" | "tracker";
type CarPreset = {
  id: CarPresetId;
  name: string;
  color: number;
  hex: string;
  detail: string;
  modelUrl: string;
  targetLength: number;
  forwardRotation?: number;
};
const CAR_PRESETS: CarPreset[] = [
  { id: "byd-song-plus", name: "BYD SONG PLUS", color: 0x263d54, hex: "#263d54", detail: "Electric SUV · 4.75 m", modelUrl: "/models/uzbek-cars/byd_song_plus.glb", targetLength: 4.75 },
  { id: "cobalt", name: "CHEVROLET COBALT", color: 0x7f8790, hex: "#7f8790", detail: "Sedan · 4.48 m", modelUrl: "/models/uzbek-cars/chevrolet_cobalt_ltz.glb", targetLength: 4.48, forwardRotation: Math.PI },
  { id: "damas", name: "CHEVROLET DAMAS", color: 0xe8e8e8, hex: "#e8e8e8", detail: "Van · 3.8 m", modelUrl: "/models/uzbek-cars/chevrolet_damas.glb", targetLength: 3.8 },
  { id: "onix", name: "CHEVROLET ONIX", color: 0x9b2731, hex: "#9b2731", detail: "Hatchback · 4.16 m", modelUrl: "/models/uzbek-cars/chevrolet_onix.glb", targetLength: 4.16, forwardRotation: Math.PI },
  { id: "tracker", name: "CHEVROLET TRACKER", color: 0x344c43, hex: "#344c43", detail: "SUV · 4.27 m", modelUrl: "/models/uzbek-cars/chevrolet_tracker_2.glb", targetLength: 4.27 },
];

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const formatTime = (seconds: number) => {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
};

function makeCar(paintColor = 0xcaff00): THREE.Group {
  const car = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: paintColor, metalness: 0.78, roughness: 0.22 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x10151b, metalness: 0.35, roughness: 0.62 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x102b3b, metalness: 0.25, roughness: 0.12, transparent: true, opacity: 0.88, clearcoat: 1 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0x9da8b0, metalness: 0.9, roughness: 0.2 });
  const headlamp = new THREE.MeshStandardMaterial({ color: 0xeaf6ff, emissive: 0x9bcfff, emissiveIntensity: 2.2 });
  const tailLamp = new THREE.MeshStandardMaterial({ color: 0x8e1018, emissive: 0xff1828, emissiveIntensity: 1.5 });

  // Sculpted one-piece road-car shell: front is +Z, roof and bonnet have a real silhouette.
  const shellShape = new THREE.Shape();
  shellShape.moveTo(-0.78, 0.48);
  shellShape.lineTo(-0.98, 0.56);
  shellShape.lineTo(-1.02, 0.88);
  shellShape.quadraticCurveTo(-0.98, 1.02, -0.78, 1.04);
  shellShape.lineTo(0.78, 1.04);
  shellShape.quadraticCurveTo(0.98, 1.02, 1.02, 0.88);
  shellShape.lineTo(0.98, 0.56);
  shellShape.lineTo(0.78, 0.48);
  shellShape.lineTo(-0.78, 0.48);
  const shell = new THREE.Mesh(new THREE.ExtrudeGeometry(shellShape, {
    depth: 4.55, bevelEnabled: true, bevelSegments: 3, steps: 1, bevelSize: 0.075, bevelThickness: 0.07,
  }), paint);
  shell.position.z = -2.275;
  shell.castShadow = true;
  shell.receiveShadow = true;
  car.add(shell);

  // Bonnet, boot and lower bumpers create distinct planes instead of a single box.
  const bonnet = new THREE.Mesh(new THREE.BoxGeometry(1.82, 0.1, 1.05), paint);
  bonnet.position.set(0, 1.075, 1.48);
  car.add(bonnet);
  const boot = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.09, 0.72), paint);
  boot.position.set(0, 1.075, -1.82);
  car.add(boot);
  const frontBumper = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.2, 0.22), dark);
  frontBumper.position.set(0, 0.56, 2.25);
  car.add(frontBumper);
  const rearBumper = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.18, 0.2), dark);
  rearBumper.position.set(0, 0.57, -2.27);
  car.add(rearBumper);

  // Tapered cabin with separate panoramic glazing.
  const cabinShape = new THREE.Shape();
  cabinShape.moveTo(-0.73, 1.02);
  cabinShape.lineTo(-0.59, 1.63);
  cabinShape.quadraticCurveTo(-0.52, 1.77, -0.34, 1.78);
  cabinShape.lineTo(0.34, 1.78);
  cabinShape.quadraticCurveTo(0.52, 1.77, 0.59, 1.63);
  cabinShape.lineTo(0.73, 1.02);
  cabinShape.lineTo(-0.73, 1.02);
  const cabin = new THREE.Mesh(new THREE.ExtrudeGeometry(cabinShape, {
    depth: 2.05, bevelEnabled: true, bevelSegments: 2, steps: 1, bevelSize: 0.035, bevelThickness: 0.035,
  }), glass);
  cabin.position.z = -1.05;
  cabin.castShadow = true;
  car.add(cabin);

  // Side window pillars and trim.
  for (const side of [-1, 1]) {
    const sill = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.48, 1.72), dark);
    sill.position.set(side * 0.755, 1.39, -0.05);
    car.add(sill);
    const mirrorStem = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.08, 0.2), dark);
    mirrorStem.position.set(side * 0.91, 1.32, 0.83);
    car.add(mirrorStem);
    const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.15, 0.24), paint);
    mirror.position.set(side * 1.0, 1.39, 0.82);
    car.add(mirror);
    const sideSkirt = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 2.7), dark);
    sideSkirt.position.set(side * 0.97, 0.48, -0.05);
    car.add(sideSkirt);
  }

  // Front grille, intake and slim LED lamps.
  const grille = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.2, 0.045), dark);
  grille.position.set(0, 0.76, 2.29);
  car.add(grille);
  for (const x of [-0.67, 0.67]) {
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.14, 0.075), headlamp);
    lamp.position.set(x, 0.94, 2.25);
    car.add(lamp);
    const fog = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.07, 0.06), headlamp);
    fog.position.set(x * 1.23, 0.62, 2.25);
    car.add(fog);
    const rear = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.13, 0.07), tailLamp);
    rear.position.set(x, 0.91, -2.28);
    car.add(rear);
  }

  // Four rubber tyres, alloy rims, hubs and subtle wheel-arch lips.
  for (const x of [-1.0, 1.0]) {
    for (const z of [-1.42, 1.42]) {
      const tyre = new THREE.Mesh(new THREE.CylinderGeometry(0.43, 0.43, 0.27, 24), new THREE.MeshStandardMaterial({ color: 0x07090c, roughness: 0.96 }));
      tyre.rotation.z = Math.PI / 2;
      tyre.position.set(x, 0.48, z);
      tyre.castShadow = true;
      car.add(tyre);
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.245, 0.245, 0.285, 20), chrome);
      rim.rotation.z = Math.PI / 2;
      rim.position.set(x * 1.015, 0.48, z);
      car.add(rim);
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.3, 16), dark);
      hub.rotation.z = Math.PI / 2;
      hub.position.set(x * 1.02, 0.48, z);
      car.add(hub);
      const arch = new THREE.Mesh(new THREE.TorusGeometry(0.49, 0.045, 8, 28, Math.PI), dark);
      arch.rotation.set(Math.PI / 2, 0, Math.PI);
      arch.position.set(x * 0.88, 0.48, z);
      car.add(arch);
    }
  }

  // Exhaust tips and a restrained rear diffuser.
  for (const x of [-0.62, 0.62]) {
    const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.16, 12), chrome);
    exhaust.rotation.x = Math.PI / 2;
    exhaust.position.set(x, 0.48, -2.34);
    car.add(exhaust);
  }
  const diffuser = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.12, 0.3), dark);
  diffuser.position.set(0, 0.42, -2.2);
  car.add(diffuser);
  return car;
}
function makeCockpitInterior(driverSide: -1 | 1): THREE.Group {
  const interior = new THREE.Group();
  const softBlack = new THREE.MeshStandardMaterial({ color: 0x111820, roughness: 0.82 });
  const leather = new THREE.MeshStandardMaterial({ color: 0x171b20, roughness: 0.92 });
  const trim = new THREE.MeshStandardMaterial({ color: 0x46515b, metalness: 0.65, roughness: 0.38 });
  const display = new THREE.MeshStandardMaterial({ color: 0x07131b, emissive: 0x123c50, emissiveIntensity: 0.65, roughness: 0.3 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x080a0c, roughness: 0.95 });

  // Dashboard and instrument binnacle sit below the windscreen, facing the driver.
  const dashboard = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.22, 0.48), softBlack);
  dashboard.position.set(0, 0.91, 1.28);
  interior.add(dashboard);
  const dashTop = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.045, 0.4), leather);
  dashTop.position.set(0, 1.045, 1.22);
  interior.add(dashTop);
  const centerScreen = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.19, 0.035), display);
  centerScreen.position.set(0.16, 1.12, 1.02);
  interior.add(centerScreen);
  const instrumentPanel = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.18, 0.08), softBlack);
  instrumentPanel.position.set(driverSide * 0.39, 1.19, 1.05);
  interior.add(instrumentPanel);
  const gauge = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.105, 0.018), display);
  gauge.position.set(driverSide * 0.39, 1.2, 1.005);
  interior.add(gauge);

  // Left-hand-drive steering wheel, hub, spokes and steering column.
  const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.026, 10, 32), rubber);
  // Left-hand-drive layout: steering wheel and instrument cluster are on the driver's left.
  wheel.position.set(driverSide * 0.46, 1.105, 0.91);
  interior.add(wheel);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.065, 16), trim);
  hub.rotation.x = Math.PI / 2;
  hub.position.set(driverSide * 0.46, 1.105, 0.91);
  interior.add(hub);
  for (const angle of [0, Math.PI * 0.66, Math.PI * 1.34]) {
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.17, 0.025), trim);
    spoke.position.set(driverSide * (0.46 + Math.sin(angle) * 0.085), 1.105 + Math.cos(angle) * 0.085, 0.91);
    spoke.rotation.z = -angle;
    interior.add(spoke);
  }
  const column = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.06, 0.34, 12), softBlack);
  column.rotation.x = Math.PI / 2;
  column.position.set(driverSide * 0.46, 1.08, 1.08);
  interior.add(column);

  // Front seats, headrests and centre console complete the cabin silhouette.
  for (const x of [-0.43, 0.43]) {
    const seatBase = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.2, 0.62), leather);
    seatBase.position.set(x, 0.58, -0.48);
    interior.add(seatBase);
    const seatBack = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.78, 0.2), leather);
    seatBack.position.set(x, 0.98, -0.77);
    seatBack.rotation.x = -0.08;
    interior.add(seatBack);
    const headrest = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.16, 0.18), leather);
    headrest.position.set(x, 1.34, -0.79);
    interior.add(headrest);
  }
  const console = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.2, 0.72), softBlack);
  console.position.set(0.12, 0.68, 0.08);
  interior.add(console);
  const gearLever = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.2, 10), trim);
  gearLever.position.set(0.12, 0.84, 0.28);
  interior.add(gearLever);
  return interior;
}

function makeTrack(scene: THREE.Scene) {
  const grass = new THREE.Mesh(
    new THREE.PlaneGeometry(700, 520),
    new THREE.MeshStandardMaterial({ color: 0x17261d, roughness: 1 }),
  );
  grass.rotation.x = -Math.PI / 2;
  grass.position.y = -0.14;
  scene.add(grass);

  const shape = new THREE.Shape();
  shape.absellipse(0, 0, 106, 71, 0, Math.PI * 2, false, 0);
  const hole = new THREE.Path();
  hole.absellipse(0, 0, 94, 59, 0, Math.PI * 2, true, 0);
  shape.holes.push(hole);
  const road = new THREE.Mesh(
    new THREE.ShapeGeometry(shape, 96),
    new THREE.MeshStandardMaterial({ color: 0x343a40, roughness: 0.96 }),
  );
  road.rotation.x = -Math.PI / 2;
  road.position.y = 0.01;
  road.receiveShadow = true;
  scene.add(road);

  const addLine = (rx: number, rz: number, color: number, y: number) => {
    const points: THREE.Vector3[] = [];
    for (let i = 0; i <= 240; i++) {
      const a = (i / 240) * Math.PI * 2;
      points.push(new THREE.Vector3(Math.cos(a) * rx, y, Math.sin(a) * rz));
    }
    const curve = new THREE.CatmullRomCurve3(points);
    const line = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 240, 0.16, 5, false),
      new THREE.MeshBasicMaterial({ color }),
    );
    scene.add(line);
  };
  addLine(105, 70, 0xcaff00, 0.06);
  addLine(95, 60, 0xe5e9ec, 0.06);
  addLine(100, 65, 0x9ba3aa, 0.035);

  const grassPatch = new THREE.Mesh(
    new THREE.CircleGeometry(1, 48),
    new THREE.MeshStandardMaterial({ color: 0x243d2b, roughness: 1 }),
  );
  grassPatch.scale.set(77, 43, 1);
  grassPatch.rotation.x = -Math.PI / 2;
  grassPatch.position.y = 0;
  scene.add(grassPatch);

  const treeMaterial = new THREE.MeshStandardMaterial({ color: 0x294c32, roughness: 1 });
  const trunkMaterial = new THREE.MeshStandardMaterial({ color: 0x59432c, roughness: 1 });
  for (let i = 0; i < 34; i++) {
    const a = (i / 34) * Math.PI * 2;
    const x = Math.cos(a) * 145;
    const z = Math.sin(a) * 108;
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.75, 4, 7), trunkMaterial);
    trunk.position.set(x, 2, z);
    const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(3.2, 1), treeMaterial);
    crown.position.set(x, 5.1, z);
    crown.scale.y = 1.25;
    scene.add(trunk, crown);
  }
}

export default function QuickRacePage() {
  const mountRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<DriveInput>({ throttle: false, brake: false, left: false, right: false });
  const pausedRef = useRef(false);
  const [speed, setSpeed] = useState(0);
  const [lap, setLap] = useState(0);
  const [lapTime, setLapTime] = useState(0);
  const [bestLap, setBestLap] = useState<number | null>(null);
  const [paused, setPaused] = useState(true);
  useEffect(() => { pausedRef.current = paused; }, [paused]);
  const [quality, setQuality] = useState<Quality>("medium");
  const [started, setStarted] = useState(false);
  const [gear, setGear] = useState("N");
  const [modelLoading, setModelLoading] = useState(true);
  const [cameraMode, setCameraMode] = useState<"chase" | "cockpit">("chase");
  const cameraModeRef = useRef<"chase" | "cockpit">("chase");
  const setViewMode = (mode: "chase" | "cockpit") => { cameraModeRef.current = mode; setCameraMode(mode); };
  const [selectedCarId, setSelectedCarId] = useState<CarPresetId>("cobalt");
  const selectedCar = CAR_PRESETS.find((preset) => preset.id === selectedCarId) ?? CAR_PRESETS[0];

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x9ab4c4);
    scene.fog = new THREE.Fog(0x9ab4c4, 190, 420);
    const camera = new THREE.PerspectiveCamera(48, mount.clientWidth / mount.clientHeight, 0.1, 700);
    let orbitAngle = 0;
    let orbitHeight = 3.0;
    let dragPointer: number | null = null;
    let dragX = 0;
    let dragY = 0;
    const renderer = new THREE.WebGLRenderer({ antialias: quality !== "low", powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, quality === "high" ? 1.8 : quality === "medium" ? 1.35 : 1));
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    renderer.shadowMap.enabled = quality !== "low";
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    mount.appendChild(renderer.domElement);

    const hemi = new THREE.HemisphereLight(0xe5f3ff, 0x263521, 2.1);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff0d8, 2.3);
    sun.position.set(-90, 150, 80);
    sun.castShadow = quality !== "low";
    sun.shadow.mapSize.set(quality === "high" ? 2048 : 1024, quality === "high" ? 2048 : 1024);
    scene.add(sun);
    makeTrack(scene);

    // Do not show a substitute vehicle: wait for the selected licensed GLB model.
    setModelLoading(true);
    let car = new THREE.Group();
    let cockpitGroup: THREE.Group | null = null;
    let cockpitDriverSide: -1 | 1 = -1;
    car.position.set(100, 0, 0);
    scene.add(car);
    const loader = createGltfLoader();
    loader.load(
      selectedCar.modelUrl,
      (gltf) => {
        if (disposed) return;
        const model = gltf.scene;
        model.updateMatrixWorld(true);
        let bounds = new THREE.Box3().setFromObject(model);
        const initialSize = bounds.getSize(new THREE.Vector3());
        // Normalize the long axis, then correct models whose nose points backward.
        if (initialSize.x > initialSize.z * 1.05) model.rotation.y = Math.PI / 2;
        model.rotation.y += selectedCar.forwardRotation ?? 0;
        const cockpitRotationY = model.rotation.y;
        model.updateMatrixWorld(true);
        bounds = new THREE.Box3().setFromObject(model);
        const size = bounds.getSize(new THREE.Vector3());
        const horizontalLength = Math.max(size.x, size.z);
        if (horizontalLength > 0) model.scale.setScalar(selectedCar.targetLength / horizontalLength);
        model.updateMatrixWorld(true);
        bounds = new THREE.Box3().setFromObject(model);
        const center = bounds.getCenter(new THREE.Vector3());
        model.position.x -= center.x;
        model.position.y -= bounds.min.y;
        model.position.z -= center.z;
        model.traverse((object) => {
          if (!(object instanceof THREE.Mesh)) return;
          object.castShadow = true;
          object.receiveShadow = true;

          // Imported vehicles often ship with opaque grey windshield materials.
          // Make only glass/window meshes transparent so the road remains visible
          // from the cockpit while the bodywork stays fully opaque.
          const meshName = object.name.toLowerCase();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          const meshIsGlass = /(glass|glazing|window|windscreen|windshield|front.?screen)/i.test(meshName);
          materials.forEach((material) => {
            const materialName = material.name.toLowerCase();
            if (meshIsGlass || /(glass|glazing|window|windscreen|windshield|front.?screen)/i.test(materialName)) {
              const glassMaterial = material as THREE.MeshPhysicalMaterial;
              glassMaterial.color.set(0xa9d8e8);
              glassMaterial.metalness = 0;
              glassMaterial.roughness = 0.035;
              glassMaterial.transparent = true;
              glassMaterial.opacity = 0.10;
              glassMaterial.transmission = 0.92;
              glassMaterial.ior = 1.45;
              glassMaterial.thickness = 0.025;
              glassMaterial.depthWrite = false;
              glassMaterial.side = THREE.DoubleSide;
              glassMaterial.needsUpdate = true;
              object.renderOrder = 2;
            }
          });
        });
        const importedCar = new THREE.Group();
        importedCar.add(model);
        const driverSide: -1 | 1 = Math.abs(Math.sin(cockpitRotationY)) > 0.5 || Math.abs(cockpitRotationY) > 2.2 ? 1 : -1;
        cockpitDriverSide = driverSide;
        const cockpit = makeCockpitInterior(driverSide);
        cockpit.rotation.y = cockpitRotationY;
        // Match cabin scale to the imported vehicle so seats/headrests cannot protrude through its roof.
        cockpit.scale.setScalar(model.scale.x);
        importedCar.add(cockpit);
        cockpitGroup = cockpit;
        importedCar.position.set(100, 0, 0);
        scene.remove(car);
        car = importedCar;
        scene.add(car);
        setModelLoading(false);
      },
      undefined,
      (error) => { console.error(`Could not load ${selectedCar.name} model`, error); setModelLoading(false); },
    );

    // Procedural AI traffic: original generic cars, not branded/licensed models.
    const rivalPhases = [0.72, 1.48, 5.35];
    const rivalSpeeds = [0.135, 0.118, 0.151];
    const rivalCars = [0xe63946, 0x3a86ff, 0xf4a261].map((color, index) => {
      const rival = makeCar(color);
      rival.scale.setScalar(0.92);
      const phase = rivalPhases[index];
      rival.position.set(Math.cos(phase) * 100, 0, Math.sin(phase) * 65);
      rival.rotation.y = Math.atan2(-Math.sin(phase) * 100, Math.cos(phase) * 65);
      scene.add(rival);
      return rival;
    });
    const clock = new THREE.Clock();
    camera.position.set(100, 3.8, -8.5);
    camera.lookAt(100, 1.0, 0);

    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (cameraModeRef.current !== "chase") return;
      dragPointer = event.pointerId; dragX = event.clientX; dragY = event.clientY;
      renderer.domElement.setPointerCapture(event.pointerId);
    };
    const onPointerMove = (event: globalThis.PointerEvent) => {
      if (dragPointer !== event.pointerId || cameraModeRef.current !== "chase") return;
      orbitAngle -= (event.clientX - dragX) * 0.008;
      orbitHeight = clamp(orbitHeight + (event.clientY - dragY) * 0.035, 1.8, 6.5);
      dragX = event.clientX; dragY = event.clientY;
    };
    const onPointerUp = (event: globalThis.PointerEvent) => { if (dragPointer === event.pointerId) dragPointer = null; };
    renderer.domElement.style.touchAction = "none";
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerup", onPointerUp);
    renderer.domElement.addEventListener("pointercancel", onPointerUp);
    let velocity = 0;
    let yaw = 0;
    let elapsed = 0;
    let currentLap = 0;
    let previousAngle = 0;
    let best = Number.POSITIVE_INFINITY;
    let lapElapsed = 0;
    let raf = 0;
    let lastHud = 0;
    let lastGear = "";
    let disposed = false;

    const onResize = () => {
      if (!mount) return;
      camera.aspect = mount.clientWidth / Math.max(1, mount.clientHeight);
      camera.updateProjectionMatrix();
      renderer.setSize(mount.clientWidth, mount.clientHeight);
    };
    window.addEventListener("resize", onResize);

    const animate = () => {
      if (disposed) return;
      raf = requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.04);
      if (!pausedRef.current) {
        elapsed += dt;
        lapElapsed += dt;
        const input = inputRef.current;
        if (input.throttle) velocity += 27 * dt;
        if (input.brake) velocity -= 48 * dt;
        if (!input.throttle && !input.brake) velocity *= Math.pow(0.986, dt * 60);
        velocity = clamp(velocity, -12, 72);

        // Correct the reversed steering reported in the current build.
        const steering = Number(input.left) - Number(input.right);
        const steeringAuthority = clamp(Math.abs(velocity) / 11, 0.15, 1);
        yaw += steering * steeringAuthority * Math.sign(velocity || 1) * 1.75 * dt;
        car.position.x += Math.sin(yaw) * velocity * dt;
        car.position.z += Math.cos(yaw) * velocity * dt;
        car.rotation.y = yaw;

        const trackRadius = Math.sqrt((car.position.x / 100) ** 2 + (car.position.z / 65) ** 2);
        if (trackRadius < 0.89 || trackRadius > 1.11) velocity *= Math.pow(0.92, dt * 60);
        const rawAngle = Math.atan2(car.position.z / 65, car.position.x / 100);
        const angle = rawAngle < 0 ? rawAngle + Math.PI * 2 : rawAngle;
        if (previousAngle > 5.8 && angle < 0.5 && velocity > 8) {
          currentLap += 1;
          if (lapElapsed < best) best = lapElapsed;
          setLap(currentLap);
          setBestLap(Number.isFinite(best) ? best : null);
          lapElapsed = 0;
        }
        previousAngle = angle;

        // Keep the AI pack circulating on the same oval while the player drives.
        rivalCars.forEach((rival, index) => {
          rivalPhases[index] = (rivalPhases[index] + rivalSpeeds[index] * dt) % (Math.PI * 2);
          const phase = rivalPhases[index];
          rival.position.set(Math.cos(phase) * 100, 0, Math.sin(phase) * 65);
          rival.rotation.y = Math.atan2(-Math.sin(phase) * 100, Math.cos(phase) * 65);
        });

        if (cameraModeRef.current === "cockpit") {
          const cockpitPosition = cockpitGroup ? cockpitGroup.localToWorld(new THREE.Vector3(cockpitDriverSide * 0.46, 1.32, cockpitDriverSide > 0 ? -0.22 : 0.22)) : car.localToWorld(new THREE.Vector3(0, 1.25, 0));
          const cockpitLook = cockpitGroup ? cockpitGroup.localToWorld(new THREE.Vector3(cockpitDriverSide * 0.46, 1.24, cockpitDriverSide > 0 ? -10 : 10)) : car.localToWorld(new THREE.Vector3(0, 1.2, 8));
          camera.position.lerp(cockpitPosition, 1 - Math.pow(0.0001, dt));
          camera.lookAt(cockpitLook);
        } else {
          const viewYaw = yaw + orbitAngle;
          const target = new THREE.Vector3(car.position.x - Math.sin(viewYaw) * 5.4, orbitHeight, car.position.z - Math.cos(viewYaw) * 5.4);
          camera.position.lerp(target, 1 - Math.pow(0.0001, dt));
          camera.lookAt(car.position.x, 1.05, car.position.z);
        }

        const kmh = Math.round(Math.abs(velocity) * 3.6);
        const nextGear = velocity < -0.5 ? "R" : kmh < 3 ? "N" : String(clamp(Math.floor(kmh / 42) + 1, 1, 6));
        if (performance.now() - lastHud > 90) {
          setSpeed(kmh);
          setLapTime(lapElapsed);
          if (nextGear !== lastGear) { setGear(nextGear); lastGear = nextGear; }
          lastHud = performance.now();
        }
      } else if (cameraModeRef.current === "cockpit") {
        const cockpitPosition = cockpitGroup ? cockpitGroup.localToWorld(new THREE.Vector3(cockpitDriverSide * 0.46, 1.32, cockpitDriverSide > 0 ? -0.22 : 0.22)) : car.localToWorld(new THREE.Vector3(0, 1.25, 0));
        const cockpitLook = cockpitGroup ? cockpitGroup.localToWorld(new THREE.Vector3(cockpitDriverSide * 0.46, 1.24, cockpitDriverSide > 0 ? -10 : 10)) : car.localToWorld(new THREE.Vector3(0, 1.2, 8));
        camera.position.copy(cockpitPosition); camera.lookAt(cockpitLook);
      } else {
        const viewYaw = yaw + orbitAngle;
        camera.position.set(car.position.x - Math.sin(viewYaw) * 5.4, orbitHeight, car.position.z - Math.cos(viewYaw) * 5.4);
        camera.lookAt(car.position.x, 1.05, car.position.z);
      }
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener("pointercancel", onPointerUp);
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
          materials.forEach((material) => material.dispose());
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [quality, selectedCarId]);

  useEffect(() => {
    const set = (key: keyof DriveInput, value: boolean) => { inputRef.current[key] = value; };
    const down = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(key)) event.preventDefault();
      if (key === "w" || key === "arrowup") set("throttle", true);
      if (key === "s" || key === "arrowdown") set("brake", true);
      if (key === "a" || key === "arrowleft") set("left", true);
      if (key === "d" || key === "arrowright") set("right", true);
      if (key === "escape") setPaused((v) => !v);
      if (key === "c") setViewMode(cameraModeRef.current === "chase" ? "cockpit" : "chase");
      if (key === "r") window.location.reload();
    };
    const up = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (key === "w" || key === "arrowup") set("throttle", false);
      if (key === "s" || key === "arrowdown") set("brake", false);
      if (key === "a" || key === "arrowleft") set("left", false);
      if (key === "d" || key === "arrowright") set("right", false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); };
  }, []);

  const hold = (key: keyof DriveInput, value: boolean) => (event: PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    inputRef.current[key] = value;
  };

  return (
    <main className="relative h-dvh w-screen overflow-hidden bg-[#080b0d] text-white select-none">
      <div ref={mountRef} className="absolute inset-0" />
      {modelLoading && <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-xl border border-[#caff00]/30 bg-black/75 px-5 py-3 text-xs font-bold tracking-widest text-[#caff00]">LOADING {selectedCar.name}…</div>}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-4 bg-gradient-to-b from-black/75 to-transparent px-4 pb-12 pt-4 sm:px-8">
        <div>
          <div className="text-xs font-black tracking-[0.32em] text-[#caff00]">HJ RACE / QUICK SESSION</div>
          <div className="mt-1 text-[10px] font-bold tracking-[0.18em] text-white/70">{selectedCar.name} · {selectedCar.detail}</div>
          <div className="mt-1 text-2xl font-black italic tracking-tight sm:text-4xl">STREET CIRCUIT</div>
          <div className="mt-1 text-[10px] tracking-[0.2em] text-white/60">ARCADE RACE · PROCEDURAL TRACK · 3 AI RIVALS</div>
        </div>
        <div className="flex gap-2">
          <div className="rounded-xl border border-[#caff00]/30 bg-black/55 px-3 py-2 text-right backdrop-blur"><div className="text-[9px] tracking-widest text-white/50">AI GRID</div><div className="font-mono text-xl font-bold text-[#caff00]">04</div></div>
          <div className="rounded-xl border border-white/15 bg-black/55 px-3 py-2 text-right backdrop-blur">
            <div className="text-[9px] tracking-widest text-white/50">LAP</div>
            <div className="font-mono text-xl font-bold">{String(lap + 1).padStart(2, "0")}</div>
          </div>
          <div className="rounded-xl border border-white/15 bg-black/55 px-3 py-2 text-right backdrop-blur">
            <div className="text-[9px] tracking-widest text-white/50">TIME</div>
            <div className="font-mono text-xl font-bold">{formatTime(lapTime)}</div>
          </div>
        </div>
      </div>

      <div className="pointer-events-none absolute bottom-5 left-4 flex items-end gap-3 sm:bottom-8 sm:left-8">
        <div className="rounded-2xl border border-white/15 bg-black/65 px-4 py-3 backdrop-blur">
          <div className="text-[9px] tracking-[0.2em] text-white/55">SPEED</div>
          <div className="flex items-end gap-1"><span className="font-mono text-5xl font-black tabular-nums">{String(speed).padStart(3, "0")}</span><span className="pb-1 text-xs text-white/55">KM/H</span></div>
        </div>
        <div className="rounded-2xl border border-white/15 bg-black/65 px-4 py-3 backdrop-blur">
          <div className="text-[9px] tracking-[0.2em] text-white/55">GEAR</div>
          <div className="font-mono text-4xl font-black text-[#caff00]">{gear}</div>
        </div>
      </div>

      <div className="absolute bottom-5 right-4 flex flex-col items-end gap-2 sm:bottom-8 sm:right-8">
        {bestLap !== null && <div className="rounded-lg bg-black/60 px-3 py-1.5 text-xs text-white/70">BEST {formatTime(bestLap)}</div>}
        <div className="flex gap-2">
          <button onClick={() => setViewMode(cameraMode === "chase" ? "cockpit" : "chase")} className="rounded-lg border border-[#caff00]/40 bg-black/65 px-3 py-2 text-[10px] font-bold tracking-wider text-[#caff00]">{cameraMode === "chase" ? "COCKPIT [C]" : "CHASE [C]"}</button>
          <button onClick={() => setQuality((q) => q === "low" ? "medium" : q === "medium" ? "high" : "low")} className="rounded-lg border border-white/20 bg-black/65 px-3 py-2 text-[10px] font-bold tracking-wider">GFX: {quality.toUpperCase()}</button>
          <button onClick={() => setPaused((v) => !v)} className="rounded-lg border border-[#caff00]/60 bg-black/75 px-4 py-2 text-xs font-black tracking-wider text-[#caff00]">{paused ? "RESUME" : "PAUSE"}</button>
        </div>
      </div>

      <div className="absolute bottom-24 left-1/2 hidden -translate-x-1/2 rounded-lg border border-white/10 bg-black/45 px-4 py-2 text-[10px] tracking-wider text-white/70 md:block">
        W / ↑ GAS　 S / ↓ BRAKE　 A / ← LEFT　 D / → RIGHT　 DRAG: 360° VIEW　 C: FULL COCKPIT　 ESC PAUSE
      </div>

      <div className="absolute bottom-28 right-4 flex gap-2 md:hidden">
        <button onPointerDown={hold("left", true)} onPointerUp={hold("left", false)} onPointerLeave={hold("left", false)} onPointerCancel={hold("left", false)} className="h-14 w-14 rounded-xl border border-white/20 bg-black/60 text-2xl font-bold">‹</button>
        <button onPointerDown={hold("right", true)} onPointerUp={hold("right", false)} onPointerLeave={hold("right", false)} onPointerCancel={hold("right", false)} className="h-14 w-14 rounded-xl border border-white/20 bg-black/60 text-2xl font-bold">›</button>
        <button onPointerDown={hold("brake", true)} onPointerUp={hold("brake", false)} onPointerLeave={hold("brake", false)} onPointerCancel={hold("brake", false)} className="h-14 w-14 rounded-xl border border-white/20 bg-black/60 text-xs font-black">BRAKE</button>
        <button onPointerDown={hold("throttle", true)} onPointerUp={hold("throttle", false)} onPointerLeave={hold("throttle", false)} onPointerCancel={hold("throttle", false)} className="h-14 w-14 rounded-xl border border-[#caff00]/60 bg-[#caff00]/15 text-xs font-black text-[#caff00]">GAS</button>
      </div>

      {!started && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/35 p-5 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-3xl border border-white/15 bg-[#0a0d10]/90 p-7 shadow-2xl">
            <div className="text-xs font-black tracking-[0.3em] text-[#caff00]">HJ RACE</div>
            <h1 className="mt-2 text-4xl font-black italic">READY TO DRIVE?</h1>
            <p className="mt-3 text-sm leading-6 text-white/65">AI raqiblar bilan poygaga chiqing. Avtomobilni boshqaring, tezlikni oshiring va start chizig‘idan to‘liq aylana bajaring.</p>
            <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-3">{CAR_PRESETS.map((preset) => <button key={preset.id} onClick={() => setSelectedCarId(preset.id)} className={`rounded-xl border p-3 text-left transition ${selectedCarId === preset.id ? "border-[#caff00] bg-[#caff00]/10" : "border-white/10 bg-white/5 hover:border-white/30"}`}><span className="mb-2 block h-2 w-8 rounded-full" style={{ backgroundColor: preset.hex }} /><span className="block text-[11px] font-black">{preset.name}</span><span className="mt-1 block text-[9px] text-white/45">{preset.detail}</span></button>)}</div>
            <div className="mt-4 grid grid-cols-2 gap-2 text-xs text-white/70">
              <div className="rounded-xl bg-white/5 p-3">W / ↑ — Gaz</div>
              <div className="rounded-xl bg-white/5 p-3">S / ↓ — Tormoz</div>
              <div className="rounded-xl bg-white/5 p-3">A / D — Burilish</div>
              <div className="rounded-xl bg-white/5 p-3">ESC — Pauza</div>
            </div>
            <button onClick={() => { setStarted(true); setPaused(false); }} className="mt-6 w-full rounded-xl bg-[#caff00] px-5 py-4 text-sm font-black tracking-[0.18em] text-black transition hover:bg-white">START ENGINE　→</button>
            <p className="mt-3 text-center text-[10px] text-white/35">CC BY 4.0 model credits: see CREDITS.md · original authors retain attribution</p>
          </div>
        </div>
      )}
      {paused && started && <div className="absolute inset-0 flex items-center justify-center bg-black/45"><div className="rounded-2xl border border-white/15 bg-black/85 p-8 text-center"><div className="text-xs tracking-[0.3em] text-[#caff00]">SESSION PAUSED</div><div className="mt-2 text-3xl font-black">PAUSE</div><button onClick={() => setPaused(false)} className="mt-5 rounded-lg bg-[#caff00] px-6 py-3 text-sm font-black text-black">CONTINUE</button></div></div>}
    </main>
  );
}
