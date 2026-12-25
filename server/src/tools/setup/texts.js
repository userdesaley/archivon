// What the installer says, for its window in Hebrew. Everything else it says in English.
const HEBREW = [
  [/^Looking …$/, 'בודק את המחשב …'],
  [/^Downloading MongoDB …$/, 'מוריד את MongoDB …'],
  [/^Unpacking MongoDB …$/, 'פורק את MongoDB …'],
  [/^Trying MongoDB …$/, 'בודק ש־MongoDB פועל במחשב הזה …'],
  [/^Adding a component of Microsoft that is missing …$/, 'מוסיף רכיב חסר של Microsoft …'],
  [/^Copying the program …$/, 'מעתיק את התוכנה …'],
  [/^Copying version (\S+) …$/, 'מעתיק את גרסה $1 …'],
  [/^Making the folders and settings …$/, 'יוצר תיקיות והגדרות …'],
  [/^Making the Windows service …$/, 'יוצר את השירות של Windows …'],
  [/^Setting the rights …$/, 'מגדיר הרשאות …'],
  [/^Opening the firewall …$/, 'פותח את חומת האש …'],
  [/^Starting Archivon …$/, 'מפעיל את ארכיבון …'],
  [/^Adding the administrator …$/, 'יוצר את חשבון המנהל …'],
  [/^Making a backup …$/, 'יוצר גיבוי …'],
  [/^Changing from (\S+) to (\S+)\. Recording stops for a moment …$/, 'עובר מגרסה $1 לגרסה $2. ההקלטה נעצרת לרגע …'],
  [/^It runs\. Watching it for (\d+) seconds …$/, 'הגרסה החדשה פועלת. עוקב אחריה במשך $1 שניות …'],
  [/^It failed\. What was done is taken back …$/, 'ההתקנה נכשלה. מבטל את מה שנעשה …'],
  [/^Going back to (\S+) …$/, 'חוזר לגרסה $1 …'],
  [/^Stopping Archivon …$/, 'עוצר את ארכיבון …'],
  [/^Removing the service …$/, 'מסיר את השירות …'],
  [/^Removing the program …$/, 'מסיר את התוכנה …'],
  [/^Removing the working folder and the backups …$/, 'מסיר את תיקיית העבודה ואת הגיבויים …'],
  [/^Removing settings, database and logs …$/, 'מסיר הגדרות, מסד נתונים ויומנים …'],
  [/^Everything is as it was before\.$/, 'המחשב חזר למצב שהיה לפני ההתקנה.'],
  [/^Version (\S+) is installed already\.$/, 'גרסה $1 כבר מותקנת.'],
  [/^The update to (\S+) failed, and version (\S+) runs again\.$/, 'העדכון לגרסה $1 נכשל, וגרסה $2 פועלת שוב.'],
  [/^The backup failed, so nothing was changed\.$/, 'הגיבוי נכשל, ולכן דבר לא השתנה.'],
  [/^There is not enough space on the disk for MongoDB\.$/, 'אין מספיק מקום בדיסק עבור MongoDB.'],
  [/^MongoDB (\S+) does not run on this computer \((.*)\)\. .*$/, 'MongoDB $1 לא פועל במחשב הזה ($2). כנראה שהמעבד או גרסת Windows ישנים מדי.'],
  [/^MongoDB could not be downloaded \((.*)\)\. .*$/, 'לא ניתן להוריד את MongoDB ($1). יש לבדוק את החיבור לאינטרנט ולנסות שוב. בלי אינטרנט, יש לשים את הקובץ הזה ליד קובץ ההתקנה:'],
  [/^(\S+) is damaged or not the right file\. .*$/, 'הקובץ $1 פגום או לא הקובץ הנכון. יש להוריד אותו שוב.'],
  [/^(\S+) is not the file that was tested\. It was deleted\.$/, 'הקובץ $1 אינו הקובץ שנבדק, ולכן נמחק.'],
  [/^Nothing was changed: (.*)$/, 'דבר לא השתנה: $1'],
  [/^Each port may be used only once\.$/, 'אי אפשר להשתמש באותו פורט פעמיים.'],
  [/^Administrator rights are needed: .*$/, 'נדרשות הרשאות מנהל.'],
  [/^\s*web\.network\.names.*$/, 'השמות לא תקינים. כותבים שמות וכתובות IP, מופרדים בפסיקים.'],
  [/^\s*web\.network\.port.*$/, 'הפורט לא תקין.'],
  [/^The port (\d+) for .* is used by another program\.$/, 'תוכנה אחרת משתמשת בפורט $1.'],
  [/^Only ([\d.]+) GB are free for (.*)\. At least 5 GB are needed\.$/, 'רק $1 GB פנויים עבור $2. נדרשים לפחות 5 GB.'],
  [/^This folder can not be used: (.*)$/, 'לא ניתן להשתמש בתיקייה: $1'],
  [/^The folder (.*) has something else in it\.$/, 'בתיקייה $1 יש קבצים אחרים.'],
  [/^The folder (.*) has something else in it: (.*)$/, 'בתיקייה $1 יש קבצים אחרים: $2'],
  [/^There is already a service called "(.*)"\. .*$/, 'כבר קיים שירות בשם "$1".'],
  [/^64-bit Windows 10.*$/, 'נדרש Windows 10 או Windows Server 2016 ומעלה, בגרסת 64 סיביות.'],
  [/^\.NET Framework 4\.6\.1 or later is needed\. .*$/, 'נדרש ‎.NET Framework 4.6.1 ומעלה. ניתן להתקין אותו דרך Windows Update.'],
];

/** Translates line by line. What is not in the list, such as technical details, stays English. */
export function translate(text, language) {
  if (language !== 'he') return text;
  return text.split('\n').map((line) => {
    const plain = line.replace(/^Archivon was not installed: /, '');
    const [re, he] = HEBREW.find(([r]) => r.test(plain)) ?? [];
    return re ? plain.replace(re, he) : line;
  }).join('\n');
}
