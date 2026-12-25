# Operate Archivon

Run the commands in PowerShell, opened with "Run as administrator". `install.ps1` is in the unpacked package, and also in the folder of the installed version.

## Start and stop

```
Stop-Service archivon
Start-Service archivon
```

Stopping takes a few seconds, because Archivon finishes the open recordings and closes its database. Don't end it in the Task Manager. If it happens, up to one minute of each camera can be lost, and the rest is put in order at the next start.

## Update

Open the newer Setup file. Or, without a window, unpack the new ZIP file and run:

```
powershell -ExecutionPolicy Bypass -File .\install.ps1 update
```

It copies the new version beside the old one, makes a backup, and changes over. Recording stops for a few seconds. If the new version doesn't run well within two minutes, the old one comes back by itself and the reason is shown. If the power fails in the middle, run the command again.

**Open pages:** a page that was open during the update notices the new version within about a minute and loads itself again. It waits while somebody types, plays a recording, arranges cameras or uses the full screen. Pages of version 1.1.0 and older can't do this: press Ctrl+F5 once after the update.

The last three versions are kept. To go back by hand, run `update` from the package of the older version.

## Delete old recordings

Without this, a disk fills up and new recordings wait until there is space again.

1. Open the Storage screen as an administrator, and press **Set up** at "Deleting recordings automatically".
2. Choose how many days to keep recordings, and other numbers for single cameras if you want.
3. Press **Show what will be deleted**, read the numbers, and only then agree. **Deleted recordings can't be brought back.**

To delete a range by hand, search for it on the Playback screen and press **Delete this range**.

| Archivon says | What it means |
|---|---|
| The clock has jumped, or the system was off for some days | Check the date and time of the computer first. A wrong year would make every recording look old |
| The folder was added later, or recordings were found | It has recordings that are older than allowed. If they matter, copy them somewhere else before you go on |
| Far more than on a normal day was deleted | Something else fills the disk. Look for it before you go on |
| Deleting makes no space | A network drive often has a recycle bin. Turn it off for this folder, or let it be emptied by itself |
| Only recordings of the last 24 hours are left | The disk is too small for your cameras |
| The files can't be deleted | The user of the network folder needs the right to delete, not only to write |

If another cleanup tool works in the same folder, turn one of the two off.

## Watch live

The server opens a live picture only when it has room, because recording comes first. The Diagnostics screen shows who watches now, how much is open, and what limits it.

| What you see | What to do |
|---|---|
| "The server is busy" | Look at Diagnostics, under "Live". If it is the network card, a faster connection helps, or fewer pictures for each viewer. If it is the processor or the memory, close other programs on the server or add memory |
| "This computer shows 6 cameras smoothly" | The computer of the viewer is too slow for more. Close other programs and tabs, or choose fewer boxes |
| "Delayed" | The picture is older than five seconds. Cameras of the type HLS are always late. Choose RTSP if the camera has it |
| "Delayed, it is not known by how much" | The camera doesn't say when its pieces were made, or its clock is clearly wrong |
| "Not live" | The camera stopped sending. The time below is that of the last picture |
| The picture stutters over wireless | Use a cable, or fewer boxes |

`live.share` and `live.freeMemory` in `app.json` say how much of a network card may be used, and how much memory must stay free. Give more room only when recording stays without gaps.

## Backup

Every night after 3:00, Archivon saves its database, settings, rules, users, camera passwords and certificate in the folder you chose. The last 14 are kept. **Recordings are not included.**

- Put the folder on another disk. A backup on the disk that fails is none.
- **The backups contain the camera passwords and the key to them.** Let only administrators read them.
- The Diagnostics screen shows the last one, and an alert appears when there was none for 36 hours.

| Setting in `app.json` | Meaning |
|---|---|
| `backup.dir` | The folder. `null` turns the backup off |
| `backup.hour` | The hour, 0 to 23, in Israel time |
| `backup.keep` | How many are kept |

Make or check one yourself:

```
$v = 'C:\Program Files\Archivon\versions\' + (Get-Content 'C:\Program Files\Archivon\installed.json' -Raw | ConvertFrom-Json).version
$env:ARCHIVON_CONFIG = 'C:\ProgramData\Archivon\app.json'
& "$v\node\node.exe" "$v\server\src\tools\backup.js"
& "$v\node\node.exe" "$v\server\src\tools\backup.js" --check D:\Backups\archivon-backup-20260102T010000
```

## Restore

Everything that was changed since the backup is replaced, also users and passwords. Recordings are not touched. Files that were recorded after the backup stay in the storage folder but are missing in the list. Press "Find existing recordings" on the Storage screen to list them again.

```
Stop-Service archivon
& "$v\node\node.exe" "$v\server\src\tools\backup.js" --restore D:\Backups\archivon-backup-20260102T010000
Start-Service archivon
```

The backup is checked completely before anything changes. The settings from before are kept in a folder `before-restore-…`.

**On a new computer:** install Archivon with the same storage folders, then stop it and restore. `app.json` is not replaced, because it has the paths and addresses of that computer. The old one is in the backup, in the folder `files`. Try this once before you need it.

## Find a fault

| What you see | What to do |
|---|---|
| The page doesn't open on any computer | `Get-Service archivon`. If it is stopped, start it. If it stops again, read the newest `archivon-supervisor` log and `archivon.err.log` in `C:\ProgramData\Archivon\logs` |
| It opens on the server, at `http://127.0.0.1:8480/`, but not elsewhere | Look at the certificate on the Diagnostics screen, then at the firewall, then whether the name leads to the server: `Resolve-DnsName <name>` |
| The browser warns about the certificate | The file of Archivon's own authority is missing on that computer, or somebody typed another name than the one the certificate is for |
| "This address is not known", although the server answers | The name is missing in `web.network.names` in `app.json`. Add it and restart the service |
| After an update a screen is missing, or the page looks wrong | The browser still shows the page from before. Press Ctrl+F5 |
| Nothing was recorded for hours, for all cameras | The computer was probably asleep. Archivon doesn't keep it awake. Turn sleep off in the power settings of Windows, and on a laptop also for the closed lid |
| A camera is offline | The Cameras screen names the reason. "Wrong password" is tried only every five minutes |
| "The folder has the mark of another installation" | This happens after installing Archivon again. Archivon keeps a small file `.nvr-location` in each storage folder, so that two of them never use the same one. If no other Archivon uses the folder, press "Use this folder" on the Storage screen. Don't delete the file by hand. Its recordings are then listed again |
| Recordings wait in the working folder | The storage folder can't be reached, or the service may not write there. See "Storage folders" in [install.md](install.md) |
| Nobody can sign in | Set a new password: run `users.js password <name>` like `backup.js` above |
| The database doesn't start | Read `mongod.log`. Recording continues without it, and the files are entered later. If the database is damaged, restore the last backup |

For support, download the report on the Diagnostics screen. It has no passwords, names or addresses of cameras.

## The settings file

`C:\ProgramData\Archivon\app.json` is read only at the start. If it has a mistake, Archivon doesn't start and says which line is wrong in `archivon.err.log`.
