/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

// Test-only transport. No product provider or result filtering participates in the probe.
async function startClangd(options) {
	const pending = new Map();
	const notifications = [];
	const waiters = new Set();
	const transcript = [];
	let sequence = 0;
	let buffer = Buffer.alloc(0);
	let stopped = false;
	const child = spawn(options.executable, options.arguments, {
		cwd: options.root,
		env: options.environment,
		windowsHide: true,
		stdio: ['pipe', 'pipe', 'pipe']
	});
	const log = fs.createWriteStream(options.logPath);
	child.stderr.pipe(log);
	const exited = new Promise(resolve => child.once('close', (code, signal) => {
		stopped = true;
		for (const item of pending.values()) {
			clearTimeout(item.timer);
			item.reject(new Error(`clangd exited: ${code ?? signal}`));
		}
		pending.clear();
		resolve({ code, signal });
	}));
	function send(message) {
		transcript.push({ direction: 'send', message });
		const body = Buffer.from(JSON.stringify(message));
		child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
		child.stdin.write(body);
	}
	function request(method, params, timeout = 20000, signal) {
		return new Promise((resolve, reject) => {
			const id = ++sequence;
			const cancel = () => notify('$/cancelRequest', { id });
			const finish = callback => value => {
				signal?.removeEventListener('abort', cancel);
				callback(value);
			};
			const timer = setTimeout(() => {
				pending.delete(id);
				finish(reject)(new Error(`Request timeout: ${method}`));
			}, timeout);
			pending.set(id, { resolve: finish(resolve), reject: finish(reject), timer });
			send({ jsonrpc: '2.0', id, method, params });
			signal?.addEventListener('abort', cancel, { once: true });
			if (signal?.aborted) { cancel(); }
		});
	}
	function notify(method, params) {
		send({ jsonrpc: '2.0', method, params });
	}
	function receive(message) {
		transcript.push({ direction: 'receive', message });
		if (message.method && message.id !== undefined) {
			const observed = options.onServerRequest?.(message);
			const result = observed !== undefined ? observed : message.method === 'workspace/configuration'
				? message.params.items.map(() => null) : null;
			send({ jsonrpc: '2.0', id: message.id, result });
		} else if (message.id !== undefined) {
			const item = pending.get(message.id);
			if (!item) { return; }
			pending.delete(message.id);
			clearTimeout(item.timer);
			if (message.error) {
				item.reject(Object.assign(new Error(message.error.message), { protocolError: message.error }));
			} else {
				item.resolve(message.result);
			}
		} else {
			notifications.push(message);
			for (const waiter of waiters) { waiter(message); }
		}
	}
	child.stdout.on('data', chunk => {
		buffer = Buffer.concat([buffer, chunk]);
		while (true) {
			const headerEnd = buffer.indexOf('\r\n\r\n');
			if (headerEnd < 0) { return; }
			const match = /Content-Length:\s*(\d+)/i.exec(buffer.subarray(0, headerEnd).toString());
			if (!match) { child.kill(); return; }
			const length = Number(match[1]);
			if (buffer.length < headerEnd + 4 + length) { return; }
			const body = buffer.subarray(headerEnd + 4, headerEnd + 4 + length);
			buffer = buffer.subarray(headerEnd + 4 + length);
			receive(JSON.parse(body.toString()));
		}
	});
	child.once('error', error => {
		stopped = true;
		for (const item of pending.values()) {
			clearTimeout(item.timer);
			item.reject(error);
		}
		pending.clear();
	});
	function waitForNotification(predicate, after = 0) {
		const existing = notifications.slice(after).find(predicate);
		if (existing) { return Promise.resolve(existing); }
		return new Promise((resolve, reject) => {
			const waiter = message => {
				if (predicate(message)) {
					clearTimeout(timer);
					waiters.delete(waiter);
					resolve(message);
				}
			};
			const timer = setTimeout(() => {
				waiters.delete(waiter);
				reject(new Error('clangd notification timeout'));
			}, 20000);
			waiters.add(waiter);
		});
	}
	async function stop() {
		if (!stopped) {
			try {
				await request('shutdown', null, 3000);
				notify('exit', undefined);
			} catch {
				child.kill();
			}
			const timer = setTimeout(() => child.kill(), 3000);
			await exited;
			clearTimeout(timer);
		}
		log.end();
		if (options.transcriptPath) {
			fs.writeFileSync(options.transcriptPath, JSON.stringify(transcript, null, 2));
		}
	}
	try {
		const initializeResult = await request('initialize', {
			processId: process.pid,
			rootUri: pathToFileURL(options.root).href,
			workspaceFolders: [{ uri: pathToFileURL(options.root).href, name: path.basename(options.root) }],
			capabilities: {
				workspace: { workspaceEdit: { documentChanges: true }, symbol: {} },
				textDocument: {
					documentSymbol: { hierarchicalDocumentSymbolSupport: true },
					callHierarchy: {}, rename: { prepareSupport: true },
					completion: { completionItem: { snippetSupport: true } }
				}
			},
			initializationOptions: { clangdFileStatus: true, fallbackFlags: options.fallbackFlags }
		});
		notify('initialized', {});
		return { request, notify, stop, waitForNotification, notifications, initializeResult };
	} catch (error) {
		await stop();
		throw error;
	}
}

module.exports = { startClangd };
