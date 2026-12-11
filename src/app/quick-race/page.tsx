"use client";

import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import * as THREE from "three";

type DriveInput = { throttle: boolean; brake: boolean; left: boolean; right: boolean };
type Quality = "low" | "medium" | "high";
type CarPresetId = "apex" | "volt" | "rally";
const CAR_PRESETS: { id: CarPresetId; name: string; color: number; hex: string; detail: string }[] = [
  { id: "apex", name: "APEX GT", color: 0xcaff00, hex: "#caff00", detail: "Balanced handling" },
  { id: "volt", name: "VOLT S", color: 0x3a86ff, hex: "#3a86ff", detail: "Agile street setup" },
  { id: "rally", name: "RALLY X", color: 0xe63946, hex: "#e63946", detail: "Track-focused feel" },
];

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const formatTime = (seconds: number) => {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
};

function makeCar(paintColor = 0xcaff00): THREE.Group {
  const car = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: paintColor, metalness: 0.72, roughness: 0.25 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x10151b, metalness: 0.25, roughness: 0.72 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x152c3a, metalness: 0.55, roughness: 0.18 });
  const light = new THREE.MeshStandardMaterial({ color: 0xf4f7ff, emissive: 0xb9d8ff, emissiveIntensity: 1.8 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.58, 4.25), paint);
  body.position.y = 0.78;
  body.castShadow = true;
  car.add(body);
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.68, 1.95), glass);
  cabin.position.set(0, 1.34, -0.12);
  cabin.castShadow = true;
  car.add(cabin);
  const hood = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.12, 1.2), paint);
  hood.position.set(0, 1.04, 1.35);
  car.add(hood);
  const front = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.12, 0.12), dark);
  front.position.set(0, 0.63, 2.12);
  car.add(front);
  for (const x of [-0.72, 0.72]) {
    const headlight = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.12, 0.06), light);
    headlight.position.set(x, 0.88, 2.15);
    car.add(headlight);
  }
  for (const x of [-1.04, 1.04]) {
    for (const z of [-1.38, 1.38]) {
      const wheel = new THREE.Mesh(
        new THREE.CylinderGeometry(0.43, 0.43, 0.25, 16),
        new THREE.MeshStandardMaterial({ color: 0x080a0d, roughness: 0.94 }),
      );
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(x, 0.47, z);
      wheel.castShadow = true;
      car.add(wheel);
    }
  }
  const spoiler = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.12, 0.36), dark);
  spoiler.position.set(0, 1.45, -1.86);
  car.add(spoiler);
  return car;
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
  shape.absellipse(0, 0, 112, 77, 0, Math.PI * 2, false, 0);
  const hole = new THREE.Path();
  hole.absellipse(0, 0, 88, 53, 0, Math.PI * 2, true, 0);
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
  addLine(111, 76, 0xcaff00, 0.06);
  addLine(89, 54, 0xe5e9ec, 0.06);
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
  const [selectedCarId, setSelectedCarId] = useState<CarPresetId>("apex");
  const selectedCar = CAR_PRESETS.find((preset) => preset.id === selectedCarId) ?? CAR_PRESETS[0];

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x9ab4c4);
    scene.fog = new THREE.Fog(0x9ab4c4, 190, 420);
    const camera = new THREE.PerspectiveCamera(62, mount.clientWidth / mount.clientHeight, 0.1, 700);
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

    const car = makeCar(selectedCar.color);
    car.position.set(100, 0, 0);
    scene.add(car);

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

        const steering = Number(input.right) - Number(input.left);
        const steeringAuthority = clamp(Math.abs(velocity) / 11, 0.15, 1);
        yaw += steering * steeringAuthority * Math.sign(velocity || 1) * 1.75 * dt;
        car.position.x += Math.sin(yaw) * velocity * dt;
        car.position.z += Math.cos(yaw) * velocity * dt;
        car.rotation.y = yaw;

        const trackRadius = Math.sqrt((car.position.x / 100) ** 2 + (car.position.z / 65) ** 2);
        if (trackRadius < 0.86 || trackRadius > 1.14) velocity *= Math.pow(0.92, dt * 60);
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

        const target = new THREE.Vector3(
          car.position.x - Math.sin(yaw) * 11,
          5.2,
          car.position.z - Math.cos(yaw) * 11,
        );
        camera.position.lerp(target, 1 - Math.pow(0.001, dt));
        camera.lookAt(car.position.x, 1.0, car.position.z);

        const kmh = Math.round(Math.abs(velocity) * 3.6);
        const nextGear = velocity < -0.5 ? "R" : kmh < 3 ? "N" : String(clamp(Math.floor(kmh / 42) + 1, 1, 6));
        if (performance.now() - lastHud > 90) {
          setSpeed(kmh);
          setLapTime(lapElapsed);
          if (nextGear !== lastGear) { setGear(nextGear); lastGear = nextGear; }
          lastHud = performance.now();
        }
      } else {
        camera.lookAt(car.position.x, 1, car.position.z);
      }
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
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
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-4 bg-gradient-to-b from-black/75 to-transparent px-4 pb-12 pt-4 sm:px-8">
        <div>
          <div className="text-xs font-black tracking-[0.32em] text-[#caff00]">HJ RACE / QUICK SESSION</div>
          <div className="mt-1 text-[10px] font-bold tracking-[0.18em] text-white/70">{selectedCar.name}</div>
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
          <button onClick={() => setQuality((q) => q === "low" ? "medium" : q === "medium" ? "high" : "low")} className="rounded-lg border border-white/20 bg-black/65 px-3 py-2 text-[10px] font-bold tracking-wider">GFX: {quality.toUpperCase()}</button>
          <button onClick={() => setPaused((v) => !v)} className="rounded-lg border border-[#caff00]/60 bg-black/75 px-4 py-2 text-xs font-black tracking-wider text-[#caff00]">{paused ? "RESUME" : "PAUSE"}</button>
        </div>
      </div>

      <div className="absolute bottom-24 left-1/2 hidden -translate-x-1/2 rounded-lg border border-white/10 bg-black/45 px-4 py-2 text-[10px] tracking-wider text-white/70 md:block">
        W / ↑ ACCELERATE　 S / ↓ BRAKE　 A D / ← → STEER　 ESC PAUSE　 R RESTART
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
            <div className="mt-5 grid grid-cols-3 gap-2">{CAR_PRESETS.map((preset) => <button key={preset.id} onClick={() => setSelectedCarId(preset.id)} className={`rounded-xl border p-3 text-left transition ${selectedCarId === preset.id ? "border-[#caff00] bg-[#caff00]/10" : "border-white/10 bg-white/5 hover:border-white/30"}`}><span className="mb-2 block h-2 w-8 rounded-full" style={{ backgroundColor: preset.hex }} /><span className="block text-[11px] font-black">{preset.name}</span><span className="mt-1 block text-[9px] text-white/45">{preset.detail}</span></button>)}</div>
            <div className="mt-4 grid grid-cols-2 gap-2 text-xs text-white/70">
              <div className="rounded-xl bg-white/5 p-3">W / ↑ — Gaz</div>
              <div className="rounded-xl bg-white/5 p-3">S / ↓ — Tormoz</div>
              <div className="rounded-xl bg-white/5 p-3">A / D — Burilish</div>
              <div className="rounded-xl bg-white/5 p-3">ESC — Pauza</div>
            </div>
            <button onClick={() => { setStarted(true); setPaused(false); }} className="mt-6 w-full rounded-xl bg-[#caff00] px-5 py-4 text-sm font-black tracking-[0.18em] text-black transition hover:bg-white">START ENGINE　→</button>
            <p className="mt-3 text-center text-[10px] text-white/35">Choose a car skin · original HJrace designs, not manufacturer replicas</p>
          </div>
        </div>
      )}
      {paused && started && <div className="absolute inset-0 flex items-center justify-center bg-black/45"><div className="rounded-2xl border border-white/15 bg-black/85 p-8 text-center"><div className="text-xs tracking-[0.3em] text-[#caff00]">SESSION PAUSED</div><div className="mt-2 text-3xl font-black">PAUSE</div><button onClick={() => setPaused(false)} className="mt-5 rounded-lg bg-[#caff00] px-6 py-3 text-sm font-black text-black">CONTINUE</button></div></div>}
    </main>
  );
}
