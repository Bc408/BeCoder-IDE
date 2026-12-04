/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { test } from 'node:test';

test('Setup static guards reject additional launch entries and external execution families', { skip: process.platform !== 'win32' }, () => {
	const verifier = path.resolve(import.meta.dirname, '../../azure-pipelines/win32/verify-becoder-setup.ps1');
	const script = String.raw`
$ErrorActionPreference = 'Stop'
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:BC_SETUP_VERIFIER, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
$definition = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-InnoSection' }, $true)
. ([scriptblock]::Create($definition.Extent.Text))
$checks = @($ast.FindAll({ param($node)
	($node -is [System.Management.Automation.Language.ForEachStatementAst] -and $node.Variable.VariablePath.UserPath -eq 'forbiddenPattern') -or
	($node -is [System.Management.Automation.Language.AssignmentStatementAst] -and $node.Left.Extent.Text -eq '$runEntries') -or
	($node -is [System.Management.Automation.Language.IfStatementAst] -and $node.Extent.Text.Contains('Setup may only offer the application launch'))
}, $true) | ForEach-Object { [scriptblock]::Create($_.Extent.Text) })
if ($checks.Count -ne 3) { throw 'Missing production static launch checks.' }
$original = Get-Content -LiteralPath $env:BC_SETUP_SCRIPT -Raw
$extra = 'Description: "extra"; Filename: "{sys}\cmd.exe"; Parameters: "/c exit 0"; Flags: runhidden'
$newline = [Environment]::NewLine
$cases = @(
	@{ Name = 'original'; Text = $original; Reject = $false },
	@{ Name = 'comments'; Text = $original.Replace('[Run]', "[Run]$newline; launch only$newline"); Reject = $false },
	@{ Name = 'reordered extra entry'; Text = $original.Replace('[Run]', "[Run]$newline$extra"); Reject = $true },
	@{ Name = 'duplicate Run section'; Text = $original + "$newline[Run]$newline$extra$newline"; Reject = $true }
)
foreach ($command in @('Exec', 'ExecAsOriginalUser', 'ExecAndCaptureOutput', 'ShellExec', 'ShellExecAsOriginalUser')) {
	$cases += @{ Name = $command; Text = $original + "$newline procedure Extra; begin $command('unexpected'); end;"; Reject = $true }
}
$accepted = @()
foreach ($case in $cases) {
	$setupScript = $case.Text
	$rejected = $false
	try { foreach ($check in $checks) { . $check } } catch { $rejected = $true }
	if ($rejected -ne $case.Reject) { $accepted += $case.Name }
}
if ($accepted.Count) { throw "Incorrect launch guard verdicts: $($accepted -join ', ')" }
Write-Output 'Setup static launch matrix passed.'
`;
	const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
		env: { ...process.env, BC_SETUP_VERIFIER: verifier, BC_SETUP_SCRIPT: path.resolve(import.meta.dirname, '../../win32/becoder.iss') }, encoding: 'utf8', timeout: 30_000, windowsHide: true
	});
	assert.ifError(result.error);
	assert.strictEqual(result.status, 0, result.stdout + result.stderr);
	assert.match(result.stdout, /Setup static launch matrix passed/);
});

