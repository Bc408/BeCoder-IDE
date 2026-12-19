/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Run after transpile-client: node scripts/test-becoder-extension-api.mts [--candidate|--release]
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, createWriteStream, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { _electron } from '@playwright/test';
import yazl from 'yazl';

const root = path.resolve(import.meta.dirname, '..');
const api = '1.150.0';
const engines = ['^1.140.0', '^1.150.0', '^1.151.0'];
const expected = [true, true, false];
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const product = read(path.join(root, 'product.json'));
const pkg = read(path.join(root, 'package.json'));
const electron = path.join(root, '.build', 'electron', `${product.nameShort}.exe`);
const mode = process.argv[2] ?? (pkg.version === '2.4.0' || product.extensionApiVersion === api ? '--release' : '--candidate');
assert.ok(process.argv.length <= 3 && ['--release', '--candidate'].includes(mode), 'Expected --candidate or --release');
if (mode === '--release') {
	assert.equal(product.extensionApiVersion, api, 'Release must use the actual product API version');
	assert.equal(pkg.version, '2.4.0', 'Release must use the actual BeCoder version');
}

// This function is the entire extension entry point in both VSIXs. No proposed API or development path.
function activate(context) {
	const vscode = require('vscode');
	const { workspace, commands } = vscode;
	const id = context.extension.id;
	const worker = typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope;
	const processHost = typeof process !== 'undefined' && !!process.versions?.node;
	const files = new vscode.EventEmitter();
	const whole = new vscode.EventEmitter();
	const registrations = [];
	let started;
	let cancelled;
	const ready = new Promise(resolve => started = resolve);
	const done = new Promise(resolve => cancelled = resolve);
	async function provide(uri, options, token) {
		if (options.cursor === 'cancel') {
			started();
			await new Promise(resolve => {
				const subscription = token.onCancellationRequested(() => {
					subscription.dispose();
					cancelled();
					resolve();
				});
			});
		}
		const item = new vscode.TimelineItem(uri ? uri.toString() : 'workspace', 12345);
		item.description = `${options.limit}/${options.triggerKind}/${options.cursor}`;
		return { items: [item], cursor: 'next' };
	}
	context.subscriptions.push(files, whole, commands.registerCommand(id, (action, resource) => {
		switch (action) {
			case 'info':
				return {
					id, version: vscode.version, worker, processHost, managed: workspace.isAgentManaged,
					installed: context.extensionMode === vscode.ExtensionMode.Production,
					fileProvider: typeof workspace.registerTimelineProvider,
					workspaceProvider: typeof workspace.registerWorkspaceTimelineProvider
				};
			case 'register':
				registrations.push(workspace.registerTimelineProvider(id, id, 'file', {
					onDidChangeTimeline: files.event, provideTimeline: provide
				}));
				registrations.push(workspace.registerWorkspaceTimelineProvider(id, id, {
					onDidChangeWorkspaceTimeline: whole.event,
					provideWorkspaceTimeline: (options, token) => provide(undefined, options, token)
				}));
				context.subscriptions.push(...registrations);
				break;
			case 'change':
				files.fire(vscode.Uri.parse(resource));
				whole.fire();
				break;
			case 'started': return ready;
			case 'cancelled': return done;
			case 'dispose':
				for (const registration of registrations) {
					registration.dispose();
				}
				break;
			default: throw new Error(`Unexpected probe action: ${action}`);
		}
	}));
}

