# Archivon

Archivon records many camera streams around the clock and plays them back in the browser. It runs on Windows as one service. The interface is in Hebrew and English.

> **Early development.** Archivon records UDP cameras and shows how each one is doing. It can't play recordings yet, and it keeps them in a working folder that nothing empties.

## What it will and will not do

- Record RTSP, UDP, HTTP, HLS and RTMP sources in segments of about one minute. Today: UDP.
- Find and play recordings on a timeline.
- Show the health of every source and how much disk space is left.
- It has no live view, and it never deletes recordings.

## Run it

You need Windows, Node.js 22.13 or later, and FFmpeg in a folder of `PATH`.

```
cd server
npm ci
npm run dev
```

Open http://127.0.0.1:8480. Press Ctrl+C to stop.

The first run creates `.dev-data/` with the settings file, the logs and the recordings. Git ignores that folder. There is no login yet, so Archivon accepts connections from the same computer only.

### Try it without cameras

In a second window:

```
npm run fake-cameras
```

This starts three made-up cameras that send only inside your computer, and writes them to the camera file if there is none. Type 1, 2 or 3 and Enter to stop or start one, and watch its state on the page.

## Cameras

Cameras are listed in `sources.json` in the data folder:

```json
[
  {
    "id": "3f0c9a52-7a5e-4c1b-9d55-0d0c5d1f7a10",
    "slug": "gate-north",
    "name": "North gate",
    "protocol": "udp-multicast",
    "address": "233.252.0.10",
    "port": 5000,
    "networkCard": "192.0.2.20"
  }
]
```

| Field | Meaning |
|---|---|
| `id` | Any UUID. It never changes |
| `slug` | The folder name: small letters, digits and hyphens. It never changes |
| `name` | The name on the screen. Change it whenever you like |
| `protocol` | `udp-multicast` or `udp-unicast` |
| `address` | Multicast: the address of the group. Unicast: this computer's own address, to which the camera sends |
| `port` | The port of the stream |
| `networkCard` | Multicast only: the address of the network card that receives the stream. Without it Windows chooses |
| `audio` | `true` records sound too. Default: `false` |
| `enabled` | `false` stops recording this camera. Default: `true` |
| `preset` | `lan` tries again after 5 seconds without data, `wan` after 15. Default: `lan` |

Changes apply while Archivon runs, and only to the cameras that changed. If the file has a mistake, the last good list stays in use and the recorder's log says what is wrong.

## Settings

`app.json` in the data folder. See [config/app.example.json](config/app.example.json).

| Setting | Meaning |
|---|---|
| `recorder.ffmpegDir` | The folder of `ffmpeg.exe`. `null` looks in the folders of `PATH` |
| `recorder.workDir` | Where recordings are written. It must be on this computer |
| `recorder.minFreeGb` | Below this much free space, recording pauses. It continues by itself when there is space again |

## Develop

| Command, in `server/` | Does |
|---|---|
| `npm test` | Runs all tests, in about a minute and a half. Use PowerShell or Command Prompt: some terminals block Ctrl+C, and one check is then skipped |
| `node test/soak.mjs 30 10` | Records 30 made-up cameras for 10 minutes, checks that nothing is missing, and measures the load |
| `npm run lint` | Looks for mistakes in the code |
| `npm run check-clean` | Looks for passwords, real addresses and other things that must not be published |

Turn on the commit check once after cloning:

```
git config core.hooksPath .githooks
```

## How it is built

A supervisor starts three separate programs, so a problem in one does not stop the others:

| Part | Task |
|---|---|
| `recorder` | Records the sources, with one FFmpeg for each |
| `indexer` | Will check finished files and add them to the index |
| `web` | Serves the interface |

## Licence

MIT. See [LICENSE](LICENSE).
