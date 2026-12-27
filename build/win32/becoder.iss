[Setup]
AppId={#NameLong}
AppName={#NameLong}
AppVerName={#NameLong}
AppVersion={#Version}
AppPublisher=Bc408
AppPublisherURL=https://github.com/Bc408/BeCoder-IDE
AppSupportURL=https://github.com/Bc408/BeCoder-IDE/issues
AppUpdatesURL=https://github.com/Bc408/BeCoder-IDE/releases
AppCopyright=Copyright (C) 2026 Bc408. All rights reserved.
VersionInfoCompany=Bc408
VersionInfoDescription=A lightweight C++ competitive programming editor.
VersionInfoVersion={#Version}.0
VersionInfoCopyright=Copyright (C) 2026 Bc408. All rights reserved.
VersionInfoProductName={#NameLong}
VersionInfoProductVersion={#Version}
VersionInfoProductTextVersion={#Version}
VersionInfoTextVersion={#Version}
DefaultDirName={localappdata}\Programs\BeCoder
OutputDir={#OutputDir}
OutputBaseFilename=BeCoderSetup-x64-{#Version}
Compression=lzma2/ultra64
SolidCompression=yes
SetupIconFile={#RepoDir}\resources\win32\code.ico
UninstallDisplayIcon={app}\{#ExeBasename}.exe
Uninstallable=not IsPortableMode()
CreateUninstallRegKey=not IsPortableMode()
MinVersion=10.0
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=force
RestartApplications=no
ChangesAssociations=no
ChangesEnvironment=no
WizardStyle=modern
WizardImageFile="{#RepoDir}\resources\win32\becoder-inno-big-100.bmp,{#RepoDir}\resources\win32\becoder-inno-big-125.bmp,{#RepoDir}\resources\win32\becoder-inno-big-150.bmp,{#RepoDir}\resources\win32\becoder-inno-big-175.bmp,{#RepoDir}\resources\win32\becoder-inno-big-200.bmp,{#RepoDir}\resources\win32\becoder-inno-big-225.bmp,{#RepoDir}\resources\win32\becoder-inno-big-250.bmp"
WizardSmallImageFile="{#RepoDir}\resources\win32\becoder-inno-small-100.bmp,{#RepoDir}\resources\win32\becoder-inno-small-125.bmp,{#RepoDir}\resources\win32\becoder-inno-small-150.bmp,{#RepoDir}\resources\win32\becoder-inno-small-175.bmp,{#RepoDir}\resources\win32\becoder-inno-small-200.bmp,{#RepoDir}\resources\win32\becoder-inno-small-225.bmp,{#RepoDir}\resources\win32\becoder-inno-small-250.bmp"
UsePreviousAppDir=no
DisableProgramGroupPage=yes
UsePreviousGroup=no
UsePreviousLanguage=no
UsePreviousPrivileges=no
UsePreviousSetupType=no
UsePreviousTasks=no
UsePreviousUserInfo=no
SourceDir={#SourceDir}
LicenseFile={#SourceDir}\resources\app\LICENSE
#ifdef Sign
SignTool=esrp
#endif

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl,{#RepoDir}\build\win32\i18n\messages.en.isl"
Name: "simplifiedChinese"; MessagesFile: "{#RepoDir}\build\win32\i18n\Default.zh-cn.isl,{#RepoDir}\build\win32\i18n\messages.zh-cn.isl"

[CustomMessages]
english.ForeignDirectory=The selected folder is not empty and is not a BeCoder installation. Choose an empty dedicated BeCoder folder.
simplifiedChinese.ForeignDirectory=所选文件夹非空且不是 BeCoder 安装目录。请选择一个专用于 BeCoder 的空文件夹。
english.UnsafeDirectory=BeCoder cannot be installed directly into a drive root. Choose a dedicated BeCoder folder.
simplifiedChinese.UnsafeDirectory=BeCoder 不能直接安装到磁盘根目录。请选择一个专用于 BeCoder 的文件夹。
english.UnsupportedPath=The BeCoder installation path must contain only ASCII characters and be no longer than 70 characters. Choose a shorter path such as C:\BeCoder.
simplifiedChinese.UnsupportedPath=BeCoder 安装路径只能包含 ASCII 字符，且总长度不能超过 70 个字符。请选择更短的路径，例如 C:\BeCoder。
english.ReplaceWarning=Reinstalling BeCoder permanently deletes the entire old installation folder, including data, coding, settings, extensions, history, and any source code or learning materials you stored there.%n%nBack up the entire folder before continuing. Exporting settings is not a complete backup.%n%nContinue with complete replacement?
simplifiedChinese.ReplaceWarning=重新安装 BeCoder 将永久删除整个旧安装目录，包括 data、coding、设置、扩展、历史记录，以及你自行存放的源码和学习资料。%n%n继续前请备份整个目录。配置导出不能代替完整备份。%n%n是否继续完整覆盖？
english.SilentReplaceBlocked=Silent replacement permanently deletes the entire old installation folder, including data, coding, settings, extensions, history, and any source code or learning materials stored there. Back up the entire folder; exporting settings is not a complete backup. Explicit data-loss consent is required: rerun Setup with /BECODERALLOWDATALOSS=1.
simplifiedChinese.SilentReplaceBlocked=静默覆盖将永久删除整个旧安装目录，包括 data、coding、设置、扩展、历史记录，以及自行存放的源码和学习资料。请先备份整个目录，配置导出不能代替完整备份。静默覆盖需要明确的数据删除授权：使用 /BECODERALLOWDATALOSS=1 重新运行安装程序。
english.ReplaceDeleteFailed=Setup could not completely remove the previous BeCoder installation. Close programs using this folder and try again.
simplifiedChinese.ReplaceDeleteFailed=安装程序无法完全删除旧版 BeCoder。请关闭正在使用此文件夹的程序，然后重试。
english.OwnershipMarkerFailed=Setup could not create the BeCoder ownership marker. Installation cannot continue safely.
simplifiedChinese.OwnershipMarkerFailed=安装程序无法创建 BeCoder 所有权标记。为确保安全，安装无法继续。
english.ApplicationLanguageFailed=Setup could not save the selected BeCoder application language. Please reinstall and try again.
simplifiedChinese.ApplicationLanguageFailed=安装程序无法保存所选的 BeCoder 界面语言。请重新安装后再试。
english.CreateDesktopShortcut=Create a desktop shortcut (not recommended when installing BeCoder on removable storage)
simplifiedChinese.CreateDesktopShortcut=创建桌面快捷方式（当你正在给可移动存储介质安装 BeCoder 时，不建议勾选）
english.InstallModePageTitle=Choose installation mode
english.InstallModePageDescription=Choose how BeCoder integrates with this computer.
english.NativeInstallMode=Native application (recommended)
english.PortableInstallMode=Portable application
english.NativeInstallDescription=Creates a Windows uninstall entry and a shared Start menu shortcut.
english.PortableInstallDescription=No uninstall entry or Start menu shortcut. Move the entire folder to use it elsewhere.
simplifiedChinese.InstallModePageTitle=选择安装模式
simplifiedChinese.InstallModePageDescription=选择 BeCoder 与此电脑的集成方式。
simplifiedChinese.NativeInstallMode=原生应用版（推荐）
simplifiedChinese.PortableInstallMode=Portable 版
simplifiedChinese.NativeInstallDescription=创建 Windows 卸载入口和公共开始菜单快捷方式。
simplifiedChinese.PortableInstallDescription=不创建卸载入口和开始菜单快捷方式，可整体移动目录使用。
english.LicenseExplanation=Please read the BeCoder terms and the GPL-3.0-or-later license. Components retain their own licenses.
simplifiedChinese.LicenseExplanation=请阅读 BeCoder 使用条款和 GPL-3.0-or-later 许可（英文原文）。独立组件保留各自许可。
english.ServiceTerms=BeCoder terms of use and third-party services%n%nBy installing BeCoder, you confirm that you have read and understood these terms, are at least 14 years old and agree to comply with all applicable BeCoder and third-party terms.%n%nWhen you request an English word lookup or switch headwords, BeCoder sends the query word, which may be a code identifier, to UApiPro without the surrounding text. Lookups use guest quota or your personal API key and account quota. Additional lookups and connection tests may also use quota.%n%nUApiPro privacy policy and user agreement: https://uapis.cn/docs/getting-started/privacy-policy%n%nThe software license below applies independently. These terms do not restrict the rights granted by the GPL.
simplifiedChinese.ServiceTerms=BeCoder 使用及第三方服务条款%n%n安装本软件即表明您已阅读并理解本条款，已满 14 周岁，并同意遵守 BeCoder 及相关第三方的所有适用条款。%n%n您主动查询英文单词或切换词头时，BeCoder 会将查询词发送至 UApiPro，不附带上下文。查询词可能是代码中的英文标识符。默认使用访客额度；配置个人 API 密钥后，使用该密钥认证并消耗个人额度。补查和测试连接也可能消耗额度。%n%nUApiPro 隐私政策和用户协议：https://uapis.cn/docs/getting-started/privacy-policy%n%n以下软件许可独立适用。上述条款不限制 GPL 授予的权利。
english.ViewThirdPartyNotices=View third-party notices
simplifiedChinese.ViewThirdPartyNotices=查看第三方声明
english.ThirdPartyNoticesTitle=Third-party notices
simplifiedChinese.ThirdPartyNoticesTitle=第三方声明
english.ThirdPartyNoticesReadFailed=Setup could not read the bundled third-party notices. Please restart Setup to try again.
simplifiedChinese.ThirdPartyNoticesReadFailed=安装程序无法读取随包第三方声明。请重新启动安装程序后再试。
english.CloseNotices=Close
simplifiedChinese.CloseNotices=关闭

english.NativeAlreadyInstalled=BeCoder already has a native installation. Reinstall into its registered folder, or uninstall it before choosing another folder.
simplifiedChinese.NativeAlreadyInstalled=BeCoder 已有原生安装。请在已登记的目录重新安装，或先卸载再选择其他目录。
english.PortableOverNative=This folder is the registered native installation. Choose a different folder for Portable mode.
simplifiedChinese.PortableOverNative=此目录是已登记的原生安装。请为 Portable 模式选择其他目录。

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopShortcut}"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\data"
Type: files; Name: "{app}\.becoder-installation.json"

[Files]
Source: "{#SourceDir}\resources\app\ThirdPartyNotices.txt"; Flags: dontcopy
Source: "*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{commonprograms}\{#NameLong}"; Filename: "{app}\{#ExeBasename}.exe"; WorkingDir: "{app}"; Check: not IsPortableMode()
Name: "{userdesktop}\{#NameLong}"; Filename: "{app}\{#ExeBasename}.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#ExeBasename}.exe"; Description: "{cm:LaunchProgram,{#NameLong}}"; Flags: nowait postinstall skipifsilent

[Code]
type
  TBeCoderGuid = record
    Data1: LongWord;
    Data2: Word;
    Data3: Word;
    Data4: array[0..7] of Byte;
  end;

const
  OwnershipMarkerName = '.becoder-installation.json';
  OwnershipMarkerPrefix = '{"schemaVersion":2,"product":"BeCoder","installationId":"';
  OwnershipMarkerSuffix = '"}';
  MaximumInstallPathLength = 70;
  LongPathBufferLength = 32768;
  FileAttributeReparsePoint = $00000400;
  InvalidFileAttributes = $FFFFFFFF;

var
  InstallationId: String;
  InstallationTarget: String;
  PortableMode: Boolean;
  InstallModePage: TWizardPage;
  NativeModeRadio: TNewRadioButton;
  PortableModeRadio: TNewRadioButton;

function IsPortableMode(): Boolean;
begin
  Result := PortableMode;
end;

function HasPortableModeParameter(): Boolean;
var
  Index: Integer;
begin
  Result := False;
  for Index := 1 to ParamCount do
  begin
    if CompareText(ParamStr(Index), '/BECODERPORTABLE=1') = 0 then
    begin
      Result := True;
      Exit;
    end;
  end;
end;

function InitializeSetup(): Boolean;
begin
  PortableMode := HasPortableModeParameter();
  Result := True;
end;

function GetWindowLongW(hWnd: HWND; nIndex: Integer): Longint;
  external 'GetWindowLongW@user32.dll stdcall';

function SetWindowLongW(hWnd: HWND; nIndex: Integer; dwNewLong: Longint): Longint;
  external 'SetWindowLongW@user32.dll stdcall';

procedure ShowThirdPartyNotices(Sender: TObject);
var
  NoticesText: AnsiString;
  NoticesForm: TSetupForm;
  NoticesMemo: TNewMemo;
  CloseButton: TNewButton;
begin
  try
    ExtractTemporaryFile('ThirdPartyNotices.txt');
    if not LoadStringFromFile(ExpandConstant('{tmp}\ThirdPartyNotices.txt'), NoticesText) then
      RaiseException(ExpandConstant('{cm:ThirdPartyNoticesReadFailed}'));
    if Length(NoticesText) = 0 then
      RaiseException(ExpandConstant('{cm:ThirdPartyNoticesReadFailed}'));
  except
    MsgBox(ExpandConstant('{cm:ThirdPartyNoticesReadFailed}'), mbError, MB_OK);
    Exit;
  end;

  NoticesForm := CreateCustomForm();
  try
    NoticesForm.Caption := ExpandConstant('{cm:ThirdPartyNoticesTitle}');
    NoticesForm.ClientWidth := ScaleX(700);
    NoticesForm.ClientHeight := ScaleY(460);
    NoticesForm.Position := poScreenCenter;

    NoticesMemo := TNewMemo.Create(NoticesForm);
    NoticesMemo.Parent := NoticesForm;
    NoticesMemo.SetBounds(ScaleX(12), ScaleY(12),
      NoticesForm.ClientWidth - ScaleX(24), NoticesForm.ClientHeight - ScaleY(60));
    NoticesMemo.ReadOnly := True;
    NoticesMemo.ScrollBars := ssBoth;
    NoticesMemo.WordWrap := False;
    NoticesMemo.Text := UTF8Decode(NoticesText);

    CloseButton := TNewButton.Create(NoticesForm);
    CloseButton.Parent := NoticesForm;
    CloseButton.SetBounds(NoticesForm.ClientWidth - ScaleX(92),
      NoticesForm.ClientHeight - ScaleY(36), ScaleX(80), ScaleY(24));
    CloseButton.Caption := ExpandConstant('{cm:CloseNotices}');
    CloseButton.ModalResult := mrOk;
    CloseButton.Default := True;
    CloseButton.Cancel := True;
    NoticesForm.ShowModal();
  finally
    NoticesForm.Free();
  end;
end;

function ReflowLicenseText(const Text: String): String;
var
  Lines: TStringList;
  DisplayLines: TStringList;
  Index: Integer;
  Line: String;
  TrimmedLine: String;
  StructuredLine: Boolean;
  PreviousStructuredLine: Boolean;
  NumberedLine: Boolean;
begin
  Lines := TStringList.Create();
  DisplayLines := TStringList.Create();
  try
    Lines.Text := Text;
    PreviousStructuredLine := False;
    for Index := 0 to Lines.Count - 1 do
    begin
      Line := Lines[Index];
      TrimmedLine := Trim(Line);
      StructuredLine := Copy(Line, 1, 4) = '    ';
      NumberedLine := (Copy(TrimmedLine, 1, 1) = '(') and
        (Copy(TrimmedLine, 2, 1) >= '0') and (Copy(TrimmedLine, 2, 1) <= '9');
      if (TrimmedLine = '') or StructuredLine or PreviousStructuredLine or
        NumberedLine or (DisplayLines.Count = 0) then
        DisplayLines.Add(TrimmedLine)
      else if DisplayLines[DisplayLines.Count - 1] = '' then
        DisplayLines.Add(TrimmedLine)
      else
        DisplayLines[DisplayLines.Count - 1] := DisplayLines[DisplayLines.Count - 1] + ' ' + TrimmedLine;
      { Preserve indented examples; centered headings need no padding. }
      if StructuredLine and (Copy(Line, 1, 5) <> '     ') then
        DisplayLines[DisplayLines.Count - 1] := Line;
      PreviousStructuredLine := StructuredLine;
    end;
    Result := DisplayLines.Text;
  finally
    DisplayLines.Free();
    Lines.Free();
  end;
end;

procedure InitializeWizard();
var
  NoticesButton: TNewButton;
  NativeDescription: TNewStaticText;
  PortableDescription: TNewStaticText;
begin
  { Buffer the native task list's themed hover repaint to avoid blank text frames. }
  SetWindowLongW(WizardForm.TasksList.Handle, -20,
    GetWindowLongW(WizardForm.TasksList.Handle, -20) or $02000000);

  { Keep the standard license layout and acceptance state. }
  WizardForm.LicenseLabel1.Caption := ExpandConstant('{cm:LicenseExplanation}');
  { Reflow only the display copy; the bundled license retains its original bytes. }
  WizardForm.LicenseMemo.Text := ExpandConstant('{cm:ServiceTerms}') + #13#10#13#10 +
    ReflowLicenseText(WizardForm.LicenseMemo.Text);
  WizardForm.LicenseMemo.WordWrap := True;
  NoticesButton := TNewButton.Create(WizardForm);
  NoticesButton.Parent := WizardForm.LicenseMemo.Parent;
  NoticesButton.SetBounds(WizardForm.LicenseMemo.Left + WizardForm.LicenseMemo.Width - ScaleX(140),
    WizardForm.LicenseNotAcceptedRadio.Top + WizardForm.LicenseNotAcceptedRadio.Height - ScaleY(23),
    ScaleX(140), ScaleY(23));
  NoticesButton.Anchors := [akRight, akBottom];
  WizardForm.LicenseAcceptedRadio.Width := NoticesButton.Left - WizardForm.LicenseAcceptedRadio.Left - ScaleX(12);
  WizardForm.LicenseNotAcceptedRadio.Width := NoticesButton.Left - WizardForm.LicenseNotAcceptedRadio.Left - ScaleX(12);
  NoticesButton.Caption := ExpandConstant('{cm:ViewThirdPartyNotices}');
  NoticesButton.OnClick := @ShowThirdPartyNotices;

  InstallModePage := CreateCustomPage(wpLicense,
    ExpandConstant('{cm:InstallModePageTitle}'),
    ExpandConstant('{cm:InstallModePageDescription}'));

  NativeModeRadio := TNewRadioButton.Create(InstallModePage);
  NativeModeRadio.Parent := InstallModePage.Surface;
  NativeModeRadio.Left := 0;
  NativeModeRadio.Top := ScaleY(8);
  NativeModeRadio.Width := InstallModePage.SurfaceWidth;
  NativeModeRadio.Height := ScaleY(24);
  NativeModeRadio.Caption := ExpandConstant('{cm:NativeInstallMode}');
  NativeModeRadio.Checked := not PortableMode;

  NativeDescription := TNewStaticText.Create(InstallModePage);
  NativeDescription.Parent := InstallModePage.Surface;
  NativeDescription.SetBounds(ScaleX(20), ScaleY(36), InstallModePage.SurfaceWidth - ScaleX(20), ScaleY(40));
  NativeDescription.AutoSize := False;
  NativeDescription.WordWrap := True;
  NativeDescription.Caption := ExpandConstant('{cm:NativeInstallDescription}');

  PortableModeRadio := TNewRadioButton.Create(InstallModePage);
  PortableModeRadio.Parent := InstallModePage.Surface;
  PortableModeRadio.Left := 0;
  PortableModeRadio.Top := ScaleY(88);
  PortableModeRadio.Width := InstallModePage.SurfaceWidth;
  PortableModeRadio.Height := ScaleY(24);
  PortableModeRadio.Caption := ExpandConstant('{cm:PortableInstallMode}');
  PortableModeRadio.Checked := PortableMode;

  PortableDescription := TNewStaticText.Create(InstallModePage);
  PortableDescription.Parent := InstallModePage.Surface;
  PortableDescription.SetBounds(ScaleX(20), ScaleY(116), InstallModePage.SurfaceWidth - ScaleX(20), ScaleY(40));
  PortableDescription.AutoSize := False;
  PortableDescription.WordWrap := True;
  PortableDescription.Caption := ExpandConstant('{cm:PortableInstallDescription}');

end;

function CoCreateGuid(var Guid: TBeCoderGuid): Integer;
  external 'CoCreateGuid@ole32.dll stdcall';

function GetFileAttributesW(lpFileName: String): LongWord;
  external 'GetFileAttributesW@kernel32.dll stdcall';

function GetLongPathNameW(lpszShortPath: String; lpszLongPath: String; cchBuffer: LongWord): LongWord;
  external 'GetLongPathNameW@kernel32.dll stdcall';

function IsHexDigit(const Value: Char): Boolean;
begin
  Result := ((Value >= '0') and (Value <= '9')) or
    ((Value >= 'a') and (Value <= 'f')) or
    ((Value >= 'A') and (Value <= 'F'));
end;

function IsValidInstallationId(const Value: String): Boolean;
var
  Index: Integer;
begin
  Result := Length(Value) = 36;
  if not Result then
    Exit;
  for Index := 1 to Length(Value) do
  begin
    if (Index = 9) or (Index = 14) or (Index = 19) or (Index = 24) then
      Result := Value[Index] = '-'
    else
      Result := IsHexDigit(Value[Index]);
    if not Result then
      Exit;
  end;
  Result := (Value[15] >= '1') and (Value[15] <= '5') and
    ((Value[20] = '8') or (Value[20] = '9') or (Value[20] = 'a') or
      (Value[20] = 'A') or (Value[20] = 'b') or (Value[20] = 'B'));
end;

function TryReadInstallationId(const Directory: String; var Value: String): Boolean;
var
  Contents: AnsiString;
  Marker: String;
begin
  Value := '';
  Result := LoadStringFromFile(AddBackslash(Directory) + OwnershipMarkerName, Contents);
  if not Result then
    Exit;
  Marker := String(Contents);
  Result := (Copy(Marker, 1, Length(OwnershipMarkerPrefix)) = OwnershipMarkerPrefix) and
    (Copy(Marker, Length(Marker) - Length(OwnershipMarkerSuffix) + 1, Length(OwnershipMarkerSuffix)) = OwnershipMarkerSuffix) and
    (Length(Marker) = Length(OwnershipMarkerPrefix) + 36 + Length(OwnershipMarkerSuffix));
  if not Result then
    Exit;
  Value := Copy(Marker, Length(OwnershipMarkerPrefix) + 1, 36);
  Result := IsValidInstallationId(Value);
end;

function CreateInstallationId(): String;
var
  Guid: TBeCoderGuid;
begin
  if CoCreateGuid(Guid) <> 0 then
    RaiseException('Setup could not create an installation identity.');
  Result := Lowercase(Format('%.8x-%.4x-%.4x-%.2x%.2x-%.2x%.2x%.2x%.2x%.2x%.2x', [
    Guid.Data1, Guid.Data2, Guid.Data3, Guid.Data4[0], Guid.Data4[1], Guid.Data4[2],
    Guid.Data4[3], Guid.Data4[4], Guid.Data4[5], Guid.Data4[6], Guid.Data4[7]
  ]));
end;

procedure SelectInstallationId(const Target: String);
var
  ExistingId: String;
begin
  if TryReadInstallationId(Target, ExistingId) then
  begin
    InstallationId := ExistingId;
    InstallationTarget := Target;
  end
  else if CompareText(InstallationTarget, Target) <> 0 then
  begin
    InstallationId := CreateInstallationId();
    InstallationTarget := Target;
  end;
end;

function OwnershipMarkerValue(): String;
begin
  Result := OwnershipMarkerPrefix + InstallationId + OwnershipMarkerSuffix;
end;

function NormalizedPath(const Value: String): String;
begin
  Result := RemoveBackslashUnlessRoot(ExpandFileName(Value));
end;

function IsDriveRoot(const Value: String): Boolean;
var
  Root: String;
begin
  Root := AddBackslash(ExtractFileDrive(NormalizedPath(Value)));
  Result := CompareText(AddBackslash(NormalizedPath(Value)), Root) = 0;
end;

function TryGetLongPathName(const Value: String; var LongPath: String): Boolean;
var
  RequiredLength: LongWord;
begin
  SetLength(LongPath, LongPathBufferLength);
  RequiredLength := GetLongPathNameW(Value, LongPath, LongPathBufferLength);
  Result := (RequiredLength > 0) and (RequiredLength < LongPathBufferLength);
  if Result then
    SetLength(LongPath, RequiredLength)
  else
    LongPath := '';
end;

function HasReparseAncestor(const Value: String): Boolean;
var
  Attributes: LongWord;
  Current: String;
  Parent: String;
begin
  Result := True;
  Current := NormalizedPath(Value);
  while True do
  begin
    Attributes := GetFileAttributesW(Current);
    if Attributes = InvalidFileAttributes then
      Exit;
    if (Attributes and FileAttributeReparsePoint) <> 0 then
      Exit;
    Parent := NormalizedPath(ExtractFileDir(Current));
    if CompareText(Parent, Current) = 0 then
      Break;
    Current := Parent;
  end;
  Result := False;
end;

function IsAsciiInstallPath(const Value: String): Boolean;
var
  Index: Integer;
begin
  Result := Length(Value) <= MaximumInstallPathLength;
  if not Result then
    Exit;
  for Index := 1 to Length(Value) do
  begin
    if Ord(Value[Index]) > 127 then
    begin
      Result := False;
      Exit;
    end;
  end;
end;

function TryResolveSupportedInstallPath(const Value: String; var Target: String): Boolean;
var
  Ancestor: String;
  CanonicalAncestor: String;
  LeafName: String;
  Parent: String;
  RelativeSuffix: String;
begin
  Result := False;
  Target := NormalizedPath(Value);
  Ancestor := Target;
  RelativeSuffix := '';
  while not DirExists(Ancestor) do
  begin
    if FileExists(Ancestor) then
      Exit;
    LeafName := ExtractFileName(Ancestor);
    Parent := NormalizedPath(ExtractFileDir(Ancestor));
    if (LeafName = '') or (CompareText(Parent, Ancestor) = 0) then
      Exit;
    if RelativeSuffix = '' then
      RelativeSuffix := LeafName
    else
      RelativeSuffix := LeafName + '\' + RelativeSuffix;
    Ancestor := Parent;
  end;
  if HasReparseAncestor(Ancestor) then
    Exit;
  if not TryGetLongPathName(Ancestor, CanonicalAncestor) then
    Exit;
  if RelativeSuffix <> '' then
    Target := NormalizedPath(AddBackslash(CanonicalAncestor) + RelativeSuffix)
  else
    Target := NormalizedPath(CanonicalAncestor);
  Result := IsAsciiInstallPath(Target);
end;

function DirectoryHasEntries(const Directory: String): Boolean;
var
  Entry: TFindRec;
begin
  Result := False;
  if FindFirst(AddBackslash(Directory) + '*', Entry) then
  begin
    try
      repeat
        if (Entry.Name <> '.') and (Entry.Name <> '..') then
        begin
          Result := True;
          Exit;
        end;
      until not FindNext(Entry);
    finally
      FindClose(Entry);
    end;
  end;
end;

function HasValidOwnershipMarker(const Directory: String): Boolean;
var
  ExistingId: String;
begin
  Result := TryReadInstallationId(Directory, ExistingId);
end;

function HasDataLossConsent(): Boolean;
var
  Index: Integer;
begin
  Result := False;
  for Index := 1 to ParamCount do
  begin
    if CompareText(ParamStr(Index), '/BECODERALLOWDATALOSS=1') = 0 then
    begin
      Result := True;
      Exit;
    end;
  end;
end;

function CheckNativeDestination(const Target: String): String;
var
  ExistingDirectory: String;
begin
  Result := '';
  if RegQueryStringValue(HKLM64,
    'Software\Microsoft\Windows\CurrentVersion\Uninstall\{#NameLong}_is1',
    'InstallLocation', ExistingDirectory) then
  begin
    if IsPortableMode() then
    begin
      if CompareText(NormalizedPath(ExistingDirectory), Target) = 0 then
        Result := ExpandConstant('{cm:PortableOverNative}');
    end
    else if CompareText(NormalizedPath(ExistingDirectory), Target) <> 0 then
      Result := ExpandConstant('{cm:NativeAlreadyInstalled}');
  end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Target: String;
  DestinationError: String;
begin
  Result := True;
  if CurPageID = InstallModePage.ID then
  begin
	if not WizardSilent then
	  PortableMode := PortableModeRadio.Checked;
    Exit;
  end;
  if CurPageID <> wpSelectDir then
    Exit;

  Target := NormalizedPath(WizardDirValue);
  if IsDriveRoot(Target) then
  begin
    SuppressibleMsgBox(ExpandConstant('{cm:UnsafeDirectory}'), mbError, MB_OK, IDOK);
    Result := False;
    Exit;
  end;
  if not TryResolveSupportedInstallPath(WizardDirValue, Target) then
  begin
    SuppressibleMsgBox(ExpandConstant('{cm:UnsupportedPath}'), mbError, MB_OK, IDOK);
    Result := False;
    Exit;
  end;
  DestinationError := CheckNativeDestination(Target);
  if DestinationError <> '' then
  begin
    SuppressibleMsgBox(DestinationError, mbError, MB_OK, IDOK);
    Result := False;
    Exit;
  end;
  if DirExists(Target) and DirectoryHasEntries(Target) and not HasValidOwnershipMarker(Target) then
  begin
    SuppressibleMsgBox(ExpandConstant('{cm:ForeignDirectory}'), mbError, MB_OK, IDOK);
    Result := False;
    Exit;
  end;
  SelectInstallationId(Target);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Target: String;
begin
  Result := '';
  Target := NormalizedPath(WizardDirValue);
  if IsDriveRoot(Target) then
  begin
    Result := ExpandConstant('{cm:UnsafeDirectory}');
    Exit;
  end;
  if not TryResolveSupportedInstallPath(WizardDirValue, Target) then
  begin
    Result := ExpandConstant('{cm:UnsupportedPath}');
    Exit;
  end;
  Result := CheckNativeDestination(Target);
  if Result <> '' then
    Exit;
  SelectInstallationId(Target);
  if not DirExists(Target) or not DirectoryHasEntries(Target) then
    Exit;
  if not HasValidOwnershipMarker(Target) then
  begin
    Result := ExpandConstant('{cm:ForeignDirectory}');
    Exit;
  end;
  if WizardSilent and not HasDataLossConsent() then
  begin
    Result := ExpandConstant('{cm:SilentReplaceBlocked}');
    Exit;
  end;
  if (not WizardSilent) and (MsgBox(ExpandConstant('{cm:ReplaceWarning}'), mbConfirmation, MB_YESNO or MB_DEFBUTTON2) <> IDYES) then
  begin
    Result := ExpandConstant('{cm:ReplaceWarning}');
    Exit;
  end;
	if not DelTree(Target, True, True, True) then
		Result := ExpandConstant('{cm:ReplaceDeleteFailed}');
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ApplicationLocale: String;
begin
  if CurStep = ssPostInstall then
  begin
    if (InstallationId = '') or not SaveStringToFile(ExpandConstant('{app}\') + OwnershipMarkerName, OwnershipMarkerValue(), False) then
      RaiseException(ExpandConstant('{cm:OwnershipMarkerFailed}'));
    if ActiveLanguage = 'english' then
      ApplicationLocale := 'en'
    else
      ApplicationLocale := 'zh-cn';
    if not ForceDirectories(ExpandConstant('{app}\data')) or
      not SaveStringToFile(ExpandConstant('{app}\data\argv.json'), '{"locale":"' + ApplicationLocale + '"}', False) then
      RaiseException(ExpandConstant('{cm:ApplicationLanguageFailed}'));
  end;
end;
