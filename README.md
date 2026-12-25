<img src="brand/logo-256.png" alt="" width="96" align="right">

# Archivon

Archivon records many camera streams around the clock, plays them back in the browser, and shows up to 16 of them live. It runs on Windows as one service. The interface is in Hebrew and English.

![A tour of Archivon in a minute and a half: signing in, adding a camera, live, playback, alerts and storage](docs/pictures/tour.webp)

![סיור בארכיבון בדקה וחצי: כניסה, הוספת מצלמה, תצוגה חיה, ניגון הקלטות, התראות ואחסון](docs/pictures/tour-he.webp)

> **Good to know:** Archivon was tested with up to 30 made-up cameras at once. A network drive was tried once. It has not had a long run with real cameras yet, or a hundred cameras, and the live view was tried with made-up cameras only. Try it with yours before you rely on it.

> **You use Archivon at your own risk.** It comes without any warranty, and nobody is liable for missing recordings or any other damage. You are also responsible for what you record. By downloading, installing or using it you accept the [terms of use](TERMS.md) · [תנאי שימוש](TERMS.md#תנאי-שימוש).

![Live: one large and five small cameras](docs/pictures/live.png)

![Playback: a recording with its timeline](docs/pictures/playback.png)

| Overview | Cameras |
|---|---|
| ![All cameras with their state](docs/pictures/overview.png) | ![The list of cameras](docs/pictures/cameras.png) |
| **Storage, in the light theme** | **In Hebrew** |
| ![A storage folder and its free space](docs/pictures/storage.png) | ![Playback in Hebrew](docs/pictures/playback-he.png) |

The cameras and pictures here are made up.

## What it will and will not do

- Record RTSP, UDP, HTTP, HLS and RTMP sources in segments of about one minute. The video must be H.264 or H.265 and is not converted.
- Find and play recordings on a timeline.
- Show the health of every source and how much disk space is left.
- Delete old recordings, if you want it: after a number of days, and the oldest first when a disk gets full. This is off until an administrator turns it on.
- Show up to 16 cameras live, in layouts that every user arranges and saves. A picture that is late says so.

## Install it on a server

Archivon comes as one Setup file. It includes FFmpeg and fetches MongoDB by itself. It runs as a Windows service with HTTPS, a nightly backup, and updates that go back by themselves when something is wrong.

**Nothing has to be installed first:** no Node.js, no FFmpeg, no MongoDB.

- [Install](docs/install.md): what you need, the installer, certificates, storage folders
- **[Install it without internet](docs/offline.md)** · [בלי אינטרנט](docs/offline.md#עברית): two files to carry over
- **[Open it from other computers](docs/other-computers.md)** · [ממחשבים אחרים](docs/other-computers.md#עברית): the address, HTTPS, and how to bring the certificate to them
- [Operate](docs/operate.md): updates, backup and restore, finding a fault

## Try it and develop

You need Windows, Node.js 22.15 or later, and MongoDB 8 installed. `npm run release` once fetches the FFmpeg that Archivon ships; until then, and for the made-up cameras of the tests, it is found in the folders of `PATH`, where it needs x264.

```
cd server
npm run setup
npm run dev
```

In a second window, add the first administrator. The password is asked for and not shown:

```
npm run users -- add
```

Then open http://127.0.0.1:8480 and sign in. Press Ctrl+C in the first window to stop.

The first run creates `.dev-data/` with the settings file, the logs, the recordings and a small database of its own. Git ignores that folder. The development start never uses a MongoDB service that runs on this computer.

The development start accepts connections from the same computer only, because without HTTPS a password could be read on the network.

### Try it without cameras

In a second window:

```
npm run fake-cameras
```

This starts three made-up cameras that send only inside your computer, and writes them to the camera file if there is none. Type 1, 2 or 3 and Enter to stop or start one, and watch its state on the page.

## Screens

| Screen | Does |
|---|---|
| Overview | Shows the cameras by state, how much of the last hour was recorded, and what needs attention |
| Live | Shows 1 to 16 cameras now. Everybody arranges and saves layouts of their own |
| Playback | Finds and plays recordings |
| Alerts | Lists problems that lasted for a while, until somebody checks them off |
| Cameras | Adds, tries, changes, restarts and removes cameras, and imports many from a CSV file |
| Storage | Adds and checks storage folders, compares them with the database, and confirms a large deletion |
| Users, Roles | Who may sign in, what they may do, and which cameras they see |
| Audit log | Who did what, and when |
| Settings | Signing in, limits, and the product's own name and logo |
| Diagnostics | The parts of the system, versions, logs, and a report for support without private data |

Cameras, storage folders and settings keep a history, and an earlier version can be brought back.

### Live

Drag cameras into the boxes, or choose a box and then a camera, and save the layout under a name. It is open again after the next sign-in. Watching live has a permission of its own; at first every role that may watch recordings has it.

- **Only what is shown is open.** After a change from 16 boxes to one, one picture is left, in the browser and on the server. A hidden page closes all of them after half a minute.
- **The cameras notice nothing.** The live picture is read from the file that is being recorded, so there is no second connection to the camera, and nothing is converted. It is usually one to three seconds late.
- **A picture that is five seconds late or more says how late it is,** in a white strip below it. Cameras of the type HLS send pieces and are always late. When a camera doesn't say when a piece was made, the strip says that the delay is not known.
- **There is no fixed number of viewers.** Archivon measures its processor, memory and network cards, and recording comes first. When there is no room, further pictures wait and say so. The browser finds out in the same way how many pictures it shows smoothly.
- **The picture comes over the network as the camera sends it.** Sixteen cameras of 4 Mbps are 64 Mbps for each viewer. Wireless is often too slow for that.

### Alerts

Archivon notices by itself when, for example, a camera stays offline, a disk fills up, or a storage folder can't be reached. The number of unchecked alerts is in the menu on every page. Nothing is sent: no e-mail and no messages.

- An alert ends by itself when the problem is gone, and stays in the list until somebody checks it off.
- Cameras that fail together share one alert. One that comes and goes makes one, not many.
- Each rule can be changed or turned off, and alerts can be paused for 1, 4 or 24 hours.
- Archivon can't tell when the whole computer is off.

### Import cameras

Save the list in Excel as CSV. The first line has the names of the columns, in English or Hebrew and in any order:

```
name,address,port,folder,groups,network card,audio,enabled
North gate,233.252.0.10,5000,gate-north,"north;gates",192.0.2.20,no,yes
```

For the other types the address is complete, such as `rtsp://192.0.2.10:554/stream1`, and needs no port. There are also columns for `user`, `password` and `transport`. Delete a file with passwords after the import.

Name and address are needed, and for UDP cameras the port. A preview shows the mistakes in each line, and only good lines are added.

## Users

Users are managed on the screen. The command is for the first administrator, and for the case that nobody can sign in any more.

| Command, after `npm run users --` | Does |
|---|---|
| `add [name] [role]` | Adds a user. The first one becomes an administrator |
| `list` | Shows users and roles |
| `password <name>` | Sets a new password and ends the sessions of this user |
| `role <name> <role>` | `administrator`, `superuser` or `user` |
| `disable <name>`, `enable <name>` | |
| `groups <role> <a,b>` or `all` | Lets a role see only the cameras of these groups |
| `audit [count]` | Shows the latest entries of the audit log: signing in, failed tries, changes to users, and who played what |

A user must sign in again after 12 hours without use, and after 7 days in any case. After 5 wrong passwords for a name, or 20 from one computer, the next try has to wait, longer each time.

## Cameras

The screen keeps the cameras in `sources.json` in the data folder. You may also edit the file; the change then appears in the history:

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
| `protocol` | `udp-multicast`, `udp-unicast`, `rtsp`, `http`, `hls` or `rtmp` |
| `url` | RTSP, HTTP, HLS and RTMP: the complete address, without name and password |
| `user` | The name at the camera. The password is set on the screen |
| `transport` | RTSP only: `tcp` or `udp`. Default: `tcp` |
| `anyCertificate` | HTTP and HLS: `true` accepts an HTTPS certificate that nobody vouches for. Default: `false` |
| `address` | UDP only. Multicast: the address of the group. Unicast: this computer's own address, to which the camera sends |
| `port` | UDP only: the port of the stream |
| `networkCard` | Multicast only: the address of the network card that receives the stream. Without it Windows chooses |
| `audio` | `true` records sound too. Default: `false` |
| `enabled` | `false` stops recording this camera. Default: `true` |
| `groups` | A list such as `["north"]`. Roles can be limited to groups |
| `location` | The `id` of a storage folder. Without it the default folder is used |
| `preset` | `lan` tries again after 5 seconds without data, `wan` after 15. Default: `lan` |

### Good to know about the types

- **Passwords** are kept encrypted in `secrets.json`, with the key in `state/secrets.key`. Back up both or none: without the key the passwords must be typed again. A password belongs to one camera address and is never sent to another computer.
- **A wrong password** is tried only every five minutes, because many cameras lock themselves.
- **HLS** arrives in pieces, so recorded times are later than reality, usually by about the length of one piece.
- **RTMP:** Archivon fetches from an address. Devices can't send to it by themselves.
- **H.265** is recorded. Chrome and Edge usually play it, Firefox does not.

Changes apply while Archivon runs, and only to the cameras that changed. If the file has a mistake, the last good list stays in use and the recorder's log says what is wrong.

## Storage folders

The screen keeps the storage folders in `locations.json` in the data folder. You may also edit the file:

```json
[
  {
    "id": "0b8e6c1e-4f0a-4c55-8a5f-2f6f1c9d1a01",
    "name": "Local disk",
    "root": "D:\\Recordings",
    "default": true,
    "cleanupDays": 14
  }
]
```

| Field | Meaning |
|---|---|
| `id` | Any UUID. It never changes |
| `root` | A complete local folder or a network path. Without `login`, access comes from the account that runs Archivon |
| `login` | The user of a network folder. The password is set on the screen and kept encrypted in `folder-secrets.json` |
| `default` | Exactly one folder has `true` |
| `cleanupDays` | How long your own cleanup tool keeps files. Only for display: the page says whether the disk is large enough |

A file is called, for example, `gate-north\2026-12-18\gate-north_20261218T213000+0200.ts`. The time is Israel time, and the offset keeps the repeated hour in October apart.

### Deleting recordings

**Archivon deletes nothing by itself until an administrator turns it on** on the Storage screen. Before that, it shows how many recordings would go, how large they are, and how new the newest one is.

- **After a number of days,** with other numbers for single cameras.
- **When a disk gets full,** the oldest recordings of that folder go first. Suggested: when less than 5 % or 20 GB is free.
- **By hand,** on the Playback screen: a camera and a range. Administrators may do this at first; the permission "Delete recordings" can be given to other roles.

**A deleted recording can't be brought back.** Automatic deletion never touches recordings of the last 24 hours, files that Archivon did not record, folders without its mark, or recordings of an older system. It stops and asks when something looks wrong: the clock has jumped, old recordings were just found or added, far more than on a normal day would go, or deleting makes no space, as with a network drive that has a recycle bin. Every deletion is in the audit log.

The rules are in `deletion.json`. A change in the file counts only after somebody has opened and saved the rules on the screen.

**If you use another cleanup tool** instead: use only one of the two in a folder. Let it work in the storage folder, never in the working folder, and include `.ts` files. Archivon compares the folder with its database every 6 hours and marks what is gone. It marks nothing when the folder can't be reached, when the file `.nvr-location` in it is missing or wrong, or when more than 20 % is missing at once. If that was on purpose, confirm it on the storage screen. A folder of an earlier installation can be taken over there, too, and its recordings are listed again.

## Take over an older recording system

Archivon can take over the data of the system it replaces: cameras from `streams.json`, users from `users.json`, and MP4 recordings named like `gate_20260715_080000.mp4` in one folder for each camera. The old system is only read. Nothing in it is written, moved or deleted.

```
npm run takeover -- --recordings D:\OldArchive --streams C:\copy\streams.json --users C:\copy\users.json
```

This only looks, and writes a report into `reports/` in the data folder. Read it, then run the same again with `--apply`. Archivon must be running, because the command needs its database. `--undo` removes what was taken over.

- **Recordings** can be watched at once. Archivon then measures them one by one, which can take hours. The times come from the files: the moment in which Windows last changed a file, checked against its name. If somebody copied the files without keeping that moment, the name counts, read as Israel time.
- **Cameras** are added switched off. One with the same address and port as a camera in Archivon is linked to it.
- **Users** keep their password for one sign-in and must then choose a new one. Who still has a standard password is not taken over.
- The command can be stopped and run again. Nothing is entered twice.

## Settings

`app.json` in the data folder. See [config/app.example.json](config/app.example.json). What is changed on the settings screen is kept in `settings.json` and counts before `app.json`. The address, port, database and program folders can be set only in `app.json`.

| Setting | Meaning |
|---|---|
| `recorder.ffmpegDir` | The folder of `ffmpeg.exe`. `null` uses the one that comes with Archivon, or else looks in the folders of `PATH` |
| `recorder.workDir` | Where recordings are written. It must be on this computer |
| `recorder.minFreeGb` | Below this much free space, recording pauses. It continues by itself when there is space again. Nothing is copied to a storage folder with less free space either |
| `database.uri` | The database, such as `mongodb://127.0.0.1:27017/archivon`. `null`: files stay in the working folder |
| `database.own` | Instead of `uri`: Archivon runs a MongoDB of its own. `mongod` is the path of the program, `port` is 27217 unless you set another |
| `web.port` | The port on this computer, without HTTPS. Other computers never reach it |
| `web.network` | For other computers, always with HTTPS: `port`, `names` (what people type), and `certificate`. That is `"own"`, or `{"pfx": "…", "passphrase": "…"}`, or `{"cert": "…", "key": "…"}`. Without `web.network` only this computer can open Archivon |
| `backup.dir`, `backup.hour`, `backup.keep` | The folder for nightly backups, the hour, and how many stay. `null` as the folder: no backup |
| `access.idleHours`, `access.maxDays` | When a user must sign in again |
| `access.auditPlayback` | `false`: don't note who played what |
| `access.auditDays` | How long the audit log is kept |
| `live.share` | How full a network card may be, in percent, when one more live picture is opened. Default: 75, and half of that for wireless |
| `live.freeMemory` | How much memory must be free, in percent, when one more live picture is opened. Default: 15 |
| `alerts.keepDays` | How long alerts that have ended are kept |
| `storage.checkHours` | How often the storage folders are compared with the database |
| `storage.missingEntryDays` | After this many days the database entry of a missing file is removed. `0` keeps it |

## Develop

| Command, in `server/` | Does |
|---|---|
| `npm test` | Runs all tests, in about ten minutes. The last part, `npm run test:installer`, builds the package and installs, updates and removes it without touching Windows. They start small databases of their own. Use PowerShell or Command Prompt: some terminals block Ctrl+C, and one check is then skipped |
| `node test/soak.mjs 30 10` | Records 30 made-up cameras for 10 minutes, checks that nothing is missing in the storage folder, and measures the load |
| `npm run test:browsers` | Signs in, searches, plays, watches live and uses every screen in a hidden Chrome window, in about nine minutes. `BROWSERS=Edge,Firefox` chooses others |
| `node test/soak.mjs 30 5 0 old` | The same while 3000 files of an older system are taken over |
| `node test/soak.mjs 30 5 0 mixed` | The same with cameras of all types, while others have a wrong password or come and go |
| `node test/soak.mjs 30 5 25 changes` | The same with 25 viewers, while other cameras are added, changed and removed |
| `node test/soak.mjs 8 10 6 live` | Six viewers and a Chrome window watch live and change the layout all the time. For a long run, choose 180 minutes |
| `HTTPS=1 node test/soak.mjs 30 5 25` | The same with viewers who come over HTTPS |
| `npm run release` | Makes the Setup file and the ZIP file in `dist/`, and puts the source code of FFmpeg beside them. The first time it fetches Node.js, WinSW, FFmpeg and Inno Setup and compares their fingerprints |
| `npm run lint` | Looks for mistakes in the code |
| `npm run check-clean` | Looks for passwords, real addresses and other things that must not be published |

Turn on the commit check once after cloning:

```
git config core.hooksPath .githooks
```

## How it is built

A supervisor starts four separate programs, so a problem in one does not stop the others. On a server it also starts the database first and stops it last:

| Part | Task |
|---|---|
| `recorder` | Records the sources, with one FFmpeg for each |
| `indexer` | Checks finished files and enters them in the database. Damaged ones are put aside and kept |
| `mover` | Moves files to the storage folders and watches those folders. It is separate, because a dead network server can hold up every file operation of a program |
| `web` | Serves the interface, checks every request, and delivers the recordings and the live pictures |

The interface is in `ui/`, written with Vue. `npm run dev` builds it into `server/public/` when something changed.

## Licence

MIT. See [LICENSE](LICENSE).

The package contains FFmpeg under the LGPL version 3 and other software, listed in `THIRD-PARTY-NOTICES.txt`. **Whoever publishes a release must offer the source code of exactly this FFmpeg beside it.** `npm run release` puts it into `dist/`. MongoDB is not in the package: the installer gets it from MongoDB, under the SSPL.
