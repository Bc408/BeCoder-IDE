/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { matchesSomeScheme, Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { ExternalUriOpenerPriority } from '../../../../../editor/common/languages.js';
import { localize } from '../../../../../nls.js';
import { logBrowserOpen } from '../../../../../platform/browserView/common/browserViewTelemetry.js';
import { BrowserViewUri } from '../../../../../platform/browserView/common/browserViewUri.js';
import { IConfigurationService, isConfigured } from '../../../../../platform/configuration/common/configuration.js';
import { ViewColumn } from '../../../../../platform/editor/common/editor.js';
import { IExternalUriOpenContext } from '../../../../../platform/opener/common/opener.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { isAllInterfacesAuthority, isLocalhostAuthority } from '../../../../../platform/url/common/trustedDomains.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IEditorService, SIDE_GROUP } from '../../../../services/editor/common/editorService.js';
import { integratedBrowserOpenerId, registerBuiltInExternalUriOpener } from '../../../externalUriOpener/common/configuration.js';
import { IExternalOpenerProvider, IExternalUriOpener, IExternalUriOpenerService } from '../../../externalUriOpener/common/externalUriOpenerService.js';
import { IBrowserViewWorkbenchService } from '../../common/browserView.js';

/**
 * Offers the Integrated Browser as an external URI opener for http(s) links. It is preferred for
 * localhost URLs and all-interfaces URLs when the setting is enabled.
 */
export class LocalhostLinkOpenerContribution extends Disposable implements IWorkbenchContribution, IExternalOpenerProvider {
	static readonly ID = 'workbench.contrib.localhostLinkOpener';
	static readonly OPENER_ID = integratedBrowserOpenerId;

	private readonly _opener: IExternalUriOpener = {
		id: LocalhostLinkOpenerContribution.OPENER_ID,
		label: localize('browser.externalUriOpener', "Open in Integrated Browser"),
		canOpen: async uri => this.opensByDefault(uri) ? ExternalUriOpenerPriority.Preferred : ExternalUriOpenerPriority.Option,
		openExternalUri: (href, ctx, token) => this.open(href, ctx, token),
	};

	constructor(
		@IExternalUriOpenerService externalUriOpenerService: IExternalUriOpenerService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IEditorService private readonly editorService: IEditorService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IBrowserViewWorkbenchService private readonly browserViewWorkbenchService: IBrowserViewWorkbenchService,
	) {
		super();

		this._register(externalUriOpenerService.registerExternalOpenerProvider(this));
		this._register(registerBuiltInExternalUriOpener(LocalhostLinkOpenerContribution.OPENER_ID, localize('browser.externalUriOpener.description', "Open in the Integrated Browser.")));
	}

	async *getOpeners(targetUri: URI): AsyncIterable<IExternalUriOpener> {
		if (matchesSomeScheme(targetUri, Schemas.http, Schemas.https)) {
			yield this._opener;
		}
	}

	private opensByDefault(uri: URI): boolean {
		if (!this.configurationService.getValue<boolean>('workbench.browser.openLocalhostLinks')) {
			return false;
		}

		try {
			const { host } = new URL(uri.toString(true));
			return isLocalhostAuthority(host) || isAllInterfacesAuthority(host);
		} catch {
			return false;
		}
	}

	private async open(href: string, ctx: IExternalUriOpenContext, token: CancellationToken): Promise<boolean> {
		if (token.isCancellationRequested) {
			return false;
		}
		const group = await this.browserViewWorkbenchService.getPreferredGroup(ctx.viewColumn === ViewColumn.Beside ? SIDE_GROUP : undefined, ctx.sourceWindowId);
		if (token.isCancellationRequested) {
			return false;
		}
		logBrowserOpen(this.telemetryService, 'localhostLinkOpener');

		// Check whether the setting was explicitly set by the user or is still at its default value.
		// When it is a default, tag the viewState so that the hint pill can be shown.
		const isDefaultLinkOpen = this.opensByDefault(ctx.sourceUri) && !isConfigured(this.configurationService.inspect('workbench.browser.openLocalhostLinks'));

		const browserUri = BrowserViewUri.forId(generateUuid());
		const pane = await this.editorService.openEditor({ resource: browserUri, options: { pinned: true, viewState: { url: href, isDefaultLinkOpen } } }, group);
		return !!pane;
	}
}

registerWorkbenchContribution2(LocalhostLinkOpenerContribution.ID, LocalhostLinkOpenerContribution, WorkbenchPhase.BlockStartup);
