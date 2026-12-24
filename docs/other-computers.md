# Open Archivon from other computers

[עברית](#עברית)

Other computers need no installation, only a browser and, once, a small certificate file.

| Where | Address |
|---|---|
| On the computer with Archivon | `http://127.0.0.1:8480/` |
| On other computers in the same network | `https://<name of that computer>:8443/`, or with its IP address, such as `https://192.0.2.10:8443/` |

Write `https`, not `http`. Everybody signs in with a user of their own, which an administrator adds on the Users screen.

**The name** of the computer is shown by the command `hostname`, and its IP address by `ipconfig`. If you use the IP address, let your router always give that computer the same one. Otherwise the address and the certificate stop working when it changes.

## 1. Allow other computers

**During the installation,** choose "Other computers in this network too". The Setup then turns on HTTPS, makes a certificate, and opens the Windows firewall for the local network. Continue with step 2.

**Later,** if you chose "Only this computer":

1. Open Notepad with "Run as administrator", and open `C:\ProgramData\Archivon\app.json`. Keep a copy of the file.
2. Add `network` inside `web`. Mind the comma before it. Put in the name and IP address of this computer, in small letters:

```json
"web": {
  "host": "127.0.0.1",
  "port": 8480,
  "basePath": "/",
  "network": {
    "port": 8443,
    "names": ["nvr-pc", "192.0.2.10"],
    "certificate": "own"
  }
}
```

3. In PowerShell, opened with "Run as administrator", open the firewall for the local network and restart Archivon. Recording stops for a few seconds:

```powershell
New-NetFirewallRule -DisplayName 'Archivon for other computers' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8443 -RemoteAddress LocalSubnet
Restart-Service archivon
```

If Archivon doesn't start any more, the file has a mistake. `C:\ProgramData\Archivon\logs\archivon.err.log` names it.

## 2. Bring the certificate to the other computers

Archivon makes its own certificate. Another computer trusts it only after you installed one file there. Until then the browser shows a warning.

**The file** is on the computer with Archivon:

- `C:\Program Files\Archivon\for other computers\archivon-authority.crt`, when other computers were allowed during the installation
- `C:\ProgramData\Archivon\certificate\authority.crt`, when you allowed them later

> **Copy only this `.crt` file.** Never give anybody a file that ends with `.key`. With it, somebody could pretend to be your Archivon.

Bring it over on a USB stick or through a shared folder that only you can write to. Then, on each other computer:

1. Double-click the file, and choose **Install Certificate**.
2. Choose **Local Machine**, and allow it. This needs an administrator. Without one, choose **Current User**; it then counts only for that person.
3. Choose **Place all certificates in the following store**, then **Browse**, **Trusted Root Certification Authorities**, and finish.
4. Close the browser completely, open it again, and go to `https://<name>:8443/`. There must be no warning.

Or with one command, in PowerShell opened with "Run as administrator", in the folder of the file:

```powershell
certutil -addstore -f Root .\archivon-authority.crt
```

**For many computers in a domain,** give the file out with a Group Policy: Computer Configuration, Policies, Windows Settings, Security Settings, Public Key Policies, Trusted Root Certification Authorities.

**Is that safe?** This certificate can vouch only for the names of your Archivon computer, not for any other website. To be sure that nobody exchanged the file on the way, compare its SHA-256 number on both computers:

```powershell
Get-FileHash .\archivon-authority.crt
```

**When it must be done again:** when you add another name or IP address in `app.json`. Archivon then makes a new certificate. It renews the ordinary one by itself, and nobody notices.

**To remove it** from a computer, open `certlm.msc` (or `certmgr.msc` for "Current User"), and delete "Archivon …" under Trusted Root Certification Authorities.

## A certificate of your organisation

If your organisation gives out certificates that all its computers trust already, nothing has to be installed on them. The certificate must be for the name that people type.

Put the PFX file into the folder `C:\ProgramData\Archivon`, name it in `app.json` instead of `"own"`, and restart Archivon:

```json
"certificate": { "pfx": "server.pfx", "passphrase": "its password" }
```

When you replace the file later, Archivon takes the new one within seconds.

## When it doesn't work

| What you see | Why, and what to do |
|---|---|
| The page doesn't load at all | The firewall, a wrong name, or `http` instead of `https`. Try `Test-NetConnection <name> -Port 8443` on the other computer |
| It works with the IP address, but not with the name | The network doesn't know the name. Use the IP address, or ask who runs the network |
| "Your connection is not private" | The certificate is not installed on this computer, it is in the wrong place, or the browser was not closed. Don't click the warning away |
| The warning stays, although it is installed | You typed another name or address than the ones in `names`. The certificate is only for those |
| "This address is not known." | The same: add the name in `app.json` and restart Archivon |
| It works in the same room, but not from another network or a VPN | The firewall rule is for the local network only. Add the addresses of the other network to it |

**Never open Archivon to the internet,** for example with port forwarding in the router. From outside, use a VPN.

Phones and tablets were not tried.

---

<div dir="rtl">

# עברית

## פתיחת ארכיבון ממחשבים אחרים

במחשבים האחרים לא מתקינים תוכנה. צריך רק דפדפן, ופעם אחת להתקין קובץ תעודה קטן.

| היכן | כתובת |
|---|---|
| במחשב שבו מותקן ארכיבון | `http://127.0.0.1:8480/` |
| במחשבים אחרים באותה רשת | `https://<שם המחשב>:8443/`, או עם כתובת ה־IP שלו, למשל `https://192.0.2.10:8443/` |

יש לכתוב `https` ולא `http`. כל אחד נכנס עם משתמש משלו, שמנהל מוסיף במסך המשתמשים.

את שם המחשב מציגה הפקודה `hostname`, ואת כתובת ה־IP מציגה `ipconfig`. אם משתמשים בכתובת IP, כדאי להגדיר בנתב שהמחשב יקבל תמיד את אותה כתובת.

### 1. לאפשר גישה למחשבים אחרים

**בזמן ההתקנה** בוחרים "גם מחשבים אחרים ברשת הזו". ההתקנה מפעילה HTTPS, יוצרת תעודה ופותחת את חומת האש עבור הרשת המקומית. ממשיכים לשלב 2.

**מאוחר יותר,** אם נבחר "רק המחשב הזה": פותחים את פנקס הרשימות כמנהל, פותחים בו את `C:\ProgramData\Archivon\app.json`, ומוסיפים את החלק `network` בתוך `web` כמו בדוגמה באנגלית למעלה, עם השם וכתובת ה־IP של המחשב. אחר כך מריצים ב־PowerShell כמנהל את שתי הפקודות שמופיעות שם. הן פותחות את חומת האש ומפעילות את ארכיבון מחדש. כדאי לשמור קודם עותק של הקובץ.

### 2. להעביר את התעודה למחשבים האחרים

הקובץ נמצא במחשב שבו מותקן ארכיבון:

- `C:\Program Files\Archivon\for other computers\archivon-authority.crt`, אם הגישה הופעלה בזמן ההתקנה
- `C:\ProgramData\Archivon\certificate\authority.crt`, אם הגישה הופעלה מאוחר יותר

> **מעתיקים רק את קובץ ה־`.crt`.** אסור לתת לאף אחד קובץ שמסתיים ב־`.key`. מי שמחזיק בו יכול להתחזות לארכיבון שלך.

מעבירים אותו בדיסק נייד או בתיקייה משותפת, ובכל מחשב אחר:

1. לוחצים פעמיים על הקובץ ובוחרים **התקן אישור** (Install Certificate).
2. בוחרים **מחשב מקומי** (Local Machine) ומאשרים. נדרש מנהל. בלי מנהל בוחרים **משתמש נוכחי** (Current User), ואז התעודה תקפה רק למשתמש הזה.
3. בוחרים **מקם את כל האישורים במאגר הבא**, לוחצים **עיון**, בוחרים **רשויות אישורי בסיס מהימנות** (Trusted Root Certification Authorities) ומסיימים.
4. סוגרים את הדפדפן לגמרי, פותחים אותו שוב ונכנסים ל־`https://<שם המחשב>:8443/`. לא אמורה להופיע אזהרה.

אפשר גם בפקודה אחת, ב־PowerShell כמנהל, מתוך התיקייה של הקובץ:

```powershell
certutil -addstore -f Root .\archivon-authority.crt
```

התעודה תקפה רק לשמות של מחשב ארכיבון שלך, ולא לשום אתר אחר. אם מוסיפים שם או כתובת חדשים ב־`app.json`, נוצרת תעודה חדשה וצריך להתקין אותה שוב.

### אם זה לא עובד

- **הדף לא נטען בכלל:** חומת האש, שם שגוי, או `http` במקום `https`.
- **מופיעה אזהרת אבטחה:** התעודה לא מותקנת במחשב הזה, הותקנה במקום הלא נכון, או שהדפדפן לא נסגר. לא כדאי לדלג על האזהרה.
- **האזהרה נשארת אחרי ההתקנה:** הוקלד שם או כתובת שלא מופיעים ב־`names`.

**אין לפתוח את ארכיבון לאינטרנט,** למשל בהפניית פורטים בנתב. מבחוץ משתמשים ב־VPN.

</div>
