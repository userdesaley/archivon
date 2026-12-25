# Changelog

## 1.1.4

- Setup no longer gives up when the clock of the computer jumps during the installation, as on a virtual machine that corrects its time. When it does fail, the copy of the logs also says why.
- Playback shows a new camera name at once, also on a page that is already open.
- A removed camera is marked in the search of Playback, stands at the end of the list, and disappears when its last recording is gone.

## 1.1.3

- The icon near the clock has no "Hide" any more, because it didn't come back until the next sign-in. Windows can put it behind the small arrow.
- Opening Archivon from the Start menu also brings the icon back if it is gone.

## 1.1.2

- Archivon can be installed again after it was removed together with its settings. Setup refused because of the backups that stay. They stay in place, and an installation that fails doesn't touch them.
- When files of somebody else are in the data folder, Setup names them.
- Removing Archivon can now delete all of its folders, also the backups and the working folder. It asks first. Recordings and storage folders always stay, and recordings that still wait are moved into a storage folder.

## 1.1.1

- The check mark of an alert had a black background and its word was below it. It looks as before again.
- An open page notices an update of Archivon and loads itself again, but not while somebody types, plays a recording, arranges cameras or uses the full screen. This works from the update after this one.
- The guide says what to do when a page looks wrong after an update, and that nothing is recorded while the computer sleeps.

## 1.1.0

- A new screen, Live: 1, 4, 9, 16 or 1 large and 5 small boxes. Everybody arranges the cameras with mouse, finger or keyboard, and saves layouts under a name. The last one opens again by itself.
- A live picture that is five seconds late or more says how late it is. One that stopped is dark and says since when.
- Only the pictures that are shown are open. The server measures its own processor, memory and network, and lets further pictures wait before recording could suffer.
- The live picture is read from the file that is being recorded. Cameras get no second connection.
- A new permission, "Watch live". Every role that may watch recordings gets it once with the update. An administrator can take it away.
- Buttons between Live and Playback keep the camera.
- Diagnostics shows who watches live now and what limits it.
- The terms of use say that nobody's safety may depend on a live picture.

## 1.0.6

- Deleting recordings, if an administrator turns it on: after a number of days, with other numbers for single cameras, and the oldest first when a disk gets full. The screen shows first what will be deleted.
- Deleting a range of one camera by hand, on the Playback screen, with a new permission that only administrators have at first.
- Deleting stops and asks when the clock has jumped, old recordings were found or added, far more than usual would go, or no space is gained. There is an alert for it.
- The terms of use say that deleted recordings can't be brought back.

## 1.0.5

- Recordings of an earlier installation are found in the storage folder and listed again, by themselves when the folder is added or taken over, or with "Find existing recordings" on the Storage screen.

## 1.0.4

- Fixed: after a new installation, Archivon refused the storage folders of the earlier one. They can now be taken over on the Storage screen, and removing Archivon with its settings frees them.
- Fixed: a folder that was taken off the list and added again was refused.

## 1.0.3

- Fixed: letting other computers in failed after the access had been switched off before.
- The address of the real network card is suggested first, then those for virtual computers. Addresses that change with every start of Windows are left out.

## 1.0.2

- "Archivon network access" in the Start menu and at the icon near the clock: let other computers in or keep them out, and see the address and the certificate file, without editing a file.
- Fixed: during the installation Windows asked whether "node.exe" may use the network.

## 1.0.1

- Network folders with a user name and password, typed on the Storage screen. Before, the service could not write to most network drives.
- The Storage screen says what is wrong: a wrong password, no rights, a server that can't be reached, or a drive letter that a service can't see.
- An update also works when Archivon was stopped.
- A path that was pasted with invisible signs is cleaned.

## 1.0.0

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
- HTTPS for other computers, with a certificate of the organisation or one that Archivon makes and renews. New certificates are used without a restart.
- A database of its own with a password, started first and stopped last.
- One Setup file in Hebrew and English that installs everything, updates, and removes. FFmpeg is included, and MongoDB is fetched and checked by the installer.
- An icon near the clock that shows whether Archivon runs, and opens it.
- Terms of use: everybody uses Archivon at their own risk.
- A page with the licences of the software that Archivon uses.
- A backup every night, checked after it is written, and a command that restores it.
- A package for servers with an installer that looks first, asks, and takes its steps back when one fails. Updates return to the old version by themselves when the new one doesn't run well.
- Alerts for a certificate that ends soon and for a backup that is missing.
- Fixed: a cleanup tool that worked during the comparison of a folder could look like many missing files.
- Fixed: "Compare now" was lost when a comparison was already running.
