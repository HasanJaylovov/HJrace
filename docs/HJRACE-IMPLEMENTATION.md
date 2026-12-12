# HJrace implementation plan

## Product target

HJrace is a free-to-play browser racing game. Donations are voluntary support only; core gameplay, cars, tracks, and progression must not be paywalled by a donation. No competitive advantage is granted for donating.

## Release sequence

### Playable MVP
- Launch the existing Three.js simulator from a browser with keyboard, gamepad, and touch controls.
- Prioritise a short, reliable loop: choose car, choose circuit, practice, start an AI race, finish, and restart.
- Keep graphics quality adaptive (Low / Medium / High / Ultra) and expose a simple quality selector.
- Keep the existing physics and simulation code intact until regression tests pass.

### Vehicle classes
- Uzbekistan street cars: Chevrolet Cobalt, Gentra/Lacetti, Nexia 3, Damas/Labo, Onix, Tracker, plus BYD models.
- Sport and supercars: BMW M-series, Mercedes-AMG, Porsche 911, Audi RS, Ferrari, Lamborghini, McLaren.
- VIP and SUVs: Rolls-Royce, Bentley, Mercedes-Maybach, G-Class, Range Rover.
- Electric: BYD and Tesla.

The names above are a desired content catalogue, not a claim that approved 3D models are already included.

## Asset acceptance policy

A vehicle may ship only when all of the following are documented:
1. The exact model file's license permits the intended use, modification, hosting, and redistribution.
2. Attribution and ShareAlike obligations are satisfied where applicable.
3. Manufacturer trademarks, badges, logos, and distinctive protected design elements are either expressly cleared by the source/release or omitted.
4. The model is technically validated: CAR root, body, four wheel pivots, correct scale/orientation, camera positions, physics profile, sound, and credits.
5. The asset is stored in the repository or a controlled hosting bucket with a reproducible source and license record.

Do not treat a CC model license as automatic permission to use a manufacturer's trademark or trade dress. Do not ship assets whose rights are unclear. CC BY-NC-SA assets are not suitable for commercial use. Donation support does not automatically make a use noncommercial.

## Real vehicle asset shortlist (reviewed 2026-12-12)

These are candidate sources, not yet shipped assets. The model pages expose a Sketchfab CC Attribution license and a download option. Before importing, preserve the downloaded license/credit record and independently clear manufacturer marks and distinctive vehicle design rights. Do not hotlink Sketchfab viewer pages as game assets.

| HJrace target | Candidate source | Published mesh size | Current decision |
|---|---|---:|---|
| Chevrolet Gentra | [Gentra — uzb_rx7](https://sketchfab.com/3d-models/gentra-99f158337e2741ac9af2848675f9128a) | 366.9k triangles | Candidate; optimize to a game-ready LOD set |
| Chevrolet Onix | [Chevrolet Onix — uzb_rx7](https://sketchfab.com/3d-models/chevrolet-onix-bfd798c2695847b28ab681d42abc7056) | 310.2k triangles | Candidate; optimize and inspect cabin/wheels |
| Chevrolet Damas | [Chevrolet Damas — own.guest](https://sketchfab.com/3d-models/chevrolet-damas-70f8556e4b3840e7b975f0e000b54757) | 134.7k triangles | Candidate; check mesh topology and wheel pivots |
| Chevrolet Cobalt LTZ | [Chevrolet Cobalt LTZ — uzb_rx7](https://sketchfab.com/3d-models/chevrolet-cobalt-ltz-6bbacfcb4c224acda978f5ee74554b58) | 1.1M triangles | Candidate; heavy decimation required |
| Chevrolet Tracker | [Chevrolet Tracker 2 — UZBEK 3D](https://sketchfab.com/3d-models/chevrolet-tracker-2-11af5e8331e742238e4c5fb121960df6) | 1.5M triangles | Candidate; very heavy decimation required |
| BYD Song Plus | [BYD Song Plus — MattDoesBlender](https://sketchfab.com/3d-models/byd-song-plus-6cf3e9a4c5b0421ba98777973395f2c2) | 564.4k triangles | Candidate; optimize and inspect |
| BYD Chazor / Seal 5 DM-i | [BYD Seal 5 DM-i — Ddiaz Design](https://sketchfab.com/3d-models/2025-byd-seal-5-dm-i-chazor-king-destroyer-05-c3bdefa332384e95a9fd249d0abb25c3) | 470.9k triangles | Excluded: CC BY-NC-SA is incompatible with intended commercial release |

Nexia 3: no model with a clearly verifiable, commercially suitable license was identified in this pass; do not substitute a Nexia 2 or an unrelated sedan under that name.\n\nA separate [2006 Chevrolet Cobalt LT](https://sketchfab.com/3d-models/2006-chevrolet-cobalt-lt-dc989b786f3449e595cfa1f4d4b39b49) is listed at 27.6k triangles with CC Attribution, but it is not the Uzbekistan-market Cobalt body. Do not substitute it silently.

### Import targets

- Desktop LOD0: aim for 80k–150k triangles for a detailed road car; LOD1: 25k–50k; LOD2: 8k–15k.
- Keep wheels as separate meshes and create the required wheel pivot nodes before rigging.
- Bake or simplify materials/textures, remove hidden interior geometry only where appropriate, and preserve a clean attribution file beside each asset.
- Validate GLB scale, forward axis, wheel rotation, suspension clearance, bounding box, and collision proxy before adding the car to the selectable catalogue.
- Record author, source URL, exact license/version, download date, modifications, and trademark review in a per-asset credits file.

## Existing repository constraints

- The repository is a LibreCorsa-derived simulator, not yet a complete HJrace-branded release.
- The hosted-content configuration currently lists no repository cars or circuits. A production clone therefore cannot assume the upstream hosted catalogue is available.
- The existing BMW M4 GT3 Evo and Mercedes-AMG GT3 Evo assets are documented as CC BY-NC-SA 4.0; do not include them in a commercial release.
- A new road car requires a properly rigged GLB, physics mapping, sound, camera configuration, credits, and verification. Adding a display name alone does not create a drivable car.

## Release gates

- [ ] Add only verified, redistributable car and circuit assets.
- [ ] Ensure a fresh production build has at least one locally bundled, playable car and circuit.
- [ ] Pass TypeScript, GLB root, sound, and headless race checks.
- [ ] Test keyboard, gamepad, touch, restart, AI race, and graphics presets.
- [ ] Verify donation flow is optional and never blocks gameplay.
- [ ] Deploy only after explicit owner approval.

## Current status

The quick-race prototype, AI rivals, selectable original HJrace paint presets, and detailed procedural road-car body are deployed. The real-brand models listed above remain candidates and are not represented as integrated until the original GLB files, rights checks, optimization, rigging, and in-game validation are complete.