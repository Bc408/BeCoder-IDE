/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'child_process';
import path from 'path';
import { test } from 'node:test';

test('Setup snapshot guards handle empty, single and multiple entries without accepting real changes', { skip: process.platform !== 'win32' }, () => {
	const verifier = path.resolve(import.meta.dirname, '../../azure-pipelines/win32/verify-becoder-setup.ps1');
	const script = String.raw`
$ErrorActionPreference = 'Stop'
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:BC_SETUP_VERIFIER, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
foreach ($name in @('Get-BeCoderNamedRegistrySnapshot', 'Assert-RegistryIntegrationUnchanged')) {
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
