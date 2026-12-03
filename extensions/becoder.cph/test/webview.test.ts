/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under GPL-3.0-or-later. See LICENSE in the project root.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { test } from 'node:test';

const { JSDOM } = require('jsdom');
const judgeScript = path.resolve(__dirname, '../../dist/judge.js');
async function until(predicate: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 100; attempt++) {
		if (predicate()) { return; }
		await new Promise(resolve => setTimeout(resolve, 10));
	}
	assert.fail('Webview did not reach expected state.');
}

test('sample time preserves missing duration separately from actual zero milliseconds', async () => {
	const dom = new JSDOM('<div id="app"></div>', { url: 'https://becoder.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
	try {
		const messages: any[] = [];
		dom.window.translations = {};
		dom.window.acquireVsCodeApi = () => ({ postMessage: (value: unknown) => messages.push(value), getState: () => undefined, setState: () => undefined });
		dom.window.eval(fs.readFileSync(judgeScript, 'utf8'));
		await until(() => messages.some(message => message.command === 'ready'));
		const state = { revision: 'timing', source: 'a.cpp', name: 'A', busy: false, message: '',
			cases: [undefined, 0, 6.9216, 12.5].map((time, id) => ({ id, testcase: { id, input: '', output: '' }, result: { pass: false, verdict: 'runtime-error', stdout: '', stderr: '', signal: null, timeOut: false, time } })) };
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'state', state } }));
		await until(() => dom.window.document.querySelectorAll('.exec-time').length === 4);
		assert.deepStrictEqual([...dom.window.document.querySelectorAll('.exec-time')].map((item: any) => item.textContent), ['—', '0ms', '7ms', '13ms']);
	} finally { dom.window.close(); }
});

test('restored sample drafts flush on focus switch and source status preserves sample edits', async () => {
	const dom = new JSDOM('<div id="app"></div>', { url: 'https://becoder.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
	try {
		const messages: any[] = [];
		const state = { revision: 'draft', source: 'a.cpp', name: 'A', busy: false, message: '',
			cases: [{ id: 0, testcase: { id: 0, input: 'unsaved', output: '2' }, result: null }] };
		dom.window.translations = { sourceChanged: 'Source changed; results are from the previous run.' };
		dom.window.acquireVsCodeApi = () => ({ postMessage: (message: unknown) => messages.push(message), getState: () => state, setState: () => undefined });
		dom.window.eval(fs.readFileSync(judgeScript, 'utf8'));
		await until(() => messages.some(message => message.command === 'ready'));
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'sourceStatus', sourceChanged: true } }));
		await until(() => dom.window.document.body.textContent.includes('Source changed;'));
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'requestSave', switching: true } }));
		await until(() => messages.some(message => message.command === 'save'));
		assert.equal(messages.find(message => message.command === 'save').tests[0].input, 'unsaved');
		assert.equal(messages.find(message => message.command === 'save').switching, true);
		assert.equal(dom.window.document.querySelector('.input-textarea').disabled, true);
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'saved', revision: 'new' } }));
		await new Promise(resolve => setTimeout(resolve, 20));
		assert.equal(dom.window.document.querySelector('.input-textarea').disabled, true, 'switch acknowledgment must not reopen editing before the next state');
	} finally { dom.window.close(); }
});

test('a queued run is discarded when the CPH source changes', async () => {
	const dom = new JSDOM('<div id="app"></div>', { url: 'https://becoder.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
	try {
		const messages: any[] = [];
		const sourceA = { revision: 'a', source: 'a.cpp', name: 'A', busy: true, message: '', cases: [{ id: 0, testcase: { id: 0, input: '1', output: '2' }, result: null }] };
		dom.window.translations = {};
		dom.window.acquireVsCodeApi = () => ({ postMessage: (message: unknown) => messages.push(message), getState: () => sourceA, setState: () => undefined });
		dom.window.eval(fs.readFileSync(judgeScript, 'utf8'));
		await until(() => messages.some(message => message.command === 'ready'));
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'requestRun' } }));
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'requestSave', switching: true } }));
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'saved', revision: 'a-saved' } }));
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'state', state: { ...sourceA, revision: 'b', source: 'b.cpp', name: 'B', busy: false } } }));
		await until(() => dom.window.document.querySelector('.problem-name')?.textContent === 'B');
		await new Promise(resolve => setTimeout(resolve, 30));
		assert.equal(messages.some(message => message.command === 'run'), false);
	} finally { dom.window.close(); }
});

