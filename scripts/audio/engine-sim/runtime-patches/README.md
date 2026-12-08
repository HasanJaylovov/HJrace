# engine-sim-unity-audio runtime patches

Local changes to `engine-sim-unity-audio` used to render the LC-GT3 bank and its drive takes
(docs/cars/lc-gt3.md, "Sound").

Apply from the root of an `engine-sim-unity-audio` checkout (tested at upstream 77080ca):

```
git apply engine-sim-unity-audio.patch
git apply macos-build.patch        # macOS / Linux, and the leveler fix every platform needs
git apply audio-source-taps.patch  # optional: the intake and block takes (round 4's cockpit render)
cp drive_recorder.cpp src/
```

## engine-sim-unity-audio.patch

- `src/loop_builder.cpp`: `ENGINE_AUDIO_LOOP_SECONDS` overrides the 0.9 s target
  length of each seamless loop (values under 0.1 are ignored). The patch also
  repeats `#include <cstdlib>` several times; harmless.
- `src/engine_generator.cpp`: `ENGINE_AUDIO_SYNTH_VOLUME` overrides the
  synthesizer's output volume (0.0015 with the leveler fix below; the 0.42 of
  the first bank only worked because the leveler was still on).
  It also lets an explicit `--rpms` list (`rpms` in `engine-banks.json`) reach
  the preset's redline: stock, every target is clamped to 0.96 x redline, so the
  LC-GT3's 8000 rpm top row was recorded at 7680, under the game's 8000 limiter.
- `engine-banks.json`: adds the `lc-gt3` engine (preset `Presets/lc_gt3_v8.mr`,
  entry `lc_gt3_v8`, idle 1900, rpm points 1900-8000) and raises
  `captureSeconds` from 2.2 to 4.0.
- `CMakeLists.txt`: adds the `DriveRecorder` executable target, built into `bin/`.

The preset `Presets/lc_gt3_v8.mr` is untracked in that repo and not part of
this patch: copy `scripts/audio/engine-sim/lc_gt3_v8.mr` there.

## macos-build.patch

On top of the first patch. It builds both tools with Apple clang and fixes one
bug that affects every platform.

- **The leveler fix** (`ThirdParty/engine-sim-runtime/src/synthesizer.cpp`).
  Engine Simulator's output leveler (a fast automatic gain, target 30000, gain
  1e-5 to 1.9) read its gain limits only in `Synthesizer::initialize`. The
  generator and DriveRecorder pin both limits at 1 afterwards, through
  `setAudioParameters`, to turn it off, but the values never reached it. Every
  render so far, the Windows ones included, went through the leveler. It held
  the loops within about 2 dB of each other from idle to full load and filled
  in the ignition cut. `setAudioParameters` now passes the limits on. Without
  the leveler the output is the simulation's real level, so
  `ENGINE_AUDIO_SYNTH_VOLUME` drops to 0.0015 (0.42 and 0.01 clip).
- `CMakeLists.txt`: `__forceinline` for non-MSVC compilers, Homebrew
  flex/bison instead of the bundled winflexbison (Windows only), and the
  scanner built against the generating flex's own `FlexLexer.h` (the bundled
  header is an older flex's; the class layouts differ and the scanner crashes
  at run time).
- Vendored sources, so clang compiles them: `uint64_t` for MSVC's `__int64`
  and a non-MSVC include in piranha's `memory_management.h` and
  `standard_allocator.cpp`, `inline constexpr` constants in `constants.h` and
  `units.h`, a missing include in `sparse_matrix.h`, a constructor for
  `gas_system.h`'s `Mix`, a misnamed member in a `ring_buffer.h` template MSVC
  never instantiated (`start` for `m_start`), a shadowed template parameter in
  `object_reference_node.h`, and forward slashes in `connecting_rod.cpp` and
  `engine.cpp` includes.
- `src/engine_generator.cpp`: logs the dynamometer torque of each recorded row
  (`measured rpm=... torque_nm=...`, also `torqueNm` in the bank's JSON; this is
  how the torque curve was checked against the physics), and writes its wrapper
  script per process and removes it afterwards, so several renders can share
  one runtime folder.

Build (macOS, `brew install bison flex`; tested with bison 3.8.2, flex 2.7.17):

```
cmake -S . -B build/mac -DCMAKE_BUILD_TYPE=Release \
  -DFLEX_EXECUTABLE=/opt/homebrew/opt/flex/bin/flex \
  -DBISON_EXECUTABLE=/opt/homebrew/opt/bison/bin/bison
cmake --build build/mac -j 12 --target EngineAudioGenerator DriveRecorder
```

Bank (from the checkout root):

```
ENGINE_AUDIO_SYNTH_VOLUME=0.0015 ENGINE_AUDIO_LOOP_SECONDS=2.6 ./bin/EngineAudioGenerator \
  --preset Presets/lc_gt3_v8.mr --runtime-root ThirdParty/engine-sim-runtime --entry lc_gt3_v8 \
  --module-id lc-gt3 --sample-rate 48000 --idle-rpm 1900 --loads 0,0.45,1 --stabilize 0.75 --capture 4.0 \
  --start-crank 0.55 --start-catch 1.45 --start-settle 4.5 --force-idle-rpm 1900 \
  --rpms 1900,2047,2150,2400,2700,3000,3500,4000,4500,5000,5500,6000,6500,7000,7500,8000 \
  --output GeneratedBanks/lc-gt3
```

