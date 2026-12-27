/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getZoomFactor } from '../../../../base/browser/browser.js';
import { $, addDisposableListener } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { clamp } from '../../../../base/common/numbers.js';

export interface PanelLayout {
	readonly container: HTMLElement;
	readonly onChange: Event<unknown>;
	area(): { top: number; width: number; height: number };
}

type Bounds = { left: number; top: number; width: number; height: number };

/** Coordinates are relative to the usable area, not to the OS screen or another workbench. */
export class BeaconAuxiliaryPanel extends Disposable {
	private readonly node = $('div.beacon-auxiliary-panel');
	readonly surface = this.node.appendChild($('div.beacon-auxiliary-surface'));
	private normal: Bounds;
	private maximized = false;
	private moveStart?: Bounds;
	private motion?: Animation;

	constructor(private readonly layout: PanelLayout) {
		super();
		const { width, height } = layout.area();
		const size = { width: 600, height: 504 };
		this.normal = { left: Math.round((width - size.width) / 2), top: Math.round((height - size.height) / 2), ...size };
		this.node.style.visibility = 'hidden';
		this.node.inert = true;
		layout.container.appendChild(this.node);
		this._register(toDisposable(() => { this.cancelMotion(); this.node.remove(); }));
		for (const edge of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']) {
			this.addHandle(edge);
		}
		this._register(layout.onChange(() => this.render()));
		this.render();
	}

	setVisible(visible: boolean, dock?: DOMRect): Animation | undefined {
		if (this.node.inert === !visible) { return; }
		// Keep the iframe mounted and sized so streaming and reading anchors survive minimization.
		this.node.inert = !visible;
		this.moveStart = undefined;
		this.node.style.visibility = 'visible';
		const motion = this.animate(visible, undefined, dock);
		if (!visible && !motion) { this.node.style.visibility = 'hidden'; }
		return motion;
	}

	toggleMaximize(): boolean {
		if (this.node.inert) { return this.maximized; }
		const before = this.surface.getBoundingClientRect();
		this.maximized = !this.maximized;
		this.node.classList.toggle('maximized', this.maximized);
		this.moveStart = undefined;
		this.render();
		this.animate(true, before);
		return this.maximized;
	}

	private cancelMotion(): void {
		this.motion?.cancel();
		this.motion = undefined;
	}

	// Animate only the painted surface. The browser overlay and the Webview layout
	// get their final bounds once, without reflowing the reader on every frame.
	private animate(visible: boolean, before?: DOMRect, dock?: DOMRect): Animation | undefined {
		// On interruption, continue from the actual frame, not the old destination.
		const previous = before ?? (this.motion ? this.surface.getBoundingClientRect() : undefined);
		const opacity = this.motion ? mainWindow.getComputedStyle(this.surface).opacity : '1';
		this.cancelMotion();
		if (!this.layout.container.classList.contains('monaco-enable-motion')) { return; }
		const bounds = this.node.getBoundingClientRect();
		if (!bounds.width || !bounds.height) { return; }
		const frame = (rect: DOMRect, alpha: string, uniform = false) => {
			const dx = rect.left - bounds.left + (rect.width - bounds.width) / 2;
			const dy = rect.top - bounds.top + (rect.height - bounds.height) / 2;
			const x = rect.width / bounds.width, y = rect.height / bounds.height;
			const scale = uniform ? `scale(${Math.min(x, y)})` : `scale(${x}, ${y})`;
			return { transform: `translate(${dx}px, ${dy}px) ${scale}`, opacity: alpha };
		};
		const shown = { transform: 'none', opacity: '1' };
		const docked = dock && dock.width > 0 && dock.height > 0;
		const hidden = docked ? frame(dock, '0', true) : { transform: 'translateY(6px) scale(0.975)', opacity: '0' };
		const start = previous ? frame(previous, opacity) : visible ? hidden : shown;
		const motion = this.motion = this.surface.animate([start, visible ? shown : hidden], {
			duration: docked || before ? 200 : visible ? 160 : 120,
			easing: visible ? 'cubic-bezier(.2, .8, .2, 1)' : 'cubic-bezier(.4, 0, .8, .4)'
		});
		const settle = () => {
			if (this.motion !== motion) { return; }
			this.motion = undefined;
			if (!visible) { this.node.style.visibility = 'hidden'; }
		};
		void motion.finished.then(settle, settle);
		return motion;
	}

	move(phase: 'start' | 'move' | 'end', dx: number, dy: number): void {
		if (this.maximized || this.node.inert) { return; }
		if (phase === 'start') { this.cancelMotion(); this.moveStart = this.normal; }
		if (!this.moveStart) { return; }
		// screenX/Y stay stable when the iframe moves under the pointer.
		const zoom = getZoomFactor(mainWindow);
		this.normal = { ...this.moveStart, left: this.moveStart.left + Math.round(dx / zoom), top: this.moveStart.top + Math.round(dy / zoom) };
		if (phase === 'end') { this.moveStart = undefined; }
		this.render();
	}

	private addHandle(edge: string): void {
		const grip = this.node.appendChild($('div.beacon-resize.' + edge));
		let start: (Bounds & { x: number; y: number; id: number }) | undefined;
		this._register(addDisposableListener(grip, 'pointerdown', e => {
			if (e.button !== 0 || !e.isPrimary || this.maximized || this.node.inert) { return; }
			e.preventDefault();
			this.cancelMotion();
			grip.setPointerCapture(e.pointerId);
			start = { ...this.normal, x: e.clientX, y: e.clientY, id: e.pointerId };
		}));
		this._register(addDisposableListener(grip, 'lostpointercapture', () => { start = undefined; }));
		this._register(addDisposableListener(grip, 'pointermove', e => {
			if (!start || start.id !== e.pointerId || this.maximized || this.node.inert) { return; }
			const { width, height } = this.layout.area();
			const dx = e.clientX - start.x, dy = e.clientY - start.y;
			const right = start.left + start.width, bottom = start.top + start.height;
			const left = edge.includes('w') ? clamp(start.left + dx, 0, right - Math.min(320, width)) : start.left;
			const top = edge.includes('n') ? clamp(start.top + dy, 0, bottom - Math.min(240, height)) : start.top;
			this.normal = { left, top, width: right - left + (edge.includes('e') ? dx : 0), height: bottom - top + (edge.includes('s') ? dy : 0) };
			// A right/bottom resize must not move the opposite corner.
			this.normal.width = Math.min(this.normal.width, width - left);
			this.normal.height = Math.min(this.normal.height, height - top);
			this.render();
		}));
	}

	private render(): void {
		const area = this.layout.area();
		if (area.width <= 0 || area.height <= 0) { return; }
		let width = area.width, height = area.height, left = 0, top = 0;
		if (!this.maximized) {
			width = Math.min(width, Math.max(320, this.normal.width));
			height = Math.min(height, Math.max(240, this.normal.height));
			left = clamp(this.normal.left, 0, area.width - width);
			top = clamp(this.normal.top, 0, area.height - height);
			this.normal = { left, top, width, height };
		}
		Object.assign(this.node.style, { left: `${left}px`, top: `${area.top + top}px`, width: `${width}px`, height: `${height}px` });
	}
}
