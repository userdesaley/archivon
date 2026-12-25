# Install Archivon

## The simple way: one file

1. Open `Archivon-Setup-….exe`. Windows warns about an unknown publisher, because the file is not signed. Compare its fingerprint first, see below.
2. Choose the language, the folder for recordings, and who may open Archivon, and make the administrator account.
3. Click "Install". Archivon then opens in the browser, at `http://127.0.0.1:8480/`.

A small icon near the clock shows whether it runs: blue is good, grey is stopped. Windows may keep it behind the small arrow; drag it out if you want to see it always, or behind the arrow if it is in the way. If the icon is gone, open Archivon from the Start menu, and it comes back. The recording doesn't depend on it.

Nothing else has to be installed. FFmpeg is included. MongoDB, the database, is downloaded from its makers during the installation, about 30 MB.

**You need** 64-bit Windows, administrator rights, 5 GB for Archivon, and a disk for the recordings. Windows 11 and Windows Server 2022 are what MongoDB names for this version. On other computers the installer tries the database first, and says so when it doesn't run.

**Without internet:** carry over two files, the Setup file and the ZIP file of MongoDB. See [Install Archivon without internet](offline.md).

**Update:** open the newer Setup file. It makes a backup, changes over, and returns to the old version by itself when something is wrong.

**Remove:** in the Windows list of apps. Recordings always stay. It asks whether everything else should go too: settings, users, database, logs and backups.

### Compare the fingerprint

```
Get-FileHash .\Archivon-Setup-*.exe
```

It must be the same as in the file `.sha256` beside the download.

---

## For administrators: the ZIP file

The same package without a window, for servers without a screen and for other answers than the Setup file offers, such as a certificate of your organisation. Unpack it into a folder on the server.

## Install

Open PowerShell with "Run as administrator", go to the unpacked folder, and let the installer look first. This changes nothing:

```
powershell -ExecutionPolicy Bypass -File .\install.ps1 check
```

When everything is there:

```
powershell -ExecutionPolicy Bypass -File .\install.ps1 install
```

It uses an installed MongoDB 7 or later when there is one, and otherwise downloads it. An existing MongoDB service is never touched. The right time on the computer matters, because recordings are named by it.

It asks for the working folder, the backup folder, the names people will type, the certificate and the firewall. It then shows everything it will do, and begins only after you typed `install`. At the end it asks for the first administrator. If a step fails, it takes back the ones before it.

| Folder | Content |
|---|---|
| `C:\Program Files\Archivon\` | The program, one folder for each version. The service may only read it |
| `C:\Program Files\Archivon\mongodb\` | The database program, when the installer fetched it |
| `C:\ProgramData\Archivon\` | Settings, passwords, certificate, database, logs, working folder. Only administrators and the service may open it |

The service has an account of its own, `NT SERVICE\archivon`, which has no password and is no administrator.

## The first administrator

If that step was skipped or failed, run this in the administrator window:

```
$v = 'C:\Program Files\Archivon\versions\' + (Get-Content 'C:\Program Files\Archivon\installed.json' -Raw | ConvertFrom-Json).version
$env:ARCHIVON_CONFIG = 'C:\ProgramData\Archivon\app.json'
& "$v\node\node.exe" "$v\server\src\tools\users.js" add
```

## The certificate

Other computers can open Archivon only with HTTPS. [Open Archivon from other computers](other-computers.md) explains it step by step, also how to bring the certificate to them and how to turn it on later.

- **If your organisation gives out certificates, use one of those.** It must be for the name that people type. Give the installer the PFX file, or the certificate and key as PEM files. When you replace the files later, Archivon takes the new ones within seconds, without a restart.
- **Otherwise Archivon makes its own.** Browsers trust it only after you installed the file `C:\Program Files\Archivon\for other computers\archivon-authority.crt` once on each computer, as a "Trusted Root Certification Authority". It can vouch only for the names of this server, not for any other website. It is renewed by itself.

Never teach people to click a browser warning away. They would do the same when somebody really listens.

## Storage folders

Add them on the Storage screen. The service needs the right to write there:

- **A folder on this computer:** `install.ps1 allow D:\Recordings`
- **A network folder that wants a name and password:** type the path, such as `\\<server>\<folder>`, on the Storage screen. Fields for the user name and password appear. The user must be allowed to write there, in the share and in the folder, and also to delete if Archivon should delete old recordings. `DOMAIN\user` works too. Then press "Check folder".
- **A network folder in a domain, without a password:** leave the user name empty, and give the computer account of the server, such as `ORG\SERVER$`, the right to change files.

Use the complete path, not a letter such as `Z:`. A drive letter belongs to the person who signed in to Windows, and the service can't see it.

The password is kept encrypted and is never shown again. After a wrong one Archivon waits five minutes before the next try, because servers lock an account after a few. Windows allows only one user for each server at the same time, so all folders on one server need the same user.

The way with `install.ps1 account` still works, for organisations that want the whole service to run with an account of theirs.

## Installing again

**To keep everything,** answer "No" when the removal asks whether to delete the other folders. The next installation then takes up the settings, users, storage folders and the list of recordings.

**After a completely new installation,** add the storage folder again on the Storage screen. If it says that the folder has the mark of another installation, press **Use this folder**. Archivon keeps a small file, `.nvr-location`, in each storage folder, so that two of them never record into the same one. Confirm only when no other Archivon uses the folder. No recording is deleted or changed.

**The recordings come back by themselves.** Archivon looks through the folder when you add it or take it over, and lists what it finds. This also works at any time with **Find existing recordings** on the Storage screen.

- The recordings can be watched at once. Archivon then measures each file in the background, which can take hours with many thousands. New recordings always go first.
- They belong to the camera with the same **folder name**, such as `gate-north`. So give a camera the same folder name as before when you add it again. Until then, its recordings are on the Playback screen under the folder name. When you add the camera later, they join it.
- Only administrators and users who may see all cameras see recordings that belong to no camera.
- Users, settings and cameras do not come back this way. For those, restore a backup, see [Operate Archivon](operate.md).

## Virus scanners

Scanners that check every new file slow recording down and can hold files. Ask whoever is responsible whether the working folder and `C:\ProgramData\Archivon\database` may be left out. Decide this together, because it is also a gap.

## Remove

```
powershell -ExecutionPolicy Bypass -File .\install.ps1 remove
```

This removes the service, the firewall rule and the program. Then it asks about the rest: settings, users, database, logs, backups and the working folder. If you agree, all of it is deleted and can't be brought back. To keep a backup, copy it somewhere else first.

**Recordings and storage folders always stay.** Recordings that were not stored yet, perhaps because a network folder was away, are first moved into a storage folder on this computer, into a folder called `not sorted …`. If there is none, they stay in the working folder, and the removal says so. Files that are not from Archivon are never deleted.
