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
- A template for a Windows service. It is not used or tested yet.
