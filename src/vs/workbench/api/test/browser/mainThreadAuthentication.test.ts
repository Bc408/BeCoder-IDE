/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { AuthenticationAccessService } from '../../../services/authentication/browser/authenticationAccessService.js';
import { AuthenticationService } from '../../../services/authentication/browser/authenticationService.js';
import { IDynamicAuthenticationProviderStorageService } from '../../../services/authentication/common/dynamicAuthenticationProviderStorage.js';
import { IExtHostContext } from '../../../services/extensions/common/extHostCustomers.js';
import { RPCProtocol } from '../../../services/extensions/common/rpcProtocol.js';
import { ExtensionHostKind } from '../../../services/extensions/common/extensionHostKind.js';
import { TestEnvironmentService } from '../../../test/browser/workbenchTestServices.js';
import { TestExtensionService, TestProductService, TestStorageService } from '../../../test/common/workbenchTestServices.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { ExtHostAuthenticationShape, ExtHostContext, MainContext, MainThreadAuthenticationShape } from '../../common/extHost.protocol.js';
import { URI, UriComponents } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { AuthenticationSession, IAuthenticationExtensionsService, IAuthenticationProvider } from '../../../services/authentication/common/authentication.js';
import { Dto, Proxied } from '../../../services/extensions/common/proxyIdentifier.js';
import { MainThreadAuthentication, reviveAuthenticationSession } from '../../browser/mainThreadAuthentication.js';

