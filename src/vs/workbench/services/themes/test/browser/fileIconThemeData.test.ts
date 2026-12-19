/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../../../base/browser/dom.js';
import { IconLabel } from '../../../../../base/browser/ui/iconLabel/iconLabel.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IExtensionResourceLoaderService } from '../../../../../platform/extensionResourceLoader/common/extensionResourceLoader.js';
import { mock } from '../../../../test/common/workbenchTestServices.js';
import { FileIconThemeData, FileIconThemeLoader } from '../../browser/fileIconThemeData.js';

suite('FileIconThemeData', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function loadTheme(usesCurrentColor?: boolean): Promise<string | undefined> {
		return loadThemeDocument({
			iconDefinitions: {
				_test: { iconPath: './color.svg' }
			},
			fileExtensions: {
				test: '_test'
			},
			...(usesCurrentColor ? { usesCurrentColor: true } : {}),
			showLanguageModeIcons: false
		});
	}

	async function loadThemeDocument(document: object, languageIcons: Record<string, { light: URI; dark: URI }> = {}, location?: URI): Promise<string | undefined> {
		const resourceLoaderService = new class extends mock<IExtensionResourceLoaderService>() {
			override async readExtensionResource(): Promise<string> {
				return JSON.stringify(document);
			}
		};
		const languageService = new class extends mock<ILanguageService>() {
			override getRegisteredLanguageIds(): string[] { return Object.keys(languageIcons); }
			override getIcon(languageId: string) { return languageIcons[languageId]; }
		};
		const themeData = FileIconThemeData.createUnloadedTheme('test');
		themeData.location = location ?? URI.parse(new URL('./testData/fileIcons/icon-theme.json', import.meta.url).href);

		return new FileIconThemeLoader(resourceLoaderService, languageService).load(themeData);
	}

	async function renderTheme(document: object, languageIcons?: Record<string, { light: URI; dark: URI }>, location?: URI) {
		const container = append(mainWindow.document.body, $('.show-file-icons'));
		const stylesheet = append(container, $('style'));
		store.add(toDisposable(() => container.remove()));
		stylesheet.textContent = (await loadThemeDocument(document, languageIcons, location))!;
		const label = store.add(new IconLabel(container));
		return { container, stylesheet, label };
	}

	test('renders image icons with current color when enabled', async () => {
		const content = await loadTheme(true);

		assert.deepStrictEqual({
			backgroundColor: content?.includes('background-color: currentColor'),
			mask: content?.includes('mask: url('),
			maskPlacement: content?.includes('no-repeat var(--file-icon-mask-position, left center)'),
			maskSize: content?.includes('mask-size: var(--file-icon-mask-size, 16px)'),
			webkitMask: content?.includes('-webkit-mask: url('),
			webkitMaskSize: content?.includes('-webkit-mask-size: var(--file-icon-mask-size, 16px)'),
			noBackgroundImage: content?.includes('background-image: none')
		}, {
			backgroundColor: true,
			mask: true,
			maskPlacement: true,
			maskSize: true,
			webkitMask: true,
			webkitMaskSize: true,
			noBackgroundImage: true
		});
	});

	test('renders image icons as background images by default', async () => {
		const content = await loadTheme();

		assert.deepStrictEqual({
			backgroundImage: content?.includes('background-image: url('),
			backgroundColor: content?.includes('background-color: currentColor'),
			mask: content?.includes('mask: url(')
		}, {
			backgroundImage: true,
			backgroundColor: false,
			mask: false
		});
	});

	test('a separate mask follows foreground changes without recoloring the image or replacing badges', async () => {
		const { container, stylesheet, label } = await renderTheme({
			iconDefinitions: { mixed: { iconPath: './color.svg', iconMaskPath: './neutral.svg' } },
			file: 'mixed',
			showLanguageModeIcons: false,
		});
		stylesheet.textContent += '.mask-badge::after { content: "M"; }';
		label.setLabel('file', undefined, { extraClasses: ['file-icon', 'mask-badge'] });
		const icon = label.element.querySelector<HTMLElement>('.monaco-file-icon')!;
		const states = ['rgb(66, 66, 66)', 'rgb(204, 204, 204)', 'rgb(255, 255, 255)', 'rgb(0, 0, 0)', 'rgb(255, 0, 255)'].map(color => {
			container.style.color = color;
			const style = mainWindow.getComputedStyle(icon);
			const mask = mainWindow.getComputedStyle(icon, '::before');
			return {
				display: style.display,
				image: style.backgroundImage.includes('color.svg'),
				mask: mask.maskImage.includes('neutral.svg'),
				color: mask.backgroundColor,
				size: [style.width, style.height, mask.maskSize.replace(/ auto$/, '')],
				hiddenFromAccessibility: icon.ariaHidden,
				legacyContent: mainWindow.getComputedStyle(label.element, '::before').content,
				badge: mainWindow.getComputedStyle(label.element, '::after').content,
			};
		});
		assert.deepStrictEqual(states, ['rgb(66, 66, 66)', 'rgb(204, 204, 204)', 'rgb(255, 255, 255)', 'rgb(0, 0, 0)', 'rgb(255, 0, 255)'].map(color => ({
			display: 'block', image: true, mask: true, color, size: ['16px', '22px', '16px'],
			hiddenFromAccessibility: 'true', legacyContent: 'none', badge: '"M"',
		})));
	});

	test('specific image, font and language icons override a default mask, including theme variants', async () => {
		const { container, label } = await renderTheme({
			iconDefinitions: {
				masked: { iconMaskPath: './neutral.svg' },
				image: { iconPath: './color.svg' },
				font: { fontCharacter: 'F' },
			},
			file: 'masked',
			fileExtensions: { image: 'image', font: 'font' },
			light: { fileExtensions: { image: 'masked' } },
			highContrast: { fileExtensions: { image: 'masked' } },
		}, {
			provided: {
				light: URI.parse(new URL('./testData/fileIcons/color.svg?light.svg', import.meta.url).href),
				dark: URI.parse(new URL('./testData/fileIcons/color.svg?dark.svg', import.meta.url).href),
			},
		});
		const scope = append(container, $('.show-file-icons'));
		const states = [
			{ theme: '', classes: ['file-icon'] },
			{ theme: '', classes: ['file-icon', 'image-ext-file-icon', 'ext-file-icon'] },
			{ theme: '', classes: ['file-icon', 'font-ext-file-icon', 'ext-file-icon'] },
			{ theme: '', classes: ['file-icon', 'provided-lang-file-icon'] },
			{ theme: 'vs', classes: ['file-icon', 'image-ext-file-icon', 'ext-file-icon'] },
			{ theme: 'hc-black', classes: ['file-icon', 'image-ext-file-icon', 'ext-file-icon'] },
			{ theme: 'hc-light', classes: ['file-icon', 'image-ext-file-icon', 'ext-file-icon'] },
		].map(({ theme, classes }) => {
			container.className = theme;
			scope.append(label.element);
			label.setLabel('file', undefined, { extraClasses: classes });
			const icon = label.element.querySelector<HTMLElement>('.monaco-file-icon')!;
			const style = mainWindow.getComputedStyle(label.element, '::before');
			return { display: mainWindow.getComputedStyle(icon).display, content: style.content, image: style.backgroundImage.includes('color.svg') || style.backgroundImage.includes('dark.svg') };
		});
		assert.deepStrictEqual(states, [
			{ display: 'block', content: 'none', image: false },
			{ display: 'none', content: '"\u2001"', image: true },
			{ display: 'none', content: '"F"', image: false },
			{ display: 'none', content: '"\u2001"', image: true },
			{ display: 'block', content: 'none', image: true },
			{ display: 'block', content: 'none', image: true },
			{ display: 'block', content: 'none', image: true },
		]);
	});

	test('switching away from a masked theme restores legacy rendering on an existing label', async () => {
		const { stylesheet, label } = await renderTheme({
			iconDefinitions: { mixed: { iconPath: './color.svg', iconMaskPath: './neutral.svg' } },
			fileExtensions: { test: 'mixed' },
			showLanguageModeIcons: false,
		});
		label.setLabel('file', undefined, { extraClasses: ['file-icon', 'test-ext-file-icon', 'ext-file-icon'] });
		const icon = label.element.querySelector<HTMLElement>('.monaco-file-icon')!;
		const displays = [mainWindow.getComputedStyle(icon).display];
		stylesheet.textContent = (await loadTheme())!;
		displays.push(mainWindow.getComputedStyle(icon).display);
		assert.deepStrictEqual({ displays, legacyImage: mainWindow.getComputedStyle(label.element, '::before').backgroundImage.includes('color.svg') }, { displays: ['block', 'none'], legacyImage: true });
	});

	test('usesCurrentColor keeps the full icon mask behavior when a separate mask is also supplied', async () => {
		const { label } = await renderTheme({
			usesCurrentColor: true,
			iconDefinitions: { mixed: { iconPath: './color.svg', iconMaskPath: './neutral.svg' } },
			file: 'mixed',
			showLanguageModeIcons: false,
		});
		label.setLabel('file', undefined, { extraClasses: ['file-icon'] });
		assert.deepStrictEqual({
			fullMask: mainWindow.getComputedStyle(label.element, '::before').maskImage.includes('color.svg'),
			layered: mainWindow.getComputedStyle(label.element.querySelector<HTMLElement>('.monaco-file-icon')!).display,
		}, { fullMask: true, layered: 'none' });
	});

	test('a standalone file icon shares its size and placement with the foreground mask', async () => {
		const { container, stylesheet } = await renderTheme({
			iconDefinitions: { mixed: { iconPath: './color.svg', iconMaskPath: './neutral.svg' } },
			file: 'mixed',
			showLanguageModeIcons: false,
		});
		container.style.fontSize = '13px';
		const standalone = append(container, $('span.file-icon.monaco-file-icon-wrapper'));
		const icon = append(standalone, $('span.monaco-file-icon', { 'aria-hidden': 'true' }));
		const base = mainWindow.getComputedStyle(icon);
		const mask = mainWindow.getComputedStyle(icon, '::before');
		assert.deepStrictEqual({
			display: base.display,
			size: [base.width, base.height],
			image: [base.backgroundSize.replace(/ auto$/, ''), base.backgroundPosition],
			mask: [mask.maskSize.replace(/ auto$/, ''), mask.maskPosition],
		}, { display: 'inline-block', size: ['16px', '16px'], image: ['16px', '0% 50%'], mask: ['16px', '0% 50%'] });

		stylesheet.textContent += '.compact-icon > .monaco-file-icon { width: 12px; height: 12px; background-size: 12px; background-position: center; --file-icon-mask-size: 12px; --file-icon-mask-position: center; }';
		standalone.classList.add('compact-icon');
		assert.deepStrictEqual({
			display: base.display,
			size: [base.width, base.height],
			image: [base.backgroundSize.replace(/ auto$/, ''), base.backgroundPosition],
			mask: [mask.maskSize.replace(/ auto$/, ''), mask.maskPosition],
		}, { display: 'inline-block', size: ['12px', '12px'], image: ['12px', '50% 50%'], mask: ['12px', '50% 50%'] });
	});

	test('expanding a folder replaces its foreground layer with the expanded image', async () => {
		const { container, label } = await renderTheme({
			iconDefinitions: { masked: { iconMaskPath: './neutral.svg' }, image: { iconPath: './color.svg' } },
			folder: 'masked',
			folderExpanded: 'image',
			showLanguageModeIcons: false,
		});
		const twistie = append(container, $('.monaco-tl-twistie.collapsible.collapsed'));
		const contents = append(container, $('.monaco-tl-contents'));
		contents.append(label.element);
		label.setLabel('folder', undefined, { extraClasses: ['folder-icon'] });
		const icon = label.element.querySelector<HTMLElement>('.monaco-file-icon')!;
		const collapsed = mainWindow.getComputedStyle(icon).display;
		twistie.classList.remove('collapsed');
		assert.deepStrictEqual({
			collapsed,
			expanded: mainWindow.getComputedStyle(icon).display,
			expandedImage: mainWindow.getComputedStyle(label.element, '::before').backgroundImage.includes('color.svg'),
		}, { collapsed: 'block', expanded: 'none', expandedImage: true });
	});
});