test('Setup registry attribution resolves relative stage paths before matching absolute registry values', { skip: process.platform !== 'win32' }, () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-stage-input-'));
	try {
		fs.mkdirSync(path.join(root, 'nested'));
		fs.mkdirSync(path.join(root, 'stage'));
		const script = String.raw`
$ErrorActionPreference = 'Stop'
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:BC_SETUP_VERIFIER, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
Set-Location -LiteralPath $env:BC_STAGE_PARENT
$StagedPackagePath = '.\nested\..\stage'
$normalization = $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.AssignmentStatementAst] -and $node.Left.Extent.Text -eq '$StagedPackagePath' }, $true)
foreach ($assignment in $normalization) { . ([scriptblock]::Create($assignment.Extent.Text)) }
$definition = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-RegistryIntegrationChanges' }, $true)
. ([scriptblock]::Create($definition.Extent.Text))
function Set-Content { param([Parameter(ValueFromPipeline = $true)]$Value, $LiteralPath, $Encoding) }
function Write-Host { }
$row = 'HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\App Paths\helper.exe||String|' + (ConvertTo-Json (Join-Path $env:BC_CANONICAL_STAGE 'bin\helper.exe') -Compress)
$changes = @(Get-RegistryIntegrationChanges -Before @() -After @($row) -DiagnosticPath 'unused')
if ($changes.Count -ne 1) { throw 'Canonical stage path was misclassified as unrelated host data.' }
`;
		const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
			env: {
				...process.env,
				BC_SETUP_VERIFIER: path.resolve(import.meta.dirname, '../../azure-pipelines/win32/verify-becoder-setup.ps1'),
				BC_STAGE_PARENT: root,
				// Resolve independently: Windows temporary directories can use 8.3 aliases.
				BC_CANONICAL_STAGE: fs.realpathSync.native(path.join(root, 'stage'))
			}, encoding: 'utf8', timeout: 30_000, windowsHide: true
		});
		assert.ifError(result.error);
		assert.strictEqual(result.status, 0, result.stdout + result.stderr);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test('Setup snapshot guards handle empty, single and multiple entries without accepting real changes', { skip: process.platform !== 'win32' }, () => {
	const verifier = path.resolve(import.meta.dirname, '../../azure-pipelines/win32/verify-becoder-setup.ps1');
	const script = String.raw`
$ErrorActionPreference = 'Stop'
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:BC_SETUP_VERIFIER, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
foreach ($name in @('Get-BeCoderNamedRegistrySnapshot', 'Get-RegistryIntegrationChanges', 'Assert-RegistryIntegrationUnchanged')) {
	$definition = $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name }, $true)
	. ([scriptblock]::Create($definition.Extent.Text))
}

# Keep the real named-registry collector; replace only external reads and diagnostic writes.
function reg.exe {
	param($operation, $hive, $find, $term, $keys, $recursive)
	$global:LASTEXITCODE = if ($script:rows.Count) { 0 } else { 1 }
	if ($hive -eq 'HKCU\Software' -and $term -eq 'BeCoder') { $script:rows }
}
function Get-ShortcutSnapshot { $script:rows }
function Get-RegistryIntegrationSnapshot { $script:rows }
function Set-Content { param([Parameter(ValueFromPipeline = $true)]$Value, $LiteralPath, $Encoding) }
function Write-Host { }

$snapshotNames = @('shortcutsBefore', 'registryBefore', 'namedRegistryBefore', 'shortcutsAfter', 'registryAfter', 'namedRegistryAfter', 'nativeRegistryBefore', 'nativeNamedRegistryBefore', 'nativeShortcutsBefore', 'nativeRegistryDuringTest', 'nativeRegistryAfterInstall')
$changeNames = @('nativeShortcutChanges', 'nativeRegistryChangesAfterUninstall', 'nativeNamedRegistryChangesAfterUninstall')
$assignments = @($ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.AssignmentStatementAst] -and $node.Left -is [System.Management.Automation.Language.VariableExpressionAst] }, $true))
$snapshotAssignments = @($assignments | Where-Object { $_.Left.VariablePath.UserPath -in $snapshotNames })
$changeAssignments = @($assignments | Where-Object { $_.Left.VariablePath.UserPath -in $changeNames })
if ($snapshotAssignments.Count -ne $snapshotNames.Count -or $changeAssignments.Count -ne $changeNames.Count) { throw 'Missing production snapshot assignment.' }
$guardMessages = @('BeCoder Setup changed a desktop or Start-menu shortcut', 'BeCoder Setup created or modified a BeCoder-named registry entry.', 'BeCoder Native application uninstall did not restore registry and shortcut state.')
$guards = foreach ($message in $guardMessages) {
	$guard = @($ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.IfStatementAst] -and $node.Extent.Text.Contains($message) }, $true))
	if ($guard.Count -ne 1) { throw "Missing production snapshot guard: $message" }
	[scriptblock]::Create($guard[0].Extent.Text)
}
$verificationRoot = 'unused-diagnostic-directory'

foreach ($count in @(0, 1, 2)) {
	$script:rows = @(for ($index = 0; $index -lt $count; $index++) { "HKEY_CURRENT_USER\Software\BeCoder\Fixture$index" })
	foreach ($assignment in $snapshotAssignments) {
		. ([scriptblock]::Create($assignment.Extent.Text))
		$variable = Get-Variable -Name $assignment.Left.VariablePath.UserPath
		if ($variable.Value -isnot [array] -or $variable.Value.Count -ne $count) { throw "Snapshot $($variable.Name) lost array shape for $count entries." }
	}
	Assert-RegistryIntegrationUnchanged -Before $registryBefore -After $registryAfter -DiagnosticPath 'unused'
	foreach ($assignment in $changeAssignments) {
		. ([scriptblock]::Create($assignment.Extent.Text))
		if ((Get-Variable -Name $assignment.Left.VariablePath.UserPath).Value.Count -ne 0) { throw 'Equal snapshots reported a change.' }
	}
	foreach ($guard in $guards) { . $guard }

	$script:rows = @('HKEY_CURRENT_USER\Software\BeCoder\Changed') + @($script:rows | Select-Object -Skip 1)
	foreach ($assignment in $snapshotAssignments | Where-Object { $_.Left.VariablePath.UserPath -in @('shortcutsAfter', 'registryAfter', 'namedRegistryAfter') }) {
		. ([scriptblock]::Create($assignment.Extent.Text))
	}
	foreach ($assignment in $changeAssignments) { . ([scriptblock]::Create($assignment.Extent.Text)) }
	$actions = @({ Assert-RegistryIntegrationUnchanged -Before $registryBefore -After $registryAfter -DiagnosticPath 'unused' }) + $guards
	foreach ($action in $actions) {
		$rejected = $false
		try { . $action } catch {
			if ($_.Exception.Message -notmatch 'BeCoder (?:Setup changed a monitored Windows integration registry key|Setup changed a desktop or Start-menu shortcut|Setup created or modified a BeCoder-named registry entry|Native application uninstall did not restore registry and shortcut state)') { throw }
			$rejected = $true
		}
		if (-not $rejected) { throw 'The production snapshot guard accepted a real change.' }
	}
	$nativeChanges = @{}
	foreach ($name in $changeNames) { $nativeChanges[$name] = (Get-Variable -Name $name).Value }
	foreach ($changedName in $changeNames) {
		foreach ($name in $changeNames) { Set-Variable -Name $name -Value @() }
		Set-Variable -Name $changedName -Value $nativeChanges[$changedName]
		$rejected = $false
		try { . $guards[2] } catch {
			if (-not $_.Exception.Message.Contains($guardMessages[2])) { throw }
			$rejected = $true
		}
		if (-not $rejected) { throw "Native uninstall guard accepted an isolated $changedName change." }
	}
}
Write-Output 'Setup snapshot matrix passed: empty, single, multiple, unchanged and changed.'
`;
	const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
		env: { ...process.env, BC_SETUP_VERIFIER: verifier }, encoding: 'utf8', timeout: 30_000, windowsHide: true
	});
	assert.ifError(result.error);
	assert.strictEqual(result.status, 0, result.stdout + result.stderr);
	assert.match(result.stdout, /Setup snapshot matrix passed/);
});