// Executed by Playwright in the unmodified desktop workbench. The contribution only obtains
// live services: provider calls, change notifications and cancellation all cross real host IPC.
async function exercise({ ids, project }) {
	const load = name => import(new URL(`vs/${name}.js`, globalThis._VSCODE_FILE_ROOT).href);
	const { registerWorkbenchContribution2, WorkbenchPhase } = await load('workbench/common/contributions');
	const { IInstantiationService } = await load('platform/instantiation/common/instantiation');
	const { ICommandService } = await load('platform/commands/common/commands');
	const { IExtensionService } = await load('workbench/services/extensions/common/extensions');
	const { IExtensionGalleryService, IExtensionManagementService } = await load('platform/extensionManagement/common/extensionManagement');
	const { IExtensionsScannerService } = await load('platform/extensionManagement/common/extensionsScannerService');
	const { ITimelineService } = await load('workbench/contrib/timeline/common/timeline');
	const { CancellationTokenSource, CancellationToken } = await load('base/common/cancellation');
	const { URI } = await load('base/common/uri');
	const ready = Promise.withResolvers();
	class Probe {
		constructor(services) { ready.resolve(services); }
	}
	IInstantiationService(Probe, undefined, 0);
	registerWorkbenchContribution2('becoder.extensionApiProbe', Probe, WorkbenchPhase.AfterRestored);
	const { commands, extensions, scanner, gallery, management, timeline } = (await ready.promise).invokeFunction(getter => ({
		commands: getter.get(ICommandService), extensions: getter.get(IExtensionService),
		scanner: getter.get(IExtensionsScannerService), management: getter.get(IExtensionManagementService),
		gallery: getter.get(IExtensionGalleryService),
		timeline: getter.get(ITimelineService)
	}));
	await extensions.whenInstalledExtensionsRegistered();
	const scanned = await scanner.scanAllUserExtensions();
	const valid = ids.map(id => scanned.find(item => item.identifier.id === id)?.isValid);
	const available = await Promise.all(ids.map(async id => !!await extensions.getExtension(id)));
	console.log('D4 scan', JSON.stringify({ valid, available }));
	const targetPlatform = await management.getTargetPlatform();
	const offer = { id: 'becoder-probe.offer' };
	const versions = await gallery.getAllCompatibleVersions(offer, false, targetPlatform);
	const [update] = await gallery.getExtensions([{ ...offer, currentVersion: '1.0.0' }], { targetPlatform, compatible: true }, CancellationToken.None);
	console.log('D4 gallery', JSON.stringify({ versions, update: update?.version }));
	const hosts = [];
	for (const id of ids.slice(0, 2)) {
		const run = (action, ...args) => commands.executeCommand(id, action, ...args);
		const info = await run('info');
		console.log('D4 host', JSON.stringify(info));
		if (info.workspaceProvider !== 'function') {
			hosts.push({ info });
			continue;
		}
		const file = URI.joinPath(URI.file(project), 'main.cpp');
		const events = [];
		const changes = Promise.withResolvers();
		const removed = Promise.withResolvers();
		const listeners = [timeline.onDidChangeTimeline(e => {
			if (e.id === id) {
				events.push([e.workspace, e.uris?.map(uri => uri.toString())]);
				if (events.length === 2) { changes.resolve(); }
			}
		}), timeline.onDidChangeProviders(e => {
			if (e.removed?.includes(id) && !timeline.getSources().some(source => source.id === id)) { removed.resolve(); }
		})];
		const token = new CancellationTokenSource();
		const request = (uri, cursor, source = token) => timeline.getTimeline(id, uri, { limit: 4, triggerKind: 1, cursor }, source);
		try {
			await run('register');
			const resource = await request(file, undefined).result;
			const workspace = await request(undefined, resource.cursor).result;
			await run('change', file.toString());
			await changes.promise;
			const pending = request(file, 'cancel').result;
			await run('started');
			token.cancel();
			await run('cancelled');
			const late = await pending;
			await run('dispose');
			await removed.promise;
			// A cancelled token would reject even a still-registered provider.
			const fresh = new CancellationTokenSource();
			try {
				hosts.push({ info, events, file: file.toString(), resource, workspace,
					cancelled: late === undefined, disposed: !request(file, undefined, fresh) && !request(undefined, undefined, fresh) });
			} finally {
				fresh.dispose(true);
			}
		} finally {
			token.dispose(true);
			for (const listener of listeners) { listener.dispose(); }
		}
	}
	return { valid, available, targetPlatform, versions: versions.map(item => item.version), update: update?.version, hosts };
}

async function install(app: string, extensions: string, env: NodeJS.ProcessEnv, flags: string[]) {
	const ids = ['becoder-probe.desktop', 'becoder-probe.worker', 'becoder-probe.future'];
	const source = `exports.activate = ${activate.toString()};`;
	const results = [];
	for (const [index, id] of ids.entries()) {
		const [publisher, name] = id.split('.');
		const manifest = JSON.stringify({
			publisher, name, version: '1.0.0', engines: { vscode: engines[index] },
			[index === 1 ? 'browser' : 'main']: './extension.js', activationEvents: [`onCommand:${id}`]
		});
		const vsix = path.join(app, `${id}.vsix`);
		const zip = new yazl.ZipFile();
		zip.addBuffer(Buffer.from(manifest), 'extension/package.json');
		zip.addBuffer(Buffer.from(source), 'extension/extension.js');
		zip.end();
		await pipeline(zip.outputStream, createWriteStream(vsix));
		const args = [path.join(app, 'out/cli.js'), app, ...flags, '--install-extension', vsix];
		const options = { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, cwd: app, timeout: 20000, windowsHide: true };
		try {
			const { stdout } = await promisify(execFile)(electron, args, options);
			assert.ok(stdout.includes(`${id}.vsix`) && stdout.includes('successfully installed'), stdout);
			results.push(true);
		} catch (error) {
			const output = `${error.stdout}\n${error.stderr}`;
			if (error.code !== 1 || !output.includes(id) || !output.includes(`not compatible with VS Code '${api}'`)) {
				throw error;
			}
			results.push(false);
		}
		const location = path.join(extensions, `${id}-1.0.0`);
		if (!results[index]) {
			// A refused installation must still be offered to the scanner as a real on-disk user copy.
			mkdirSync(location);
			writeFileSync(path.join(location, 'package.json'), manifest);
			writeFileSync(path.join(location, 'extension.js'), source);
		}
		assert.equal(readFileSync(path.join(location, 'extension.js'), 'utf8'), source);
	}
	console.log('D4 VSIX', results);
	assert.deepEqual(results, expected, 'VSIX compatibility');
	return ids;
}

