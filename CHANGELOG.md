# Changelog

## Unreleased

- Project structure, licence, and a check that keeps private data out of commits.
- A supervisor that starts the recorder, the indexer and the web server as separate programs, restarts the ones that fail or freeze, and stops them in order.
- A settings file that is checked at start, logs with passwords removed, and a status page in Hebrew and English.
- A recorder for UDP multicast and unicast cameras: one-minute MPEG-TS files cut on the clock, new tries after every failure, and a pause when the disk is nearly full.
- A camera file that can be changed while Archivon runs, a state for every camera on the status page, and made-up cameras for trying it.
- An indexer that checks every finished file and enters it in MongoDB, and puts damaged files aside.
- A mover that takes files to local or network storage folders, continues after any interruption, and marks files that an outside cleanup tool deleted.
- Space, daily volume and days until full for every storage folder on the status page.
- Login, roles with permissions, camera groups, and an audit log.
- Screens for users, roles, the audit log, cameras, storage folders and settings. Changes count at once, keep a history, and can be brought back.
- A camera or storage folder can be tried before it is saved, and many cameras can be imported from a CSV file.
- The product's own name and logo.
- An overview, details for each camera, and diagnostics with logs, a restart for each part, and a report without private data.
- RTSP, HTTP, HLS and RTMP cameras, with a name and password. Passwords are kept encrypted and are never shown, logged or written into a command line.
- The camera's answer is named: wrong password, too many connections, unknown stream, certificate, or a kind of video that can't be recorded.
- Alerts on the screen: problems that last are listed until somebody checks them off. The rules can be changed, and alerts can be paused.
- Playback in the browser: search, a timeline that shows gaps, damaged and deleted files, speeds from 0.5× to 16×, and keyboard shortcuts.
- A command that takes over cameras, users and MP4 recordings of an older system, with a report first and an undo. Old recordings play on the same timeline, and their files stay as they are.
- A password can be good for one sign-in, after which a new one must be chosen.
- Fixed: when Archivon started before MongoDB, files were not entered until the next start.
- Fixed: on a very busy computer a part could be ended as frozen while it was still starting.
- Fixed: saving a small file could fail while another program was reading it.
- Fixed: good H.265 files were called damaged in a browser that can't play them.
- A template for a Windows service. It is not used or tested yet.