test('a pending JSON import cannot append samples to a different problem', async () => {
	const dom = new JSDOM('<div id="app"></div>', { url: 'https://becoder.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
	try {
		const messages: any[] = [];
		const state = { revision: 'a', source: 'a.cpp', name: 'A', busy: false, message: '', cases: [{ id: 0, testcase: { id: 0, input: 'a', output: '' }, result: null }] };
		dom.window.translations = {};
		dom.window.acquireVsCodeApi = () => ({ postMessage: (message: unknown) => messages.push(message), getState: () => state, setState: () => undefined });
		dom.window.eval(fs.readFileSync(judgeScript, 'utf8'));
		await until(() => messages.some(message => message.command === 'ready'));
		let finish!: (text: string) => void;
		const contents = new Promise<string>(resolve => { finish = resolve; });
		const input = dom.window.document.querySelector('.case-import-input');
		Object.defineProperty(input, 'files', { configurable: true, value: [{ size: 32, text: () => contents }] });
		input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'state', state: { ...state, source: 'b.cpp', name: 'B', revision: 'b' } } }));
		await until(() => dom.window.document.querySelector('.problem-name').textContent === 'B');
		finish('[{"input":"wrong problem","output":""}]');
		await new Promise(resolve => setTimeout(resolve, 50));
		assert.equal(dom.window.document.querySelectorAll('.case').length, 1);
		assert.equal(messages.some(message => message.command === 'dirty'), false);
	} finally { dom.window.close(); }
});

test('checker controls retain upstream path, hidden expected output and expandable logs', async () => {
	const dom = new JSDOM('<div id="app"></div>', { url: 'https://becoder.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
	try {
		const messages: any[] = [];
		dom.window.translations = {};
		dom.window.acquireVsCodeApi = () => ({ postMessage: (message: unknown) => messages.push(message), getState: () => undefined, setState: () => undefined });
		dom.window.eval(fs.readFileSync(judgeScript, 'utf8'));
		await until(() => messages.some(message => message.command === 'ready'));
		const state = { revision: 'checker', source: 'a.cpp', name: 'A', busy: false, message: '', customCheckerPath: 'check.py',
			cases: [{ id: 0, testcase: { id: 0, input: '1', output: '2' }, result: { pass: false, verdict: 'wrong-answer', stdout: '3', stderr: '', time: 1,
				checkerRun: { command: 'python check.py input output', stdout: '<script>bad()</script>', stderr: 'log', exitCode: 1, durationMs: 2, signal: null } } }] };
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'state', state } }));
		await until(() => dom.window.document.querySelector('.custom-checker-area input') !== null);
		assert.strictEqual(dom.window.document.querySelector('.custom-checker-area input').value, 'check.py');
		assert.ok(dom.window.document.querySelector('.expected-output-container.hidden'));
		assert.ok(dom.window.document.querySelector('details summary'));
		assert.strictEqual(dom.window.document.querySelector('script'), null);
		dom.window.document.querySelector('[aria-label="runAll"]').click();
		await until(() => messages.some(message => message.command === 'run'));
		assert.strictEqual(messages.find(message => message.command === 'run').customCheckerPath, 'check.py');
	} finally { dom.window.close(); }
});