test('Setup registry guards distinguish host changes from product integration without losing old ownership', { skip: process.platform !== 'win32' }, () => {
	const verifier = path.resolve(import.meta.dirname, '../../azure-pipelines/win32/verify-becoder-setup.ps1');
	const script = String.raw`
$ErrorActionPreference = 'Stop'
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:BC_SETUP_VERIFIER, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
foreach ($name in @('Get-RegistryIntegrationChanges', 'Assert-RegistryIntegrationUnchanged')) {
	$definition = $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name }, $true)
	if ($definition.Count) { . ([scriptblock]::Create($definition[0].Extent.Text)) }
}
$verificationRoot = 'C:\isolated-fixture'
$StagedPackagePath = 'D:\stage-fixture'
$SetupPath = 'D:\setup-fixture\setup.exe'
function Set-Content { param([Parameter(ValueFromPipeline = $true)]$Value, $LiteralPath, $Encoding) $script:diagnostic += $Value }
function Write-Host { param($Object) $script:printed += $Object }
function Write-Warning { param($Message) $script:printed += $Message }
function Assert-Case {
	param([string[]]$Before, [string[]]$After, [bool]$Reject, [string]$AllowedRegistryKey = '')
	$script:diagnostic = ''
	$script:printed = ''
	$rejected = $false
	try {
		if ($AllowedRegistryKey) {
			Assert-RegistryIntegrationUnchanged -Before $Before -After $After -DiagnosticPath 'unused' -AllowedRegistryKey $AllowedRegistryKey
		} else {
			Assert-RegistryIntegrationUnchanged -Before $Before -After $After -DiagnosticPath 'unused'
		}
	} catch {
		if ($_.Exception.Message -notmatch 'BeCoder Setup changed a monitored Windows integration registry key') { throw }
		$rejected = $true
	}
	if ($rejected -ne $Reject) { throw "Unexpected registry verdict: reject=$Reject allowed=$AllowedRegistryKey before=$Before after=$After diagnostics=$script:diagnostic" }
	if (($script:diagnostic + $script:printed).Contains('private-value')) { throw 'Registry values leaked into diagnostics.' }
}
$hostRows = @(
	'HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\App Paths\wsl.exe||String|"C:\\Windows\\System32\\wsl.exe"',
	'HKEY_CURRENT_USER\Software\RegisteredApplications\PackagedApps|Microsoft.WindowsFeedbackHub_8wekyb3d8bbwe!App|String|"private-value"'
)
Assert-Case -Before @() -After $hostRows -Reject $false
if (-not $script:diagnostic.Contains('wsl.exe') -or -not $script:diagnostic.Contains('WindowsFeedbackHub')) { throw 'Host differences were not retained.' }
$key = 'HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\App Paths\helper.exe'
foreach ($owned in @(
	($key + '|Path|String|"C:\\isolated-fixture\\bin"'),
	($key + '|Path|String|"d:\\STAGE-fixture\\bin"'),
	($key + '|Path|String|"D:\\setup-fixture\\setup.exe"'),
	($key + '|BeCoder|String|"private-value"'),
	($key + '|Path|String|"Bc408"'),
	'HKEY_CURRENT_USER\Software\BeCoder|<empty>'
)) {
	Assert-Case -Before @() -After @($owned) -Reject $true
	Assert-Case -Before @($owned) -After @() -Reject $true
}
$ownedPath = $key + '|Path|String|"C:\\isolated-fixture\\bin"'
$oldValue = $key + '||String|"private-value"'
$newValue = $key + '||String|"unrelated"'
Assert-Case -Before @($ownedPath, $oldValue) -After @($ownedPath, $newValue) -Reject $true
Assert-Case -Before @($ownedPath) -After @($key + '|Path|String|"unrelated"') -Reject $true
foreach ($environment in @('HKEY_CURRENT_USER\Environment', 'HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\Session Manager\Environment')) {
	Assert-Case -Before @() -After @($environment + '|Fixture|String|"private-value"') -Reject $true
}
$nativeKey = 'HKEY_LOCAL_MACHINE\Software\Microsoft\Windows\CurrentVersion\Uninstall\BeCoder_is1'
$nativeRow = $nativeKey + '|DisplayName|String|"BeCoder"'
Assert-Case -Before @() -After @($nativeRow) -Reject $false -AllowedRegistryKey $nativeKey
Assert-Case -Before @() -After @($nativeRow) -Reject $true
foreach ($wrongKey in @($nativeKey.Replace('HKEY_LOCAL_MACHINE', 'HKEY_CURRENT_USER'), $nativeKey.Replace('Software\', 'Software\WOW6432Node\'), ($nativeKey + '-other'))) {
	Assert-Case -Before @() -After @($wrongKey + '|DisplayName|String|"BeCoder"') -Reject $true -AllowedRegistryKey $nativeKey
}
Assert-Case -Before @() -After @($nativeRow, $ownedPath) -Reject $true -AllowedRegistryKey $nativeKey
Write-Output 'Setup registry ownership matrix passed.'
`;
	const result = spawnSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
		env: { ...process.env, BC_SETUP_VERIFIER: verifier }, encoding: 'utf8', timeout: 30_000, windowsHide: true
	});
	assert.ifError(result.error);
	assert.strictEqual(result.status, 0, result.stdout + result.stderr);
	assert.match(result.stdout, /Setup registry ownership matrix passed/);
});
