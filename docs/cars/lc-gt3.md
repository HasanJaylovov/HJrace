# LC-GT3

LibreCorsa's own GT3 car: an original design that is not modelled on, and carries no branding from, any real car.

| | |
|---|---|
| Class | GT3 (FIA Appendix J, Art. 257A and the GT3 homologation regulations) |
| Layout | Front-mid engine (behind the front axle line), rear-wheel drive, rear transaxle |
| Engine | 5.4 L naturally aspirated flat-plane V8, dry sump, 8000 rpm limiter |
| Power | ≈ 408 kW (547 hp) at the crank on the BoP restrictors; 354 kW (475 hp) at the driveshafts under the BoP cap |
| Gearbox | Six-speed sequential, paddle shift; sprint and low-drag ratio sets |
| Weight | 1365 kg with driver, no fuel (the endurance BoP weight); 47.5 % front |
| Wheelbase / track | 2.70 m / 1.76 m front, 1.735 m rear |
| Wheels and tyres | 18 in centre-lock; GT3 slicks 315 front, 325 rear |
| Electronics | 12-position ABS, traction control on engine output (three dials); no stability control |

Physics: `src/lib/sim/gt3/LcGt3Config.ts`, `src/lib/sim/gt3/LcGt3Sim.ts`. Body: `scripts/cars/build_lc_gt3_body.py`.
The car is in the registry as a preview (`preview: true`, reached by `?car=lc-gt3`) until its liveries are in.

## What the GT3 rules fix, and how the car meets them

Art. 257A governs how a homologated GT3 car is raced and checked; its numeric limits that bear on a simulated car:

- **Minimum weight and power are set by the balance of performance** (Art. 201, Art. 005): the LC-GT3 runs the same
  1365 kg and 354 kW driveshaft cap as the game's other GT3s.
- **Naturally aspirated engines pass the air-box depression test** (Art. 313.3): the engine is NA, with a sealed
  air box fed from the bonnet.
- **Stability control is forbidden; traction control may act on engine output only** (Art. 505): the car has ABS and
  an engine-side TC, no ESC.
- **Complete wheels at most 14 in wide and 28 in in diameter** (Art. 901): 18 in rims on 315/325 slicks
  (≈ 27 in diameter).
- **Ground clearance at least 50 mm** at any time (Art. 1200.1): static ride heights 55 mm front, 70 mm rear.
- **The wheel above the hub centreline must not be visible in plan or front view** (Art. 1102.1): the body's arches
  cover it (checked on the model).
- **Rain light within 10 cm of the centreline, at least 35 cm above the reference plane and 45 cm behind the rear wheel
  centreline** (Art. 503.3.c): on the centre line under the tail lozenge, 0.40 m up and 0.92 m behind the rear axle.
  The headlamps sit behind the grille's mesh at the ends of its light ring, with no extra lamps (Art. 503.1).
- **Side exhausts** may have bodywork protection up to 370 mm rearward (Art. 314); the noise limit is 110 dB(A).
- **Refuelling filler at least 300 mm behind the rearmost exhaust exit** (Art. 401): the quick-fill coupling sits in
  the right rear quarter, 0.31 m behind the side exits.
- **Overall width at most 2.05 m** without the mirrors: 2.048 m over the arches, and the dive planes and sills stay
  inside it.

Source: FIA Appendix J, Art. 257A, 2026 edition (WMSC 23.06.2026),
<https://api.fia.com/system/files/documents/257a_2026_wmsc_2026.06.23_lg-mr.pdf>.

## Balance-of-performance check

`npx tsx scripts/physics/lc-gt3-straight.ts` (flat pad, auto gearbox, GT3 aids):

| Car | 0–100 km/h | 0–200 km/h | Standing km | Top speed |
|---|---|---|---|---|
| Mercedes-AMG GT3 | 3.82 s | 10.44 s | 20.61 s @ 256 km/h | 282 km/h |
| BMW M6 GT3 | 3.65 s | 10.13 s | 20.48 s @ 254 km/h | 275 km/h |
| LC-GT3 | 3.95 s | 10.46 s | 20.69 s @ 257 km/h | 283 km/h |

Cornering, braking and traction against speed (`scripts/ai/measure-ggv.ts --car lc-gt3`) are within ≈ 2 % of the
AMG's: its rearward weight and longer wheelbase corner a little better, and it brakes and pulls as the AMG does.

## Body

`scripts/cars/build_lc_gt3_body.py` builds the whole car in Blender from numbers in the file, nothing imported or
traced: concept 03 (`docs/cars/lc-gt3/concepts/`), a front-engined coupé whose face and tail share one motif, a
full-width mesh lozenge inside a ring of light, white at the front and red at the back.