test('CPH cards display escaped output, save/add/run/stop messages, and retain edits on failure', async () => {
	const dom = new JSDOM('<div id="app"></div>', { url: 'https://becoder.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
	try {
		const messages: any[] = [];
		dom.window.translations = {};
		dom.window.acquireVsCodeApi = () => ({ postMessage: (value: unknown) => messages.push(value), getState: () => undefined, setState: () => undefined });
		dom.window.eval(fs.readFileSync(judgeScript, 'utf8'));
		await until(() => messages.some(message => message.command === 'ready'));
		const state = { revision: 'one', source: 'C:\\contest\\a.cpp', name: '<img onerror=bad()>', busy: false, message: '',
			cases: [{ id: 1, testcase: { id: 1, input: '1', output: '2' }, result: { pass: true, verdict: 'passed', stdout: '<script>bad()</script>', stderr: 'debug:1', signal: null, timeOut: false, time: 12 } }] };
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'state', state } }));
		await until(() => dom.window.document.querySelector('.stderror-textarea') !== null);
		assert.strictEqual(dom.window.document.querySelector('img'), null);
		assert.strictEqual(dom.window.document.querySelector('script'), null);
		assert.strictEqual(dom.window.document.querySelector('.stderror-textarea').value, 'debug:1');
		assert.strictEqual(dom.window.document.querySelector('.received-textarea').value, '<script>bad()</script>');
		const click = (text: string) => {
			const button = [...dom.window.document.querySelectorAll('button')].find((value: any) => value.getAttribute('aria-label') === text || value.textContent === text);
			assert.ok(button, text);
			button.click();
		};
		click('add');
		await until(() => dom.window.document.querySelectorAll('.case').length === 2);
		await until(() => messages.some(message => message.command === 'save'));
		const saved = messages.find(message => message.command === 'save');
		assert.strictEqual(saved.tests.length, 2);
		assert.strictEqual(saved.srcPath, undefined);
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'failure', message: 'Changed externally', revision: 'one' } }));
		await until(() => dom.window.document.body.textContent?.includes('Changed externally') === true);
		assert.strictEqual(dom.window.document.querySelectorAll('.case').length, 2);
		click('runAll');
		await until(() => messages.some(message => message.command === 'run'));
		await until(() => [...dom.window.document.querySelectorAll('button')].some((value: any) => value.getAttribute('aria-label') === 'stop' && !value.disabled));
		click('stop');
		assert.ok(messages.some(message => message.command === 'stop'));
	} finally { dom.window.close(); }
});

test('web problems link to their source, JSON imports append cases, and single runs mark only one card', async () => {
	const dom = new JSDOM('<div id="app"></div>', { url: 'https://becoder.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
	try {
		const messages: any[] = [];
		dom.window.translations = {};
		dom.window.acquireVsCodeApi = () => ({ postMessage: (value: unknown) => messages.push(value), getState: () => undefined, setState: () => undefined });
		dom.window.eval(fs.readFileSync(judgeScript, 'utf8'));
		await until(() => messages.some(message => message.command === 'ready'));
		const state = { revision: 'web', source: 'C:\\contest\\a.cpp', url: 'https://codeforces.com/problemset/problem/1/A', name: 'A', busy: false, message: '',
			cases: [0, 1].map(id => ({ id, testcase: { id, input: String(id), output: String(id) }, result: null })) };
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'state', state } }));
		await until(() => dom.window.document.querySelectorAll('.case').length === 2);
		assert.strictEqual(dom.window.document.querySelector('.problem-name')?.getAttribute('href'), state.url);
		dom.window.document.querySelector('[aria-label="runAgain"]').click();
		await until(() => messages.some(message => message.command === 'run' && message.id === 0));
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'progress', phase: 'compile' } }));
		await until(() => dom.window.document.querySelector('.compiling') !== null);
		assert.strictEqual(dom.window.document.querySelectorAll('.case.running').length, 0, 'compilation must not mark a testcase as running');
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'state', state: { ...state, message: 'Compilation failed' } } }));
		await until(() => dom.window.document.querySelector('.compiling') === null);
		assert.strictEqual(dom.window.document.querySelectorAll('.case.running').length, 0);
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'running', id: 1, compileOnly: false } }));
		await until(() => dom.window.document.querySelectorAll('.case.running').length === 1);
		assert.strictEqual(dom.window.document.querySelectorAll('.case')[1].classList.contains('running'), true);
		const result = { pass: true, verdict: 'passed', stdout: '1', stderr: '', time: 1, signal: null };
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'result', id: 1, result } }));
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'progress', phase: 'checking', id: 0 } }));
		await until(() => dom.window.document.querySelectorAll('.case.passed').length === 1);
		assert.strictEqual(dom.window.document.querySelectorAll('.case')[1].classList.contains('passed'), true);
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'state', state: { ...state, cases: state.cases.map(item => ({ ...item, result })) } } }));
		await until(() => dom.window.document.querySelectorAll('.case.passed').length === 2);
		dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { command: 'requestRun' } }));
		await until(() => messages.some(message => message.command === 'run'));
		const input = dom.window.document.querySelector('.case-import-input');
		Object.defineProperty(input, 'files', { configurable: true, value: [{ size: 64, text: async () => JSON.stringify([{ input: 'x', output: 'y' }]) }] });
		input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
		await until(() => dom.window.document.querySelectorAll('.case').length === 3);
		assert.ok(messages.some(message => message.command === 'dirty'));
	} finally { dom.window.close(); }
});
