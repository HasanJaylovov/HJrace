# Running a league

Private rooms have what a league needs on race night: a room code that stays the same every week, a password, race control by hand, and results you can keep. Everything runs in the players' browsers and on the room server that already pairs rooms, so a league costs nothing to run.

## Before race night

1. Open **Multiplayer**, then **Room code and password** under **Host a room**.
2. Pick a **Room code** of 3 to 6 letters or numbers, such as `GT3CUP`. Host under the same code every week and the league's invite link never changes: `https://librecorsa.org/play?room=LC-GT3CUP`.
3. Add a **Password** if you like. Drivers type it when they join; it isn't in the invite link, so you can post the link in public and the password in your drivers' channel.
4. Click **Host a room**, set the circuit, cars, laps or minutes, qualifying, start, rules and race control in the lobby, and share the link.

A code is free whenever nobody is hosting it. If someone else has it open, you're told so; pick another or wait.

Passwords need the game's `https` address and the room server. Rooms paired by the public broker (self-hosted copies without the online backend) can't check a password, so the game refuses to open one rather than open it to anyone.

## During the race

### Race control

Turn on **Race control** in the room's rules and the stewards judge contacts, wrong-way driving, blocking, weaving, brake tests and blue flags on their own, as in the open races. In a private room their calls apply: time penalties are added at the flag, and repeat offenders are sent to the pits or removed.

The host is also the **race director**, with or without the stewards. During a race, open **Multiplayer** from the pause menu and press **Race director** beside a driver:

- **+5 s**, **+10 s**, or a penalty of your own length up to 300 s, added to their race time at the flag.
- **Warning**: shown to the driver, no penalty.
- **Back to the pits**: their car is moved to the pit lane.
- **Disqualify**: their car leaves the road for everyone and they're classified last. The game asks first.

Every call reaches the drivers through the race control feed, marked as the race director's decision, and counts in the official result. The dialog lists the calls you've made for each driver.

### If the host finishes first

The host keeps the official result for the room. A host who takes the flag and leaves the results screen while others are still racing steps out of the race, and the result keeps going: the other finishes, race control and the final classification all still arrive. The room's AI cars are driven by the host's game, though, so they stop once the host steps out: with AI cars in the race, stay on the results screen until they're in. A host who leaves the race before their own flag ends it for everyone, so a race director who doesn't want to drive should still start from the grid and park in the pits.

## After the race

On the results screen, press **Export**:

- **Download JSON**: the whole race in one file (below), for league sites and scripts.
- **Download CSV**: the classification with every lap time, for spreadsheets.
- **Copy for Discord**: a results table to paste into a Discord message.

Export again once the result is final if cars were still running when you first pressed it. The host's file is the fullest: it is the only one with race control's incidents.

## The results file

`librecorsa-results/1` is a JSON file made in the browser. Nothing is uploaded. Readers should ignore fields they don't know; a change that breaks a reader gets a new number.

```json
{
  "format": "librecorsa-results/1",
  "generatedAt": "2026-12-08T20:00:00.000Z",
  "game": { "build": "abc1234", "physics": 9 },
  "session": {
    "type": "race",
    "kind": "room",
    "raceId": "r-123",
    "track": { "id": "spielberg", "name": "Spielberg", "lengthM": 4318 },
    "laps": 20,
    "minutes": null,
    "startType": "standing",
    "gridOrder": "qualifying",
    "carClass": "gt3",
    "collisions": "on",
    "rules": { "preset": "classic", "trackLimits": "auto", "stewards": true },
    "official": true,
    "final": true
  },
  "classification": [
    {
      "position": 1,
      "driver": { "code": "ALP", "name": "Alp" },
      "car": "amg-gt3",
      "grid": 2,
      "status": "finished",
      "laps": 20,
      "timeS": 1812.5,
      "gapS": null,
      "lapsDown": 0,
      "penaltyS": 0,
      "bestLapMs": 89900,
      "lapTimesMs": [92600, 89900],
      "lapValid": [true, true]
    }
  ],
  "calls": [
    { "n": 2, "atS": 120.123, "kind": "time_penalty", "reason": "collision", "driver": "BOB", "other": "CAR", "seconds": 5 }
  ],
  "incidents": [
    {
      "n": 1,
      "atS": 118,
      "kind": "contact",
      "cars": ["BOB", "CAR"],
      "points": { "BOB": 4, "CAR": 0 },
      "calls": [{ "driver": "BOB", "kind": "time_penalty", "reason": "collision", "seconds": 5 }],
      "applied": true
    }
  ]
}
```

### `session`

| Field | Meaning |
|---|---|
| `kind` | `room` for a private room, `open` for an open race. |
| `laps`, `minutes` | A race over laps has `laps` and `minutes: null`. A timed race has `minutes`, and `laps` is the leader's lap count once the time was up. |
| `carClass`, `car` | The room's car rule; `car` only when everyone raced one model. |
| `official` | The classification is the room host's or the race server's. `false` means the exporting player's own timing, before the official result arrived. |
| `final` | No more changes: every car is in, or the classification closed 90 s after the winner. |

### `classification`

One entry per car, in finishing order.

| Field | Meaning |
|---|---|
| `driver` | `code` and `name` as raced; `ai: true` for a room's AI driver. |
| `car` | The car's model id, when known. |
| `grid` | Starting place, 1 for pole. |
| `status` | `finished`, `dnf`, `dq`, or `running` (not final yet). |
| `reason` | For `dnf` and `dq`: `collision`, `wall_impact`, `suspension`, `damage`, `disconnected`, `time_limit`, `track_limits` or `race_control`. |
| `timeS` | Race time at the flag in seconds, penalties included. |
| `gapS` | Behind the winner, for cars on the lead lap. |
| `penaltyS` | Time penalties included in `timeS`. |
| `lapTimesMs` | Each lap's time in milliseconds, lap 1 first. `null` where a lap's time never reached the exporting player. |
| `lapValid` | Which laps were clean, when known (the exporting player's own laps). |

### `calls` and `incidents`

`calls` lists race control's calls, numbered in race order: `investigation`, `nfa`, `warning`, `time_penalty`, `dq`, `pits`, `removed` or `ghost`, with the reason (`collision`, `punt`, `contact`, `wrong_way`, `blocking`, `weaving`, `brake_test`, `incident_limit`, `blue_flag`, or `race_director` for the host's own calls). Drivers are named by code.

`incidents` is in the host's file only: everything the stewards looked at, the incident points they gave, what they called, and whether the call applied.