```
pip install bpy        # or run it through Blender: blender --background --python scripts/cars/build_lc_gt3_body.py --
python3 scripts/cars/build_lc_gt3_body.py --renders artifacts/lc-gt3/renders
```

writes `public/cars/lc-gt3/model/lc-gt3.glb` (hosted like every car's files: `npm run upload-hosted`) and, with
`--renders`, studio stills (`--turntable N` adds N frames round the car).

![Front three-quarter](lc-gt3/renders/front34.jpg)
![Rear three-quarter](lc-gt3/renders/rear34.jpg)

- **Shell**: sections lofted along the car from the `STATIONS` table, each section straight panels joined by rounded
  corners, so the belt line and the fender crests stay crisp. Wheel arches, the grille and tail recesses and the vents
  are cut from it; the glass, its black surrounds and the teal scheme are zones cut into it along their outlines.
- **Parts**: splitter with strakes and fences, dive planes, carbon sills, a diffuser with eight strakes, a
  single-element wing with a gurney on two swan necks, teal mirrors, side exhausts through the sill vents ahead of the
  rear wheels, the quick-fill coupling.
- **Cockpit** (left-hand drive): inner skin, bucket seat with harness, safety cage, dash with its display, centre
  console, extinguisher; the steering wheel is the rig's `STEER`, its column dropping 20° to the nose.
- **Rig**: the game's ported-car layout: `CAR` (wheel centres, tyre sizes, cameras), `BODY`, `STEER`, `WHEEL_xx` with
  `_RIM` and `_TYRE` (camber baked in; the rig spins them true), and `HUB_xx` carrying the callipers, which steer
  without spinning. About 85 000 triangles; the materials' names give the game's shaders (paint, carbon, glass,
  lights, tyre, metal).

## Sound

The engine is simulated, not recorded: `scripts/audio/engine-sim/lc_gt3_v8.mr` defines the car's own 5.4 L flat-plane
V8 for [Engine Simulator](https://github.com/ange-yaghi/engine-sim) (AngeTheGreat, MIT), and
[engine-sim-unity-audio](https://github.com/Vangardo/engine-sim-unity-audio) (MIT, Windows) holds it on the
dynamometer at each rpm and throttle and writes seamless loops. `scripts/audio/import_engine_sim_bank.py` turns those
into the game's bank: the full-load loops are the `on` layer, closed throttle the `off` layer, the recording is the
outside view and the cockpit view is it through the cabin's filter; transaxle whine and shift and pop one-shots are
added. Like every car's files the bank is hosted, not committed (`public/cars/` is ignored).

1. In engine-sim-unity-audio: copy `lc_gt3_v8.mr` into `Presets/` and add to `engine-banks.json`:
   `{ "moduleId": "lc-gt3", "displayName": "LC-GT3 5.4 V8", "preset": "Presets/lc_gt3_v8.mr", "entry": "lc_gt3_v8",
   "idleRpm": 1900, "rpms": [1900, 3000, 4000, 5000, 6000, 7000, 8000] }`, then `.\Build-Generator.ps1` and
   `.\Generate-All.ps1`.
2. `python3 -P scripts/audio/import_engine_sim_bank.py <GeneratedBanks>/lc-gt3 --preview <dir>`
3. With a driving recording of the sim along `scripts/audio/engine-sim/lc-gt3-drive.csv`
   (`scripts/physics/lc-gt3-drive-trace.ts` writes it): `python3 -P scripts/audio/engine_sim_drive_tools.py shifts
   <drive.wav> <drive.csv> --bank public/cars/lc-gt3/audio` swaps in shift one-shots cut from it, and `... layers
   <drive.wav> <drive.csv> --bank ... --out <mix.wav>` previews the drive with the gear whine and final drive.
4. `npm run upload-hosted`

The transaxle is its own: each straight-cut pair whines at the engine's speed times its input gear's teeth (15, 18, 21,
23, 25, 27 for 1st to 6th: `gearWhine` in the manifest, which `src/lib/sim/lc26-audio.ts` plays), so every gear has
its own note that saws with the revs, and the 37:10 spiral-bevel final drive hums with the driveshafts.

`scripts/audio/synth_lc_gt3_bank.py` is a fully procedural fallback that needs no Windows tools.

## Platform

Tyres, damper and kinematic calibration, aero maps and the electronics tables start from the GT3 platform calibration
in `AmgGt3Config.ts`, which was fitted to reference GT3 telemetry and describes the class rather than that car's shape.
The LC-GT3's own values are its engine, gearing, weight distribution, wheelbase and tracks, CG height, inertia, roll
stiffness split, differential and brake balance.
