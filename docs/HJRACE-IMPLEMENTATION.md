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

This document records the HJrace scope and asset rules. It does not claim that new cars, a donation gateway, or a production deployment have been implemented.