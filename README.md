# Archivon

Archivon records many camera streams around the clock and plays them back in the browser. It runs on Windows as one service. The interface is in Hebrew and English.

> **Early development.** The program starts, watches and stops its parts and shows a status page. It does not record yet.

## What it will and will not do

- Record RTSP, UDP, HTTP, HLS and RTMP sources in segments of about one minute.
- Find and play recordings on a timeline.
- Show the health of every source and how much disk space is left.
- It has no live view, and it never deletes recordings.

## Run it

You need Windows and Node.js 22.13 or later.

```
cd server
npm ci
npm run dev
```

Open http://127.0.0.1:8480. Press Ctrl+C to stop.

The first run creates `.dev-data/` with the settings file and the logs. Git ignores that folder. There is no login yet, so Archivon accepts connections from the same computer only.

## Develop

| Command, in `server/` | Does |
|---|---|
| `npm test` | Runs all tests, in about half a minute. Use PowerShell or Command Prompt: some terminals block Ctrl+C, and one check is then skipped |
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
| `recorder` | Records the sources |
| `indexer` | Checks finished files and adds them to the index |
| `web` | Serves the interface |

## Licence

MIT. See [LICENSE](LICENSE).
