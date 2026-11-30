/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

const quotedCookie = /((["'])(?:set-cookie|cookie)\2\s*:\s*)(["'])((?:\\[\s\S]|(?!\3)[^\\])*)(\3|$)/gi;
const cookieHeader = /^([ \t]*(?:(\/\/|\/\*|\*)[ \t]*)?(?:set-cookie|cookie)[ \t]*:[ \t]*)((?:(?!\\r\\n|\\n)[^\r\n])*)/gim;
const privateKey = /-----BEGIN (?:[A-Z ]*PRIVATE KEY)-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const urlCredentials = /(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi;
const bearerToken = /(\bBearer\s+)[A-Za-z0-9._~+\/-]+/gi;
const credentialPrefix = String.raw`["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|authorization)["']?\s*[:=]\s*`;
const credentialStart = new RegExp(credentialPrefix, 'gi');
const quotedCredential = new RegExp(String.raw`(${credentialPrefix})(["'])((?:\\[\s\S]|(?!\2)[^\\])*)(\2|$)`, 'gi');
const plainCredential = new RegExp(String.raw`(${credentialPrefix}["']?)([^\s"'&,;\\]+)`, 'gi');

// Apply before pagination, including to text decoded from ordinary files.
export function redactContext(text: string, preserveLineBreaks = false): string {
	const redactValue = (value: string, marker = '[redacted]') => marker + (preserveLineBreaks ? (value.match(/\r\n|\r|\n/g) ?? []).join('') : '');
	return text.replace(/(["'])((?:\\[^\r\n]|(?!\1)[^\\\r\n])*)\1/g, (literal, quote: string, value: string) => {
		const filtered = value.replace(/(^|\\r\\n|\\n)([ \t]*(?:set-cookie|cookie)[ \t]*:[ \t]*)([\s\S]*?)(?=\\r\\n|\\n|$)/gi, '$1$2[redacted]');
		return filtered === value ? literal : quote + filtered + quote;
	})
		.replace(quotedCookie, (_literal, prefix: string, _keyQuote: string, quote: string, value: string, end: string) => prefix + quote + redactValue(value) + end)
		.replace(cookieHeader, (_line, prefix: string, comment: string | undefined, value: string) => {
			const end = comment === '/*' || comment === '*' ? /[ \t]*\*\//.exec(value)?.index : undefined;
			return prefix + '[redacted]' + (end === undefined ? '' : value.slice(end));
		})
		.replace(privateKey, value => redactValue(value, '[redacted private key]'))
		.replace(urlCredentials, '$1[redacted]@')
		.replace(bearerToken, '$1[redacted]')
		.replace(quotedCredential, (_literal, prefix: string, quote: string, value: string, end: string) => prefix + quote + redactValue(value) + end)
		.replace(plainCredential, '$1[redacted]');
}

export function redactValues(value: unknown): unknown {
	if (typeof value === 'string') { return redactContext(value); }
	if (Array.isArray(value)) { return value.map(redactValues); }
	if (value && typeof value === 'object') { return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, /^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|authorization|cookie|set-cookie)$/i.test(key) ? '[redacted]' : redactValues(item)])); }
	return value;
}

/** Retain only text whose redaction can still depend on later input. */
export class ContextTextRedactor {
	private pending = '';
	private continuedLine = false;
	private previousCharacter = '';
	private quote = '';
	private quoteEscaped = false;
	private changed = false;
	constructor(private readonly byteLimit: number, private readonly preserveLineBreaks = false) { }
	get redacted(): boolean { return this.changed; }
	append(text: string, final = false): string {
		this.pending += text;
		let end = final ? this.pending.length : Math.max(this.pending.lastIndexOf('\n'), this.pending.lastIndexOf('\r')) + 1;
		if (!final) {
			// A private-key block and whitespace following a credential prefix may
			// cross physical lines. Neither is safe to publish a line at a time.
			const begins = this.pending.matchAll(/-----BEGIN [A-Z ]*PRIVATE KEY-----/g);
			for (const begin of begins) {
				if (begin.index >= end) { break; }
				const closing = /-----END [A-Z ]*PRIVATE KEY-----/.exec(this.pending.slice(begin.index + begin[0].length, end));
				if (!closing) { end = begin.index; break; }
			}
			for (const value of this.pending.matchAll(/(?:["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|authorization)["']?\s*[:=]\s*|["'](?:set-cookie|cookie)["']\s*:\s*)(["'])/gi)) {
				if (value.index >= end) { break; }
				let position = value.index + value[0].length;
				for (; position < end; position++) {
					if (this.pending[position] === '\\') { position++; }
					else if (this.pending[position] === value[1]) { break; }
				}
				if (position >= end) { end = value.index; break; }
			}
			const dangling = /["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|authorization)["']?\s*(?:[:=]\s*["']?)?$|["'](?:set-cookie|cookie)["']\s*:\s*["']?$|\bBearer\s*$/i.exec(this.pending.slice(0, end));
			if (dangling) { end = dangling.index; }
			// A retained token may itself be the value of an earlier credential,
			// for example Authorization:\nBearer\n. Keep that dependency together.
			for (const value of this.pending.matchAll(/["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|authorization)["']?\s*[:=]\s*["']?[^\s"'&,;\\]+|\bBearer\s+[A-Za-z0-9._~+\/-]+/gi)) {
				if (value.index >= end) { break; }
				if (value.index + value[0].length > end) { end = value.index; break; }
			}
			if (end) { end = this.stableEnd(end); }
		}
		let output = this.take(end);
		if (!final && this.pending) {
			// Keep only unresolved sensitive units, rather than every ordinary quote,
			// URL or word containing "secret" for the rest of a long physical line.
			let stable = this.stableEnd();
			if (!this.continuedLine && /^[ \t]*(?:(?:\/\/|\/\*|\*)[ \t]*)?$/.test(this.pending.slice(0, stable))) { stable = 0; }
			let backslashes = 0;
			while (this.pending[stable - backslashes - 1] === '\\') { backslashes++; }
			if (backslashes % 2) { stable--; }
			if (stable && /[\uD800-\uDBFF]/.test(this.pending[stable - 1])) { stable--; }
			output += this.take(stable);
		}
		if (Buffer.byteLength(this.pending, 'utf8') > this.byteLimit) { throw new Error('file-redaction-capacity'); }
		return output;
	}
	private prefix(): string {
		const previous = this.previousCharacter === this.quote || this.previousCharacter === '\\' ? '\\' + this.previousCharacter : this.previousCharacter;
		return this.quote ? this.quote + 'x' + previous : this.continuedLine ? 'x' + previous : '';
	}
	private stableEnd(stable = Math.max(0, this.pending.length - 32)): number {
		const prefix = this.prefix(), text = prefix + this.pending;
		const units: [number, number][] = [];
		const retain = (start: number, end: number) => {
			if (start < prefix.length + stable) { units.push([Math.max(0, start - prefix.length), end - prefix.length]); }
		};
		for (const pattern of [quotedCookie, cookieHeader, privateKey, urlCredentials, bearerToken, quotedCredential, plainCredential]) {
			for (const match of text.matchAll(pattern)) { retain(match.index, match.index + match[0].length); }
		}
		// Prefixes inside an earlier value may become visible after that value is
		// redacted. Keep their whitespace attached to the first value character.
		for (const match of text.matchAll(credentialStart)) { retain(match.index, match.index + match[0].length + 1); }
		for (const literal of text.matchAll(/(["'])((?:\\[^\r\n]|(?!\1)[^\\\r\n])*)(\1|\\?$)/g)) {
			if (/(^|\\r\\n|\\n)[ \t]*(?:set-cookie|cookie)[ \t]*:/i.test(literal[2])) { retain(literal.index, literal.index + literal[0].length); }
		}
		const dangling = /["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|authorization)["']?\s*(?:[:=]\s*["']?)?$|["'](?:set-cookie|cookie)["']\s*:\s*["']?$|\bBearer\s*$|https?:\/\/[^\s/@]*$|-----BEGIN [A-Z ]*$|["'][ \t]*$|\\(?:r\\n|n)[ \t]*$/i.exec(text);
		if (dangling) { retain(dangling.index, text.length + 1); }
		const cookiePrefix = /(?:["']|\\r\\n|\\n)[ \t]*([a-z-]*)[ \t]*$/i.exec(text);
		if (cookiePrefix && ['cookie', 'set-cookie'].some(header => header.startsWith(cookiePrefix[1].toLowerCase()))) { retain(cookiePrefix.index, text.length + 1); }
		// Retaining one value can expose an earlier overlapping dependency, such
		// as a credential-named username inside URL userinfo. Visit starts last first.
		for (const [start, end] of units.sort((left, right) => right[0] - left[0])) { if (start < stable && end > stable) { stable = start; } }
		return stable;
	}
	private take(end: number): string {
		if (!end) { return ''; }
		const raw = this.pending.slice(0, end); this.pending = this.pending.slice(end);
		// A stable long-line prefix has already been emitted. It cannot become a
		// new line-start Cookie header when the remaining suffix is filtered.
		const prefix = this.prefix();
		const input = prefix + raw, filtered = redactContext(input, this.preserveLineBreaks);
		this.changed ||= input !== filtered;
		const output = filtered.slice(prefix.length);
		for (const character of raw) {
			if (character === '\r' || character === '\n') { this.quote = ''; this.quoteEscaped = false; }
			else if (!this.quote) { if (character === '"' || character === "'") { this.quote = character; } }
			else if (this.quoteEscaped) { this.quoteEscaped = false; }
			else if (character === '\\') { this.quoteEscaped = true; }
			else if (character === this.quote) { this.quote = ''; }
		}
		this.continuedLine = !/[\r\n]$/.test(raw);
		this.previousCharacter = raw.slice(-1);
		return output;
	}
}
