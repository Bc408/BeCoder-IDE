/*---------------------------------------------------------------------------------------------
 *  Copyright (c) BeCoder contributors. All rights reserved.
 *  Licensed under the MIT License. See LICENSE in this directory's extension root.
 *--------------------------------------------------------------------------------------------*/

import { createRoot } from 'react-dom/client';
import { installHovers } from '../../becoder.shared/browser/hover';
import { Settings } from './Settings';
import 'katex/dist/katex.min.css';
import './beacon.css';

declare const acquireVsCodeApi: () => { postMessage(message: unknown): void };
installHovers();
const root = createRoot(document.getElementById('root')!);
if (document.body.dataset.surface === 'configuration') {
	const api = acquireVsCodeApi();
	root.render(<Settings post={message => api.postMessage(message)} />);
} else if (document.body.dataset.surface === 'auxiliary') {
	const api = acquireVsCodeApi();
	void import('./Auxiliary').then(({ Auxiliary }) => root.render(<Auxiliary post={message => api.postMessage(message)} />));
} else {
	void import('./App').then(({ App }) => root.render(<App />));
}
