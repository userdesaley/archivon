; The Setup window. It only asks: the work is done by program\server\src\tools\setup, the same as for install.ps1.
; Made by scripts/build-release.mjs. For a test beside a real installation: Archivon-Setup.exe /TEST=1

#ifndef Privileges
  #define Privileges "admin"
#endif

[Setup]
AppId={code:AppId}
AppName=Archivon
AppVersion={#Version}
AppVerName={code:Title} {#Version}
AppPublisher=Archivon
DefaultDirName={code:ProgramDir}\setup
UninstallDisplayName={code:Title}
PrivilegesRequired={#Privileges}
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.14393
#ifdef Rehearsal
Compression=none
#else
Compression=lzma2/max
SolidCompression=yes
#endif
LZMAUseSeparateProcess=yes
WizardStyle=modern
SetupIconFile=..\brand\logo.ico
WizardImageFile=setup-side.png
WizardSmallImageFile=..\brand\logo-256.png
UninstallDisplayIcon={app}\{code:TrayExe}
ShowLanguageDialog=yes
UsePreviousLanguage=no
UsePreviousAppDir=no
DisableWelcomePage=no
DisableDirPage=yes
DisableProgramGroupPage=yes
CloseApplications=no

[Languages]
Name: "he"; MessagesFile: "compiler:Languages\Hebrew.isl"; LicenseFile: "terms\terms.he.txt"
Name: "en"; MessagesFile: "compiler:Default.isl"; LicenseFile: "terms\terms.en.txt"

[Files]
Source: "{#Package}\*"; DestDir: "{app}\package"; Flags: dontcopy recursesubdirs createallsubdirs

Source: "{#Tray}"; DestDir: "{app}"; DestName: "{code:TrayExe}"; Flags: ignoreversion
Source: "{#Network}"; DestDir: "{app}"; DestName: "{code:NetworkExe}"; Flags: ignoreversion

[Registry]
; The icon near the clock, for everybody who signs in to this computer.
Root: HKLM; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "{code:AppId}"; ValueData: """{app}\{code:TrayExe}"" {code:TrayArgs}"; Flags: uninsdeletevalue

[InstallDelete]
; Until 1.1.2 the entry in the Start menu was a link to the page.
Type: files; Name: "{autoprograms}\{code:Title}.url"

[Icons]
; Opens the page, and brings the icon near the clock back if it is gone.
Name: "{autoprograms}\{code:Title}"; Filename: "{app}\{code:TrayExe}"; Parameters: "{code:TrayArgs} open"
Name: "{autoprograms}\{code:NetworkTitle}"; Filename: "{app}\{code:NetworkExe}"; Parameters: "{language}"

[Run]
Filename: "{app}\{code:TrayExe}"; Parameters: "{code:TrayArgs}"; Flags: nowait runasoriginaluser
Filename: "{code:Url}"; Description: "{cm:OpenIt}"; Flags: postinstall shellexec nowait skipifsilent

[UninstallDelete]
Type: dirifempty; Name: "{app}"
Type: dirifempty; Name: "{app}\.."

[CustomMessages]
en.NetworkTitle=Archivon network access
he.NetworkTitle=גישה לארכיבון מהרשת
en.OpenIt=Open Archivon
he.OpenIt=פתיחת ארכיבון
en.Where=Recordings
he.Where=הקלטות
en.WhereSub=Where should the recordings be kept?
he.WhereSub=היכן לשמור את ההקלטות?
en.WhereText=Choose a folder on a large disk of this computer. The disk fills up over time. On the Storage screen you can later choose how many days recordings are kept; until then nothing is deleted. You can also add other folders and network drives later.
he.WhereText=יש לבחור תיקייה בדיסק גדול במחשב הזה. הדיסק יתמלא עם הזמן. במסך האחסון אפשר לבחור מאוחר יותר כמה ימים לשמור הקלטות, ועד אז דבר לא נמחק. אפשר גם להוסיף תיקיות וכונני רשת מאוחר יותר.
en.Who=Who may open Archivon?
he.Who=מי יכול לפתוח את ארכיבון?
en.WhoSub=This can be changed later: "Archivon network access" in the Start menu.
he.WhoSub=אפשר לשנות זאת מאוחר יותר: "גישה לארכיבון מהרשת" בתפריט התחל.
en.WhoHere=Only this computer
he.WhoHere=רק המחשב הזה
en.WhoOthers=Other computers in this network too. This opens the Windows firewall for the local network, and uses HTTPS
he.WhoOthers=גם מחשבים אחרים ברשת הזו. הדבר פותח את חומת האש של Windows עבור הרשת המקומית, ומשתמש ב־HTTPS
en.Admin=The administrator
he.Admin=חשבון המנהל
en.AdminSub=You sign in to Archivon with this account.
he.AdminSub=בחשבון הזה נכנסים לארכיבון.
en.AdminText=The password needs at least 10 characters. Write it down: nobody can show it to you later.
he.AdminText=הסיסמה צריכה להכיל לפחות 10 תווים. כדאי לשמור אותה: אי אפשר יהיה להציג אותה שוב.
en.AdminName=User name:
he.AdminName=שם משתמש:
en.AdminPassword=Password:
he.AdminPassword=סיסמה:
en.AdminAgain=The same password again:
he.AdminAgain=אותה סיסמה שוב:
en.BadName=Please enter a user name.
he.BadName=יש להזין שם משתמש.
en.BadPassword=The password needs at least 10 characters.
he.BadPassword=הסיסמה צריכה להכיל לפחות 10 תווים.
en.BadAgain=The two passwords are not the same.
he.BadAgain=שתי הסיסמאות אינן זהות.
en.Options=More options
he.Options=אפשרויות נוספות
en.OptionsSub=You can leave everything as it is.
he.OptionsSub=אפשר להשאיר הכול כפי שהוא.
en.OptWork=Working folder, on a fast disk of this computer:
he.OptWork=תיקיית עבודה, בדיסק מהיר במחשב הזה:
en.OptBackup=Folder for nightly backups, best on another disk:
he.OptBackup=תיקייה לגיבוי הלילי, עדיף בדיסק אחר:
en.OptPort=Port on this computer:
he.OptPort=פורט במחשב הזה:
en.OptOthers=Port for other computers:
he.OptOthers=פורט למחשבים אחרים:
en.BadPort=A port is a number from 1 to 65535.
he.BadPort=פורט הוא מספר בין 1 ל־65535.
en.ReadyDownload=This will be downloaded from mongodb.org (about 30 MB, and 25 MB more if a component of Microsoft is missing), unless the file is beside this Setup:%n      MongoDB Community, the database. By installing you accept its licence:%n      https://www.mongodb.com/legal/licensing/server-side-public-license
he.ReadyDownload=הקובץ הבא יורד מ־mongodb.org (כ־30 MB, ועוד 25 MB אם חסר רכיב של Microsoft), אלא אם הוא נמצא ליד קובץ ההתקנה:%n      MongoDB Community, מסד הנתונים. בהתקנה מתקבל הרישיון שלו:%n      https://www.mongodb.com/legal/licensing/server-side-public-license
en.ReadyService=Archivon runs as a Windows service and starts with the computer.
he.ReadyService=ארכיבון פועל כשירות של Windows ומופעל יחד עם המחשב.
en.ReadyUpdate=Archivon is installed already. It will be updated to version {#Version}. A backup is made first, and recording stops for a few seconds. If the new version does not run well, the old one comes back by itself.
he.ReadyUpdate=ארכיבון כבר מותקן. הוא יעודכן לגרסה {#Version}. קודם נוצר גיבוי, וההקלטה נעצרת לכמה שניות. אם הגרסה החדשה לא פועלת היטב, הקודמת חוזרת בעצמה.
en.ReadyAgain=The settings, users and recordings of the earlier installation are used again.
he.ReadyAgain=ההגדרות, המשתמשים וההקלטות מההתקנה הקודמת ימשיכו לשמש.
en.Working=Archivon is being set up
he.Working=ארכיבון מותקן
en.WorkingSub=This takes a minute or two.
he.WorkingSub=זה לוקח דקה או שתיים.
en.Unpacking=Unpacking …
he.Unpacking=פורק …
en.NoResult=The installer ended without an answer.
he.NoResult=ההתקנה הסתיימה ללא תשובה.
en.Others=On other computers, open %1%nInstall this file there first, as a "Trusted Root Certification Authority". It can vouch only for this computer:%n%2
he.Others=במחשבים אחרים יש לפתוח את %1%nקודם יש להתקין שם את הקובץ הזה כ"רשות אישורים עליונה מהימנה". הוא תקף רק למחשב הזה:%n%2
en.RemoveData=Delete all other folders of Archivon too?%n%nThis deletes the settings, users, database, logs and backups. They can't be brought back.%n%nRecordings and storage folders always stay. Choose "No" if you want to install Archivon again later with the same settings.
he.RemoveData=למחוק גם את כל שאר התיקיות של ארכיבון?%n%nיימחקו ההגדרות, המשתמשים, מסד הנתונים, היומנים והגיבויים. לא ניתן לשחזר אותם.%n%nההקלטות ותיקיות האחסון תמיד נשארות. אם רוצים להתקין את ארכיבון שוב עם אותן הגדרות, יש לבחור "לא".
en.RemoveStays=Archivon was removed. These folders stay:%n%n%1
he.RemoveStays=ארכיבון הוסר. התיקיות האלה נשארות:%n%n%1
en.RemoveFailed=Archivon could not be removed completely:%n%n%1
he.RemoveFailed=לא ניתן היה להסיר את ארכיבון לגמרי:%n%n%1

[Code]
var
  Where: TInputDirWizardPage;
  Who: TInputOptionWizardPage;
  Admin, Options: TInputQueryWizardPage;
  Progress: TOutputMarqueeProgressWizardPage;
  Address, OtherAddress, AuthorityFile: String;

function IsTest: Boolean;
begin
  if IsUninstaller then Result := Pos('ARCHIVON-TEST', Uppercase(ExpandConstant('{app}'))) > 0
  else Result := ExpandConstant('{param:TEST|0}') = '1';
end;

function Name: String; begin if IsTest then Result := 'Archivon-test' else Result := 'Archivon'; end;
function AppId(P: String): String; begin Result := Name; end;
function Title(P: String): String; begin if IsTest then Result := 'Archivon (test)' else Result := 'Archivon'; end;
function ProgramDir(P: String): String; begin Result := ExpandConstant('{autopf}\') + Name; end;
function DataDir: String; begin Result := ExpandConstant('{commonappdata}\') + Name; end;
function Url(P: String): String; begin Result := Address; end;

function TrayExe(P: String): String; begin if IsTest then Result := 'ArchivonTray-test.exe' else Result := 'ArchivonTray.exe'; end;
function NetworkExe(P: String): String; begin if IsTest then Result := 'ArchivonNetwork-test.exe' else Result := 'ArchivonNetwork.exe'; end;
function NetworkTitle(P: String): String; begin Result := CustomMessage('NetworkTitle'); if IsTest then Result := Result + ' (test)'; end;
function TrayArgs(P: String): String; begin Result := Address + ' ' + Lowercase(Name) + ' ' + ActiveLanguage; end;

{ The icon and the window of an earlier version hold their own files. }
procedure StopTray;
var Code: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM ' + TrayExe('') + ' /IM ' + NetworkExe(''), '', SW_HIDE, ewWaitUntilTerminated, Code);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then StopTray;
end;

function IsUpdate: Boolean; begin Result := FileExists(ProgramDir('') + '\installed.json'); end;
function IsAgain: Boolean; begin Result := not IsUpdate and FileExists(DataDir + '\app.json'); end;

{ A text for a JSON file. }
function Quoted(const S: String): String;
var I: Integer;
begin
  Result := '"';
  for I := 1 to Length(S) do
    if (S[I] = '"') or (S[I] = '\') then Result := Result + '\' + S[I]
    else if Ord(S[I]) < 32 then Result := Result + ' '
    else Result := Result + S[I];
  Result := Result + '"';
end;

procedure InitializeWizard;
begin
  Where := CreateInputDirPage(wpWelcome, CustomMessage('Where'), CustomMessage('WhereSub'), CustomMessage('WhereText'), False, '');
  Where.Add('');
  Where.Values[0] := ExpandConstant('{sd}\') + Name + ' recordings';
  Who := CreateInputOptionPage(Where.ID, CustomMessage('Who'), CustomMessage('WhoSub'), '', True, False);
  Who.Add(CustomMessage('WhoHere'));
  Who.Add(CustomMessage('WhoOthers'));
  Who.SelectedValueIndex := 0;
  Admin := CreateInputQueryPage(Who.ID, CustomMessage('Admin'), CustomMessage('AdminSub'), CustomMessage('AdminText'));
  Admin.Add(CustomMessage('AdminName'), False);
  Admin.Add(CustomMessage('AdminPassword'), True);
  Admin.Add(CustomMessage('AdminAgain'), True);
  Admin.Values[0] := 'admin';
  Options := CreateInputQueryPage(Admin.ID, CustomMessage('Options'), CustomMessage('OptionsSub'), '');
  Options.Add(CustomMessage('OptWork'), False);
  Options.Add(CustomMessage('OptBackup'), False);
  Options.Add(CustomMessage('OptPort'), False);
  Options.Add(CustomMessage('OptOthers'), False);
  Options.Values[0] := DataDir + '\work';
  Options.Values[1] := DataDir + '\backups';
  if IsTest then begin Options.Values[2] := '8580'; Options.Values[3] := '8543'; end
  else begin Options.Values[2] := '8480'; Options.Values[3] := '8443'; end;
  Progress := CreateOutputMarqueeProgressPage(CustomMessage('Working'), CustomMessage('WorkingSub'));
#ifdef Rehearsal
  Admin.Values[1] := 'made-up "for" \tests שלום'; { clean-ok: made-up }
  Admin.Values[2] := Admin.Values[1];
#endif
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := False;
  if (PageID = Where.ID) or (PageID = Admin.ID) or (PageID = Options.ID) then Result := IsUpdate or IsAgain
  else if PageID = Who.ID then Result := IsUpdate;
end;

function IsPort(const S: String): Boolean;
var N: Integer;
begin
  N := StrToIntDef(Trim(S), 0);
  Result := (N > 0) and (N < 65536);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var Wrong: String;
begin
  Wrong := '';
  if CurPageID = Admin.ID then begin
    if Trim(Admin.Values[0]) = '' then Wrong := 'BadName'
    else if Length(Admin.Values[1]) < 10 then Wrong := 'BadPassword'
    else if Admin.Values[1] <> Admin.Values[2] then Wrong := 'BadAgain';
  end else if CurPageID = Options.ID then begin
    if not IsPort(Options.Values[2]) or not IsPort(Options.Values[3]) then Wrong := 'BadPort';
  end;
  Result := Wrong = '';
  if not Result then MsgBox(CustomMessage(Wrong), mbError, MB_OK);
end;

function UpdateReadyMemo(Space, NewLine, MemoUserInfoInfo, MemoDirInfo, MemoTypeInfo, MemoComponentsInfo, MemoGroupInfo, MemoTasksInfo: String): String;
begin
  if IsUpdate then begin Result := CustomMessage('ReadyUpdate'); Exit; end;
  if IsAgain then Result := CustomMessage('ReadyAgain')
  else Result := CustomMessage('Where') + ':' + NewLine + Space + Where.Values[0] + NewLine + NewLine + CustomMessage('Admin') + ':' + NewLine + Space + Admin.Values[0];
  Result := Result + NewLine + NewLine + CustomMessage('Who') + NewLine + Space;
  if Who.SelectedValueIndex = 1 then Result := Result + CustomMessage('WhoOthers') else Result := Result + CustomMessage('WhoHere');
  Result := Result + NewLine + NewLine + CustomMessage('ReadyService') + NewLine + NewLine + CustomMessage('ReadyDownload');
end;

procedure Line(const S: String; const Error, FirstLine: Boolean);
begin
  Log(S);
  if not Error and (Trim(S) <> '') then Progress.SetText(S, '');
end;

{ Reads the result file. Its lines: good or failed, address, address for others, file for others, text. }
function ReadResult(const FileName: String; var Text: String): Boolean;
var Lines: TArrayOfString; I: Integer;
begin
  Result := False;
  Text := CustomMessage('NoResult');
  if not LoadStringsFromFile(FileName, Lines) or (GetArrayLength(Lines) < 4) then Exit;
  Result := Lines[0] = 'good';
  Address := Lines[1]; OtherAddress := Lines[2]; AuthorityFile := Lines[3];
  Text := '';
  for I := 4 to GetArrayLength(Lines) - 1 do begin if I > 4 then Text := Text + #13#10; Text := Text + Lines[I]; end;
end;

function SaveText(const FileName, S: String): Boolean;
var Lines: TArrayOfString;
begin
  SetArrayLength(Lines, 1);
  Lines[0] := S;
  Result := SaveStringsToUTF8FileWithoutBOM(FileName, Lines, False);
end;

function YesNo(const B: Boolean): String; begin if B then Result := 'true' else Result := 'false'; end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var Root, Answers, Command, More, Text, J: String; Code: Integer;
begin
  Result := '';
  Progress.SetText(CustomMessage('Unpacking'), '');
  Progress.Show;
  try
    Progress.Animate;
    ExtractTemporaryFiles('{app}\package\*');
    Root := ExpandConstant('{tmp}\') + '{app}\package\program';
    Answers := ExpandConstant('{tmp}\answers.json');
    J := '{"language": ' + Quoted(ActiveLanguage) + ', "beside": ' + Quoted(ExpandConstant('{src}')) + ', "others": ' + YesNo(Who.SelectedValueIndex = 1);
    if not IsUpdate and not IsAgain then
      J := J + ', "recordings": ' + Quoted(Where.Values[0]) + ', "workDir": ' + Quoted(Trim(Options.Values[0])) + ', "backupDir": ' + Quoted(Trim(Options.Values[1]))
        + ', "localPort": ' + Trim(Options.Values[2]) + ', "networkPort": ' + Trim(Options.Values[3])
        + ', "admin": {"username": ' + Quoted(Trim(Admin.Values[0])) + ', "password": ' + Quoted(Admin.Values[1]) + '}';
    { Only administrators can open this folder, and the installer deletes the file first of all. }
    if not SaveText(Answers, J + '}') then begin Result := CustomMessage('NoResult'); Exit; end;
    if IsUpdate then Command := 'update' else Command := 'install';
    if IsTest then More := ' --test' else More := '';
    ExecAndLogOutput(Root + '\node\node.exe', '"' + Root + '\server\src\tools\setup\setup.js" ' + Command + More + ' --answers "' + Answers + '" --result "' + ExpandConstant('{tmp}\result.txt') + '"', Root, SW_HIDE, ewWaitUntilTerminated, Code, @Line);
    DeleteFile(Answers);
    if not ReadResult(ExpandConstant('{tmp}\result.txt'), Text) then Result := Text;
  finally
    Progress.Hide;
  end;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpFinished) and (OtherAddress <> '') then
    WizardForm.FinishedLabel.Caption := WizardForm.FinishedLabel.Caption + #13#10#13#10 + FmtMessage(CustomMessage('Others'), [OtherAddress, AuthorityFile]);
end;

{ The version that is installed, from installed.json. }
function InstalledVersion: String;
var S: AnsiString; I: Integer; T: String;
begin
  Result := '';
  if not LoadStringFromFile(ProgramDir('') + '\installed.json', S) then Exit;
  T := String(S);
  I := Pos('"version":', T);
  if I = 0 then Exit;
  Delete(T, 1, I + 9);
  I := Pos('"', T); Delete(T, 1, I);
  Result := Copy(T, 1, Pos('"', T) - 1);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var Copied, Answers, More, Text: String; Code: Integer; Data: Boolean;
begin
  if CurUninstallStep = usUninstall then StopTray;
  if (CurUninstallStep <> usUninstall) or not FileExists(ProgramDir('') + '\installed.json') then Exit;
  Data := not UninstallSilent and (MsgBox(CustomMessage('RemoveData'), mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES);
  { A program can't delete itself, so a copy of it does the work. }
  Copied := ExpandConstant('{tmp}\remove');
  Exec(ExpandConstant('{sys}\robocopy.exe'), '"' + ProgramDir('') + '\versions\' + InstalledVersion + '" "' + Copied + '" /E /NFL /NDL /NJH /NJS /XD ffmpeg', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Answers := ExpandConstant('{tmp}\answers.json');
  SaveText(Answers, '{"language": ' + Quoted(ActiveLanguage) + ', "alsoData": ' + YesNo(Data) + '}');
  if IsTest then More := ' --test' else More := '';
  Exec(Copied + '\node\node.exe', '"' + Copied + '\server\src\tools\setup\setup.js" remove' + More + ' --answers "' + Answers + '" --result "' + ExpandConstant('{tmp}\result.txt') + '"', Copied, SW_HIDE, ewWaitUntilTerminated, Code);
  if not ReadResult(ExpandConstant('{tmp}\result.txt'), Text) then begin
    if not UninstallSilent then MsgBox(FmtMessage(CustomMessage('RemoveFailed'), [Text]), mbError, MB_OK);
    Abort;
  end;
  if not UninstallSilent and (Trim(Text) <> '') then MsgBox(FmtMessage(CustomMessage('RemoveStays'), [Text]), mbInformation, MB_OK);
end;
