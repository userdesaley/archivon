# Install Archivon on a server

This installs Archivon as a Windows service that starts with the computer. To only try it, use the development start in the README instead.

## What you need

- 64-bit Windows 10, Windows Server 2016, or later, and administrator rights
- [FFmpeg](https://ffmpeg.org/download.html) for Windows, with `ffmpeg.exe` and `ffprobe.exe` in one folder
- [MongoDB Community](https://www.mongodb.com/try/download/community) 7 or later. Archivon uses only its program. Its own service is not needed and may be turned off
- At least 5 GB for Archivon, plus a working folder on a fast disk of this computer. A hundred cameras with 1 Mbps need about 45 GB for each hour in which the storage can't be reached
- The right time on the computer, because recordings are named by it

The server needs no internet connection.

## Check the package

The package is not signed, so Windows may warn about it. Compare its fingerprint with the one published beside it:

```
Get-FileHash .\archivon-1.0.0-win-x64.zip
```

Then unpack the ZIP file into a folder on the server.

## Install

Open PowerShell with "Run as administrator", go to the unpacked folder, and let the installer look first. This changes nothing:

```
powershell -ExecutionPolicy Bypass -File .\install.ps1 check
```

When everything is there:

```
powershell -ExecutionPolicy Bypass -File .\install.ps1 install
```

It asks for the working folder, the backup folder, the names people will type, the certificate and the firewall. It then shows everything it will do, and begins only after you typed `install`. At the end it asks for the first administrator. If a step fails, it takes back the ones before it.

| Folder | Content |
|---|---|
| `C:\Program Files\Archivon\` | The program, one folder for each version. The service may only read it |
| `C:\ProgramData\Archivon\` | Settings, passwords, certificate, database, logs, working folder. Only administrators and the service may open it |

The service has an account of its own, `NT SERVICE\archivon`, which has no password and is no administrator.

## The first administrator

If that step was skipped or failed, run this in the administrator window, with the number of the installed version:

```
$v = 'C:\Program Files\Archivon\versions\1.0.0'
$env:ARCHIVON_CONFIG = 'C:\ProgramData\Archivon\app.json'
& "$v\node\node.exe" "$v\server\src\tools\users.js" add
```

## The certificate

Other computers can open Archivon only with HTTPS.

- **If your organisation gives out certificates, use one of those.** It must be for the name that people type. Give the installer the PFX file, or the certificate and key as PEM files. When you replace the files later, Archivon takes the new ones within seconds, without a restart.
- **Otherwise Archivon makes its own.** Browsers trust it only after you installed the file `C:\Program Files\Archivon\for other computers\archivon-authority.crt` once on each computer, as a "Trusted Root Certification Authority". It can vouch only for the names of this server, not for any other website. It is renewed by itself.

Never teach people to click a browser warning away. They would do the same when somebody really listens.

## Storage folders

Add them on the Storage screen. The service needs the right to write there:

- **A folder on this computer:** `install.ps1 allow D:\Recordings`
- **A network folder in a domain:** give the computer account of the server, such as `ORG\SERVER$`, the right to change files, in the share and in the folder.
- **A network folder that wants a name and password:** use an ordinary account for the service. `install.ps1 account ORG\archivon` gives it the rights it needs here. Then enter the account and its password yourself in `services.msc`, on the page "Log On" of the service, and restart the service.

## Virus scanners

Scanners that check every new file slow recording down and can hold files. Ask whoever is responsible whether the working folder and `C:\ProgramData\Archivon\database` may be left out. Decide this together, because it is also a gap.

## Remove

```
powershell -ExecutionPolicy Bypass -File .\install.ps1 remove
```

This removes the service, the firewall rule and the program. Settings, users and the database stay unless you choose otherwise. **Recordings, the working folder and backups always stay.**