## audio-source-taps.patch

On top of the other two. Without its environment variables the output is
unchanged (checked: the LC-GT3's 48 loops re-render bit for bit).

- `ThirdParty/engine-sim-runtime/src/piston_engine_simulator.cpp`:
  `ENGINE_AUDIO_SOURCE` picks what the synthesizer hears. Unset or `exhaust`
  is stock (each cylinder's exhaust runner); `intake` is each cylinder's intake
  runner and manifold; `block` is each cylinder's own pressure, scaled by
  0.002. The simulation is the same whichever it is, and it is deterministic,
  so takes of each source line up sample for sample.
- `src/loop_builder.cpp`: `ENGINE_AUDIO_LOOP_LOG=<file>` appends each loop's
  window (`start end`, one line a loop, in render order);
  `ENGINE_AUDIO_LOOP_REPLAY=<file>` cuts each loop at the window on the same
  line instead of searching, so a bank of another source is cut where the
  exhaust's was.

`import_engine_sim_bank.py --cockpit INTAKE BLOCK --cockpit-takes ...` builds
the cockpit loops from these takes. Blind-tested in round 4 (docs/cars/lc-gt3.md)
and not used: the bank's cockpit is still the exhaust through the cabin.

## drive_recorder.cpp

`DriveRecorder` drives a preset through its own gearbox and records the
synthesizer output to WAV, with a `.rpm.csv` trace beside it.

- `--csv drive.csv` replays a drive (columns `t,rpm,throttle,gear,kmh`). When
  the simulated engine runs above the CSV rpm, the dyno holds the crank at the
  CSV rpm; it only ever brakes, so it never starts or pushes the engine.
- `--csv drive.csv --hold [--cut-s 0.07] [--blip level,rise,hold,end] [--dt 0.005]`
  holds the crank at the trace's rpm the whole way, in both directions, out of
  gear. You hear the engine at exactly the game physics' revs with the trace's
  pedal. Each up-shift cuts the ignition for `--cut-s`; each down-shift adds the
  control unit's blip over the pedal. The LC-GT3 take uses `--cut-s 0.07 --blip
  0.73,0.01,0.1,0.13 --volume 0.0015`, the physics' cut and blip
  (`LcGt3Config.ts`). The trace's fifth column is then the dynamometer torque
  (`dyno_nm`): during a cut it swings to -230..-270 Nm, which is how the cut was
  checked. `import_engine_sim_bank.py --drive` cuts the gear one-shots from this
  take.
- `--csv drive.csv --free [--cut-s 0.07] [--blip 0.73,0.01] [--down-clutch
  0.122,0.168] [--dt 0.002]` drives the car through the trace's gears with the
  crank free through every shift: an up-shift cuts the ignition and opens the
  clutch for `--cut-s`; a down-shift opens the clutch, blips the throttle to
  the blip's level (reached in its rise) until the crank will turn as fast as
  the trace has it once the clutch is home, and brings the clutch home over
  `--down-clutch` (release, home: s after the paddle), as the game's physics
  does. Engine Simulator has no brakes, so the car's wheels are set to the
  trace's driveshaft speed (its sixth column) on every step, through a member
  pointer to `Vehicle`'s protected rotating body (no change to the runtime).
- `--free-idle SECONDS [--idle-throttle X]` records the engine in neutral with
  nothing holding it, at X over the preset's idle opening. The LC-GT3's idle
  take uses `--free-idle 14 --idle-throttle 0.0155` (2049 rpm on average, the
  physics idles at 2047); `import_engine_sim_bank.py --idle-take` makes it the
  idle row.
- `--sweep FROM,TO,SECONDS,THROTTLE` takes the crank from FROM to TO rpm in a
  straight line over SECONDS on the dynamometer, in neutral, at THROTTLE: a rev
  sweep for a granular bank (`import_engine_sim_bank.py --granular`). The
  LC-GT3's are `--sweep 1900,8150,20,1` (on load) and `--sweep 8150,1900,20,0`
  (overrun), at the default 1 ms step. With `--sweep` and `--free-idle` the
  trace gains `crank_deg` (the crank's angle in degrees; it turns the negative
  way and wraps every 720, the engine cycle, so unwrap it) and `audio_n` (the WAV's length in samples after the
  step): where each engine cycle starts in the recording.
- `--blip-test RPM,LEVEL,SECONDS[,GEAR]` holds the engine at RPM with the
  throttle shut (in neutral, or GEAR with the clutch open), lets it go and opens
  the throttle to LEVEL for SECONDS: how fast the free crank flares.
- `--pull-gear N --pull-from RPM` spins the car up to the start rpm on the
  dyno, releases it and floors the throttle.
- `--volume` sets the synth volume (0.0015 with the leveler fix).
- Each process writes its own wrapper script and removes it afterwards.
