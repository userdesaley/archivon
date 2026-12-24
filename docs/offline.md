# Install Archivon without internet

[עברית](#עברית)

The computer that records needs no internet, neither for the installation nor afterwards. Download two files on another computer and carry them over.

**Nothing else has to be installed first:** no Node.js, no FFmpeg, no MongoDB. Node.js and FFmpeg are inside the Setup file, and MongoDB is the second file.

## 1. Download, on a computer with internet

| File | Size | From |
|---|---|---|
| `Archivon-Setup-….exe` | 78 MB | [The newest release](../../../releases/latest) |
| `mongodb-windows-x86_64-8.2.5.zip` | 817 MB | [MongoDB itself](https://fastdl.mongodb.org/windows/mongodb-windows-x86_64-8.2.5.zip) |

It must be exactly this version of MongoDB, and the ZIP file, not the MSI. **Don't unpack it, and don't change its name.** It also contains a component of Microsoft that a new Windows may lack.

To check that both files arrived whole, compare their numbers in PowerShell, in the folder with the files:

```powershell
Get-FileHash .\Archivon-Setup-*.exe, .\mongodb-windows-x86_64-8.2.5.zip | Format-List
```

- Archivon: the number in the file `.sha256` beside the download
- MongoDB 8.2.5: `AEEE5A40003B6B9BBE64643C6A29D05DE6220419BDAFBC66B1C3362B7FD5149C`

## 2. Carry them over

Copy both files into **the same folder** on the other computer, for example with a USB stick:

```
C:\Install\
    Archivon-Setup-1.0.1.exe
    mongodb-windows-x86_64-8.2.5.zip
```

## 3. Install

Open the Setup file and answer its questions, as with internet. It finds the ZIP file by itself. While it works it says "Unpacking MongoDB" instead of "Downloading MongoDB".

Afterwards you may delete both files.

## Updates

Carry over the newer Setup file and open it. **MongoDB is not needed again** for an update.

## When it doesn't work

| What you see | What to do |
|---|---|
| "MongoDB could not be downloaded" | The ZIP file is not in the same folder as the Setup file, or it has another name, such as `…8.2.5 (1).zip` |
| "… is damaged or not the right file" | Compare its number as above, and download it again |
| "MongoDB 8.2.5 does not run on this computer" | The processor or Windows is too old for it |
| Windows warns about an unknown publisher | The Setup file is not signed. Compare its number, then choose "More info" and "Run anyway" |

The right time matters without internet, too, because recordings are named by it. Windows can't correct its clock by itself there, so check it now and then, or use a time server in your network.

---

<div dir="rtl">

# עברית

## התקנת ארכיבון בלי אינטרנט

המחשב שמקליט לא צריך אינטרנט, לא בהתקנה ולא אחריה. מורידים שני קבצים במחשב אחר ומעבירים אותם.

**לא צריך להתקין שום דבר מראש:** לא Node.js, לא FFmpeg ולא MongoDB. התוכנות Node.js ו־FFmpeg כבר נמצאות בתוך קובץ ההתקנה, ו־MongoDB הוא הקובץ השני.

### 1. הורדה, במחשב עם אינטרנט

| קובץ | גודל | מאיפה |
|---|---|---|
| `Archivon-Setup-….exe` | 78 MB | [הגרסה האחרונה](../../../releases/latest) |
| `mongodb-windows-x86_64-8.2.5.zip` | 817 MB | [ישירות מ־MongoDB](https://fastdl.mongodb.org/windows/mongodb-windows-x86_64-8.2.5.zip) |

חייבים בדיוק את הגרסה הזו של MongoDB, ואת קובץ ה־ZIP ולא ה־MSI. **לא פותחים את קובץ ה־ZIP ולא משנים את שמו.**

### 2. העברה

מעתיקים את שני הקבצים **לאותה תיקייה** במחשב השני, למשל עם דיסק נייד.

### 3. התקנה

פותחים את קובץ ההתקנה ועונים על השאלות כרגיל. הוא מוצא את קובץ ה־ZIP לבד. בסיום אפשר למחוק את שני הקבצים.

### עדכונים

מעבירים ופותחים את קובץ ההתקנה החדש. לעדכון **לא צריך שוב את MongoDB**.

### אם זה לא עובד

- **"לא ניתן להוריד את MongoDB":** קובץ ה־ZIP לא נמצא באותה תיקייה, או ששמו השתנה, למשל `…8.2.5 (1).zip`.
- **"הקובץ פגום או לא הקובץ הנכון":** יש להוריד אותו שוב.
- **Windows מזהיר מפני מפרסם לא מוכר:** קובץ ההתקנה אינו חתום. אפשר להשוות את המספר שלו כמו בהסבר באנגלית, ואז לבחור "מידע נוסף" ו"הפעל בכל זאת".

גם בלי אינטרנט חשוב שהשעון במחשב יהיה מדויק, כי ההקלטות נקראות לפי השעה.

</div>