suite('MainThreadAuthentication', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const iconComponents: UriComponents = { scheme: 'https', authority: 'example.com', path: '/avatar.png', query: '', fragment: '' };

	test('revives session URIs and preserves optional session fields', () => {
		const authorizationServer = URI.parse('https://enterprise.example.com/login/oauth');
		const withIcon: Dto<AuthenticationSession> = {
			id: 'session-with-icon',
			accessToken: 'token',
			scopes: ['scope'],
			account: { id: 'account-with-icon', label: 'Has Icon', icon: iconComponents },
			authorizationServer: authorizationServer.toJSON(),
			idToken: 'id-token',
			expiresAfter: 3600
		};
		const withoutIcon: Dto<AuthenticationSession> = {
			id: 'session-without-icon',
			accessToken: 'token',
			scopes: ['scope'],
			account: { id: 'account-without-icon', label: 'No Icon' }
		};

		assert.deepStrictEqual(
			[reviveAuthenticationSession(withIcon), reviveAuthenticationSession(withoutIcon)],
			[
				{ ...withIcon, account: { ...withIcon.account, icon: URI.from(iconComponents) }, authorizationServer },
				{ ...withoutIcon, account: { ...withoutIcon.account, icon: undefined }, authorizationServer: undefined }
			]
		);
	});

	suite('provider lifecycle', () => {
		const authorizationServer = URI.parse('https://auth.example.com');
		const resourceServer = URI.parse('https://mcp.example.com');
		let authenticationService: AuthenticationService;

		setup(() => {
			const storageService = disposables.add(new TestStorageService());
			const accessService = disposables.add(new AuthenticationAccessService(storageService, TestProductService));
			authenticationService = disposables.add(new AuthenticationService(new TestExtensionService(), accessService, TestEnvironmentService, new NullLogService()));
		});

		function createHost(sessionId: string, rpc?: RPCProtocol, storeRegistration?: () => Promise<void>) {
			const unregistered: string[] = [];
			let clientRegistrationWrites = 0;
			let stopped = false;
			const proxy = upcastPartial<Proxied<ExtHostAuthenticationShape>>({
				$onDidChangeAuthenticationSessions: async () => { },
				$onDidUnregisterAuthenticationProvider: async id => { unregistered.push(id); },
				$getSessions: async () => {
					assert.strictEqual(stopped, false, 'must not use the stopped extension host');
					return [{ id: sessionId, accessToken: 'test-token', scopes: [], account: { id: 'account', label: 'Account' } }];
				}
			});
			const context = upcastPartial<IExtHostContext>({
				getProxy: rpc ? identifier => rpc.getProxy(identifier) : <T>() => proxy as unknown as Proxied<T>,
				extensionHostKind: ExtensionHostKind.LocalProcess
			});
			const dynamicStorage = upcastPartial<IDynamicAuthenticationProviderStorageService>({
				onDidChangeTokens: Event.None,
				storeClientRegistration: async () => { clientRegistrationWrites++; await storeRegistration?.(); }
			});
			const mainThread = disposables.add(new MainThreadAuthentication(
				context, TestProductService, authenticationService,
				upcastPartial<IAuthenticationExtensionsService>({ onDidChangeAccountPreference: Event.None }),
				undefined!, undefined!, undefined!, undefined!, undefined!,
				upcastPartial<ITelemetryService>({ publicLog2: () => { } }), undefined!, new NullLogService(), undefined!,
				dynamicStorage, undefined!, undefined!
			));
			return {
				mainThread, unregistered,
				get clientRegistrationWrites() { return clientRegistrationWrites; },
				stop: () => { stopped = true; mainThread.dispose(); }
			};
		}

		function registerDynamicProvider(host: { mainThread: Pick<MainThreadAuthenticationShape, '$registerDynamicAuthenticationProvider'> }) {
			return host.mainThread.$registerDynamicAuthenticationProvider({
				id: 'dynamic-provider', label: 'dynamic-provider', supportsMultipleAccounts: true, clientId: 'test-client',
				authorizationServer: authorizationServer.toJSON(), resourceServer: resourceServer.toJSON()
			});
		}

		test('duplicate registrations do not replace an owner or acquire cleanup rights', async () => {
			const owner = createHost('owner');
			const other = createHost('other');
			await registerDynamicProvider(owner);
			await assert.rejects(registerDynamicProvider(other), /already been registered/);
			await assert.rejects(registerDynamicProvider(owner), /already been registered/);
			assert.deepStrictEqual([owner.clientRegistrationWrites, other.clientRegistrationWrites], [1, 0]);
			await other.mainThread.$unregisterAuthenticationProvider('dynamic-provider');
			other.stop();
			assert.strictEqual((await authenticationService.getSessions('dynamic-provider'))[0].id, 'owner');
			assert.deepStrictEqual(owner.unregistered, []);
		});

		test('failed persistence rolls back only its own dynamic registration', async () => {
			const failing = createHost('failing', undefined, async () => { throw new Error('store failed'); });
			await assert.rejects(registerDynamicProvider(failing), /store failed/);
			assert.strictEqual(authenticationService.isAuthenticationProviderRegistered('dynamic-provider'), false);
			const next = createHost('next');
			await registerDynamicProvider(next);
			failing.stop();
			assert.strictEqual((await authenticationService.getSessions('dynamic-provider'))[0].id, 'next');
		});

		test('a late storage failure does not unregister a replacement from the same host', async () => {
			const started = new DeferredPromise<void>();
			const pending = new DeferredPromise<void>();
			const host = createHost('owner', undefined, async () => {
				await started.complete();
				await pending.p;
			});
			const failure = assert.rejects(registerDynamicProvider(host), /late failure/);
			await started.p;
			authenticationService.unregisterAuthenticationProvider('dynamic-provider');
			await host.mainThread.$registerAuthenticationProvider({ id: 'dynamic-provider', label: 'Replacement', supportsMultipleAccounts: false });
			await pending.error(new Error('late failure'));
			await failure;
			assert.strictEqual(authenticationService.getProvider('dynamic-provider').label, 'Replacement');
			host.stop();
			assert.strictEqual(authenticationService.isAuthenticationProviderRegistered('dynamic-provider'), false);
		});

		test('external removal does not unregister the replacement installed by an earlier listener', async () => {
			let replacement: Promise<void> | undefined;
			disposables.add(Event.once(authenticationService.onDidUnregisterAuthenticationProvider)(() => {
				replacement = next.mainThread.$registerAuthenticationProvider({ id: 'dynamic-provider', label: 'Replacement', supportsMultipleAccounts: false });
			}));
			const first = createHost('first');
			const next = createHost('next');
			await registerDynamicProvider(first);
			authenticationService.unregisterAuthenticationProvider('dynamic-provider');
			await replacement;
			await first.mainThread.$unregisterAuthenticationProvider('dynamic-provider');
			first.stop();
			assert.deepStrictEqual(first.unregistered, ['dynamic-provider']);
			assert.deepStrictEqual(next.unregistered, []);
			assert.strictEqual((await authenticationService.getSessions('dynamic-provider'))[0].id, 'next');
		});

		test('unregistering one provider does not suppress external removal of another', async () => {
			const host = createHost('owner');
			await registerDynamicProvider(host);
			await host.mainThread.$registerAuthenticationProvider({ id: 'second', label: 'Second', supportsMultipleAccounts: false });
			disposables.add(authenticationService.onDidUnregisterAuthenticationProvider(e => {
				if (e.id === 'dynamic-provider') {
					authenticationService.unregisterAuthenticationProvider('second');
				}
			}));
			await host.mainThread.$unregisterAuthenticationProvider('dynamic-provider');
			await host.mainThread.$unregisterAuthenticationProvider('dynamic-provider');
			assert.deepStrictEqual(host.unregistered, ['second']);
		});

		test('explicit removal does not suppress external removal of a replacement with the same id', async () => {
			const host = createHost('owner');
			await registerDynamicProvider(host);
			let replacement: Promise<void> | undefined;
			disposables.add(Event.once(authenticationService.onDidUnregisterAuthenticationProvider)(e => {
				replacement = host.mainThread.$registerAuthenticationProvider({ id: e.id, label: 'Replacement', supportsMultipleAccounts: false });
				authenticationService.unregisterAuthenticationProvider(e.id);
			}));
			await host.mainThread.$unregisterAuthenticationProvider('dynamic-provider');
			await replacement;
			assert.deepStrictEqual(host.unregistered, ['dynamic-provider']);
			assert.strictEqual(authenticationService.isAuthenticationProviderRegistered('dynamic-provider'), false);
		});

		test('only the extension boundary removes workbench-only options and keeps custom parameters', async () => {
			const host = createHost('owner');
			const received: unknown[] = [];
			authenticationService.registerAuthenticationProvider('options', upcastPartial<IAuthenticationProvider>({
				id: 'options', label: 'Options', onDidChangeSessions: Event.None,
				getSessions: async (_scopes, options) => { received.push(options); return []; }
			}));
			const options = Object.freeze({ silent: true, clientId: 'client', providerOption: 'value', _workbench: true, _workbenchPrivate: { mode: 'internal' } });
			await host.mainThread.$getSession('options', ['scope'], 'publisher.extension', 'Extension', options);
			await authenticationService.getSessions('options', ['scope'], options);
			assert.deepStrictEqual(received, [
				{ silent: true, clientId: 'client', providerOption: 'value', account: undefined, authorizationServer: undefined },
				options
			]);
		});

		test('a host stopped by a registration listener cannot persist the disposed provider', async () => {
			const host = createHost('owner');
			disposables.add(Event.once(authenticationService.onDidRegisterAuthenticationProvider)(() => host.stop()));
			await assert.rejects(registerDynamicProvider(host), isCancellationError);
			assert.strictEqual(host.clientRegistrationWrites, 0);
			assert.strictEqual(authenticationService.isAuthenticationProviderRegistered('dynamic-provider'), false);
		});

		test('removal during registration cancels the request before persistence', async () => {
			const host = createHost('owner');
			disposables.add(Event.once(authenticationService.onDidRegisterAuthenticationProvider)(e => authenticationService.unregisterAuthenticationProvider(e.id)));
			await assert.rejects(registerDynamicProvider(host), isCancellationError);
			assert.strictEqual(host.clientRegistrationWrites, 0);
			assert.deepStrictEqual(host.unregistered, ['dynamic-provider']);
			const next = createHost('next');
			await registerDynamicProvider(next);
			host.stop();
			assert.strictEqual((await authenticationService.getSessions('dynamic-provider'))[0].id, 'next');
		});

		test('a stopped host cannot register a new provider', async () => {
			const host = createHost('stopped');
			host.stop();
			await assert.rejects(registerDynamicProvider(host), isCancellationError);
			assert.strictEqual(authenticationService.isAuthenticationProviderRegistered('dynamic-provider'), false);
			assert.strictEqual(host.clientRegistrationWrites, 0);
		});

		test('removes host-owned dynamic providers without changing persisted registration', async () => {
			const host = createHost('first-host');
			await registerDynamicProvider(host);
			assert.strictEqual(await authenticationService.getOrActivateProviderIdForServer(authorizationServer, resourceServer), 'dynamic-provider');
			host.stop();
			assert.strictEqual(authenticationService.isAuthenticationProviderRegistered('dynamic-provider'), false);
			assert.strictEqual(await authenticationService.getOrActivateProviderIdForServer(authorizationServer, resourceServer), undefined);
			assert.strictEqual(host.clientRegistrationWrites, 1);
			assert.deepStrictEqual(host.unregistered, []);
		});

		test('does not echo explicit provider unregistration to its owning host', async () => {
			const host = createHost('first-host');
			await registerDynamicProvider(host);
			await host.mainThread.$unregisterAuthenticationProvider('dynamic-provider');
			assert.strictEqual(authenticationService.isAuthenticationProviderRegistered('dynamic-provider'), false);
			assert.strictEqual(host.clientRegistrationWrites, 1);
			assert.deepStrictEqual(host.unregistered, []);
			host.stop();
			assert.deepStrictEqual(host.unregistered, []);
		});

		test('releases a registration when the provider is unregistered externally', async () => {
			const firstHost = createHost('first-host');
			await registerDynamicProvider(firstHost);
			authenticationService.unregisterAuthenticationProvider('dynamic-provider');
			assert.deepStrictEqual(firstHost.unregistered, ['dynamic-provider']);

			const secondHost = createHost('second-host');
			await registerDynamicProvider(secondHost);
			firstHost.stop();
			assert.deepStrictEqual(firstHost.unregistered, ['dynamic-provider']);
			assert.deepStrictEqual(secondHost.unregistered, []);
			const sessions = await authenticationService.getSessions('dynamic-provider');
			assert.strictEqual(sessions[0].id, 'second-host');
		});

		test('notifies other hosts when the owning host stops', async () => {
			const firstHost = createHost('first-host');
			const secondHost = createHost('second-host');
			await registerDynamicProvider(firstHost);
			firstHost.stop();
			assert.deepStrictEqual(firstHost.unregistered, []);
			assert.deepStrictEqual(secondHost.unregistered, ['dynamic-provider']);
		});

		test('rediscovers dynamic providers after RPC and customer disposal', async () => {
			function createRpcHost(sessionId: string) {
				const mainMessages = disposables.add(new Emitter<VSBuffer>());
				const extHostMessages = disposables.add(new Emitter<VSBuffer>());
				const mainRpc = disposables.add(new RPCProtocol({
					onMessage: mainMessages.event,
					send: message => { queueMicrotask(() => extHostMessages.fire(message)); }
				}));
				const extHostRpc = disposables.add(new RPCProtocol({
					onMessage: extHostMessages.event,
					send: message => { queueMicrotask(() => mainMessages.fire(message)); }
				}));
				const host = createHost(sessionId, mainRpc);
				mainRpc.set(MainContext.MainThreadAuthentication, host.mainThread);
				extHostRpc.set(ExtHostContext.ExtHostAuthentication, upcastPartial<ExtHostAuthenticationShape>({
					$getSessions: async () => [{ id: sessionId, accessToken: 'test-token', scopes: [], account: { id: 'account', label: 'Account' } }]
				}));
				return {
					mainThread: extHostRpc.getProxy(MainContext.MainThreadAuthentication),
					stop: () => {
						// Model ExtensionHostManager.dispose(): close RPC before disposing customers.
						mainRpc.dispose();
						host.stop();
						extHostRpc.dispose();
					}
				};
			}

			const first = createRpcHost('first-host');
			await registerDynamicProvider(first);
			const oldProvider = authenticationService.getProvider('dynamic-provider');
			assert.strictEqual((await authenticationService.getSessions('dynamic-provider'))[0].id, 'first-host');

			first.stop();
			// This is RPCProtocol's real cancellation, not a stopped-host test stub.
			await assert.rejects(oldProvider.getSessions(undefined, {}), isCancellationError);
			assert.strictEqual(await authenticationService.getOrActivateProviderIdForServer(authorizationServer, resourceServer), undefined);

			const second = createRpcHost('second-host');
			await registerDynamicProvider(second);
			assert.strictEqual((await authenticationService.getSessions('dynamic-provider'))[0].id, 'second-host');
			second.stop();
		});
	});

});
