import { DiscoveryService } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from './http/app.js';
import { createLegacyUser, signIn } from './test/factories.js';
import { createTestApp } from './test/nest.js';

/**
 * Completeness: every route one app has, the other has too.
 *
 * The per-module tests show that the routes someone ported behave the same.
 * They cannot show that nothing was left out. This reads each app's own route
 * table and asks the other app for every entry, as an admin so that access
 * control does not hide a missing route behind a 401 or 403. A route that does
 * not exist answers 404 with "The route ... could not be found."; anything else
 * - including a 404 "Not found." for the placeholder id - means it is there.
 *
 * Goes away with the Hono app.
 */

const hono = createApp();
const nest = await createTestApp();

let adminToken = '';

beforeAll(async () => {
	// The same database serves both apps, so one admin's token works on either.
	adminToken = await signIn(nest, await createLegacyUser({ isAdmin: true }));
});

afterAll(() => nest.close());

type Route = { method: string; path: string };

/** An id no row has, so a request reaches the handler and changes nothing. */
const concrete = (path: string) => path.replace(/:[A-Za-z]+/g, '999999999');
const key = (r: Route) => `${r.method} ${r.path}`;
const unique = (routes: Route[]) => [...new Map(routes.map((r) => [key(r), r])).values()].sort((a, b) => key(a).localeCompare(key(b)));

/** Hono lists middleware as routes too (method ALL); only real handlers are wanted. */
function honoRoutes(): Route[] {
	return unique(
		hono.routes
			.filter((r) => r.method !== 'ALL' && !r.path.startsWith('/auth/'))
			.map((r) => ({ method: r.method, path: r.path.length > 1 ? r.path.replace(/\/$/, '') : r.path })),
	);
}

/** Read from the controllers' own decorators, the way Nest builds its router. */
function nestRoutes(): Route[] {
	const discovery = nest.nest.get(DiscoveryService);
	const methods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];
	const routes: Route[] = [];

	for (const wrapper of discovery.getControllers()) {
		const controller = wrapper.metatype as { prototype: object } | undefined;
		if (!controller) continue;

		const prefix = String(Reflect.getMetadata('path', controller) ?? '').replace(/^\/+|\/+$/g, '');

		for (const name of Object.getOwnPropertyNames(controller.prototype)) {
			const handler = (controller.prototype as Record<string, unknown>)[name];
			if (typeof handler !== 'function' || !Reflect.hasMetadata('method', handler)) continue;

			const method = methods[Reflect.getMetadata('method', handler) as number];
			const path = String(Reflect.getMetadata('path', handler) ?? '').replace(/^\/+|\/+$/g, '');

			// RequestMethod's first five values are the verbs this API uses.
			if (!method) throw new Error(`unexpected request method on ${name}`);

			routes.push({ method, path: `/${[prefix, path].filter(Boolean).join('/')}` });
		}
	}

	return unique(routes);
}

/**
 * Signing out would end the session every later probe relies on, after which
 * each would answer 401 and "prove" its route exists. It is a public route, so
 * it is probed without credentials.
 */
const SIGNS_OUT = 'POST /logout';

async function isMissing(app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> }, route: Route) {
	const res = await app.request(concrete(route.path), {
		method: route.method,
		headers: {
			'Content-Type': 'application/json',
			...(key(route) === SIGNS_OUT ? {} : { Authorization: `Bearer ${adminToken}` }),
		},
		...(route.method === 'GET' ? {} : { body: '{"__probe": true}' }),
	});

	if (res.status !== 404) return false;

	const body = (await res.json().catch(() => ({}))) as { message?: string };
	return /could not be found\.$/.test(body.message ?? '');
}

/**
 * The probes only mean something while the token is an admin's. If one of them
 * ended the session or removed the flag, every later answer was a 401 or 403.
 */
async function expectStillAdmin() {
	const res = await nest.request('/admin/users', { headers: { Authorization: `Bearer ${adminToken}` } });
	expect(res.status).toBe(200);
}

describe('the route table', () => {
	it('has a Nest route for every Hono route', async () => {
		const routes = honoRoutes();
		const missing: string[] = [];

		for (const route of routes) {
			if (await isMissing(nest, route)) missing.push(key(route));
		}

		// A guard against the test passing because it found nothing to check.
		expect(routes.length).toBeGreaterThan(90);
		expect(missing).toEqual([]);
		await expectStillAdmin();
	});

	it('has a Hono route for every Nest route', async () => {
		const routes = nestRoutes();
		const extra: string[] = [];

		for (const route of routes) {
			if (await isMissing(hono, route)) extra.push(key(route));
		}

		expect(routes.length).toBeGreaterThan(90);
		expect(extra).toEqual([]);
		await expectStillAdmin();
	});

	it('detects a route that is not there', async () => {
		expect(await isMissing(nest, { method: 'GET', path: '/admin/no-such-route' })).toBe(true);
		expect(await isMissing(hono, { method: 'GET', path: '/admin/no-such-route' })).toBe(true);
	});
});
