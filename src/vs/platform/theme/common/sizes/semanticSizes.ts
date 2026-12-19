/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { registerSize, sizeForAllThemes } from '../sizeUtils.js';
import { spacingSize40 } from './baseSizes.js';

const cornerRadiusCustomization = { minimum: 0, maximum: 8 };

export const panelsCornerRadius = registerSize('panels.cornerRadius', sizeForAllThemes(4, 'px'),
	localize('panels.cornerRadius', "Shared corner radius for side bars, the editor area, and the tools panel. Individual areas can override this value. Controls, pop-ups, and the app window corners are unchanged."), undefined, cornerRadiusCustomization);

export const toolsPanelCornerRadius = registerSize('toolsPanel.cornerRadius', panelsCornerRadius,
	localize('toolsPanel.cornerRadius', "Corner radius for the panel containing Terminal, Output, and Problems, wherever it is positioned. Inherits panels.cornerRadius unless overridden."), undefined, cornerRadiusCustomization);

export const primarySideBarCornerRadius = registerSize('primarySideBar.cornerRadius', panelsCornerRadius,
	localize('primarySideBar.cornerRadius', "Corner radius for the editor window's Primary Side Bar, which hosts views such as Explorer. Inherits panels.cornerRadius unless overridden."), undefined, cornerRadiusCustomization);

export const secondarySideBarCornerRadius = registerSize('secondarySideBar.cornerRadius', panelsCornerRadius,
	localize('secondarySideBar.cornerRadius', "Corner radius for the editor window's Secondary Side Bar. Inherits panels.cornerRadius unless overridden."), undefined, cornerRadiusCustomization);

export const editorAreaCornerRadius = registerSize('editorArea.cornerRadius', panelsCornerRadius,
	localize('editorArea.cornerRadius', "Corner radius for the area containing file editors and their tabs. Does not change individual tab corners. Inherits panels.cornerRadius unless overridden."), undefined, cornerRadiusCustomization);

export const activityBarCornerRadius = registerSize('activityBar.cornerRadius', primarySideBarCornerRadius,
	localize('activityBar.cornerRadius', "Corner radius for the Activity Bar containing the Explorer, Search, and Source Control icons. Does not change the icons or their buttons. Inherits primarySideBar.cornerRadius unless overridden."), undefined, cornerRadiusCustomization);

const panelSpacingCustomization = { minimum: 0, maximum: 16 };

export const panelsSpacing = registerSize('panels.spacing', spacingSize40,
	localize('panels.spacing', "Space between panel areas in pixels, from 0 to 16. Applies to Modern UI editor windows. Window-edge gutters and spacing inside controls are unchanged. Compact layouts remain gapless."), undefined, panelSpacingCustomization);