const serviceUrl = 'https://127.0.0.1:49881/vscode/gallery';
const date = '2026-12-18T00:00:00Z';
const offer = {
	extensionId: '4730c476-9982-49bd-a80b-313d373f35f7', extensionName: 'offer', displayName: 'Offer',
	publisher: { publisherName: 'becoder-probe', publisherId: 'probe', displayName: 'BeCoder Probe' },
	versions: engines.map((engine, i) => ({
		version: `${i + 1}.0.0`, targetPlatform: 'win32-x64', assetUri: serviceUrl, fallbackAssetUri: serviceUrl,
		lastUpdated: date, files: [], properties: [{ key: 'Microsoft.VisualStudio.Code.Engine', value: engine }]
	})).reverse(),
	flags: '', statistics: [], tags: [], categories: [], releaseDate: date, publishedDate: date, lastUpdated: date
};

async function bounded<T>(promise: Promise<T>, label: string, timeout: number): Promise<T> {
	const deadline = Promise.withResolvers<never>();
	const timer = setTimeout(() => deadline.reject(new Error(`D4 timed out: ${label}`)), timeout);
	try {
		return await Promise.race([promise, deadline.promise]);
	} finally {
		clearTimeout(timer);
	}
}

async function probe(temp: string) {
	// BeCoder resolves packaged data two levels above app.getAppPath(), even for a renamed development executable.
	const app = path.join(temp, 'resources/app');
	const data = path.join(temp, 'data');
	const project = path.join(temp, 'project');
	const profile = path.join(data, 'user-data');
	const extensions = path.join(data, 'extensions');
	const env: NodeJS.ProcessEnv = { ...process.env, VSCODE_DEV: '1', VSCODE_PORTABLE: data, NODE_ENV: 'development', TEMP: temp, TMP: temp };
	for (const key of ['ELECTRON_RUN_AS_NODE', 'VSCODE_DEV_SERVER_URL', 'VSCODE_APPDATA', 'VSCODE_EXTENSIONS', 'VSCODE_IPC_HOOK_CLI', 'NODE_OPTIONS']) {
		delete env[key];
	}
	for (const dir of [project, extensions, path.join(app, 'extensions'), path.join(profile, 'User')]) {
		mkdirSync(dir, { recursive: true });
	}
	writeFileSync(path.join(project, 'main.cpp'), 'int main(){}\n');
	writeFileSync(path.join(profile, 'User/settings.json'), JSON.stringify({
		'extensions.webWorker': true, 'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false,
		'workbench.startupEditor': 'none', 'telemetry.telemetryLevel': 'off'
	}));
	cpSync(path.join(root, 'out'), path.join(app, 'out'), {
		recursive: true, filter: file => path.basename(file) !== 'test' && !file.endsWith('.map')
	});
	// transpile-client alone may omit the font normally copied by build/lib/compilation.ts.
	cpSync(path.join(root, 'node_modules/@vscode/codicons/dist/codicon.ttf'),
		path.join(app, 'out/vs/base/browser/ui/codicons/codicon/codicon.ttf'), { force: false });
	for (const folder of ['node_modules', 'resources']) {
		symlinkSync(path.join(root, folder), path.join(app, folder), 'junction');
	}
	writeFileSync(path.join(app, 'package.json'), JSON.stringify(pkg));
	const configuration = { ...product };
	if (mode === '--candidate') {
		configuration.extensionApiVersion = api;
	}
	const flags = [`--user-data-dir=${profile}`, `--extensions-dir=${extensions}`, '--disable-telemetry', '--disable-experiments', '--locale=en'];
	const config = path.join(app, 'product.json');
	// Prevent CLI enrichment from contacting the public marketplace while installing the local VSIXs.
	delete configuration.extensionsGallery;
	writeFileSync(config, JSON.stringify(configuration));
	const ids = await install(app, extensions, env, flags);
	configuration.extensionsGallery = { serviceUrl, latestUrlTemplate: `${serviceUrl}/{publisher}/{name}/latest`, controlUrl: `${serviceUrl}/control` };
	writeFileSync(config, JSON.stringify(configuration));
	const desktop = await _electron.launch({
		executablePath: electron, cwd: app, env, timeout: 25000,
		args: [app, ...flags, '--hidden-window', `--extensionTestsPath=${app}`, '--skip-welcome', '--skip-release-notes',
			'--disable-updates', '--use-inmemory-secretstorage', '--disable-workspace-trust', '--no-cached-data', '--disable-gpu', project]
	});
	const child = desktop.process();
	try {
		const page = await desktop.firstWindow({ timeout: 20000 });
		const startup = Promise.withResolvers<never>();
		page.on('pageerror', error => startup.reject(error));
		page.on('requestfailed', request => console.error(request.failure()?.errorText, request.url()));
		page.on('console', message => {
			if (message.text().includes('D4 ')) {
				console.log(message.text());
			} else if (message.type() === 'error') {
				console.error(message.text().slice(0, 500), message.location().url);
			}
			if (message.text().includes('CyclicDependencyError')) { startup.reject(new Error(message.text())); }
		});
		let queries = 0;
		await page.route(/^https?:/, route => {
			const request = route.request();
			if (request.url() === `${serviceUrl}/extensionquery`) {
				const extensions = request.postData()?.includes('becoder-probe.offer') ? [offer] : [];
				queries += extensions.length;
				const resultMetadata = [{ metadataType: 'ResultCount', metadataItems: [{ name: 'TotalCount', count: extensions.length }] }];
				return route.fulfill({ json: { results: [{ extensions, resultMetadata }] } });
			}
			if (request.url() === `${serviceUrl}/becoder-probe/offer/latest`) {
				return route.fulfill({ json: { ...offer, versions: offer.versions.slice(0, 1) } });
			}
			return route.abort();
		});
		await Promise.race([page.waitForSelector('.monaco-workbench', { state: 'attached', timeout: 20000 }), startup.promise]);
		assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile, 'Unexpected desktop profile');
		assert.ok(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(win => !win.isVisible())), 'Window must stay hidden');
		const result = await bounded(Promise.race([page.evaluate(exercise, { ids, project }), startup.promise]), 'scan, update and host IPC', 30000);
		assert.ok(queries > 0, 'No Open VSX query reached the fixture');
		assert.equal(result.targetPlatform, 'win32-x64');
		assert.deepEqual(result.versions.sort(), ['1.0.0', '2.0.0'], 'Gallery compatible versions');
		assert.equal(result.update, '2.0.0', 'Latest compatible update');
		assert.deepEqual(result.valid, expected, 'User scan including invalid copies');
		assert.deepEqual(result.available, expected, 'Registered user extensions');
		assert.equal(result.hosts.length, 2);
		for (const [i, host] of result.hosts.entries()) {
			assert.deepEqual(host.info, {
				id: ids[i], version: api, worker: i === 1, processHost: i === 0, installed: true,
				managed: false, fileProvider: 'function', workspaceProvider: 'function'
			});
			assert.deepEqual(host.events, [[false, [host.file]], [true, undefined]]);
			assert.equal(host.resource.items[0].label, host.file);
			assert.equal(host.workspace.items[0].label, 'workspace');
			assert.equal(host.workspace.items[0].description, '4/1/next');
			assert.ok(host.cancelled && host.disposed, `Late result or stale registration: ${ids[i]}`);
		}
	} finally {
		try {
			await bounded(desktop.close(), 'Electron shutdown', 10000);
		} finally {
			if (child.exitCode === null && child.signalCode === null) {
				const exit = new Promise<void>(resolve => child.once('exit', () => resolve()));
				child.kill();
				await bounded(exit, 'Electron process exit', 5000);
			}
		}
	}
}

const temp = mkdtempSync(path.join(realpathSync(tmpdir()), 'bc-api-'));
const identity = lstatSync(temp, { bigint: true });
try {
	// allow-any-unicode-next-line
	console.log('D4 验证两个宿主及版本协商', mode, pkg.version, api, engines);
	await probe(temp);
} finally {
	const current = lstatSync(temp, { bigint: true });
	assert.ok(current.isDirectory() && realpathSync(temp) === temp && identity.dev === current.dev && identity.ino === current.ino, 'Temporary profile was replaced');
	rmSync(temp, { recursive: true, maxRetries: 4, retryDelay: 200 });
}
console.log('D4 OK: gallery / VSIX / scan / update / desktop + worker timeline lifecycle');
