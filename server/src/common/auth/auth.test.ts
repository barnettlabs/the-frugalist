import { fastify } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createLegacyUser, signIn } from '../../test/factories.js';
import { createTestApp } from '../../test/nest.js';
import { sendWebResponse } from './web.js';

/**
 * Access control on the NestJS app: the global guard, the Better Auth mount,
 * and what an unknown path answers.
 *
 * /devices stands in for "a protected controller". The admin level is covered
 * when the first admin controller is ported.
 */

const app = await createTestApp();
const json = { 'Content-Type': 'application/json' };

let token = '';
let credentials = { email: '', password: '' };

beforeAll(async () => {
	credentials = await createLegacyUser();
	token = await signIn(app, credentials);
});

afterAll(() => app.close());

describe('the guard', () => {
	it('refuses a guest with the body both clients sign out on', async () => {
		const res = await app.request('/devices');

		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ message: 'Unauthenticated.' });
	});

	it('refuses a guest before looking at the body', async () => {
		const res = await app.request('/devices', { method: 'POST', headers: json, body: '{}' });

		// 401, not the 422 the empty body would otherwise earn.
		expect(res.status).toBe(401);
	});

	it('treats a credential it cannot read as a guest, not as an error', async () => {
		const res = await app.request('/devices', { headers: { Authorization: 'Bearer not-a-token' } });

		expect(res.status).toBe(401);
	});

	it('lets a signed-in user through with the bearer token', async () => {
		const res = await app.request('/devices', { headers: { Authorization: `Bearer ${token}` } });

		expect(res.status).toBe(200);
	});

	it('leaves @Public() routes open', async () => {
		expect((await app.request('/up')).status).toBe(200);
		expect(
			(await app.request('/calculators/finance/compute', { method: 'POST', headers: json, body: '{}' })).status,
		).toBe(200);
	});
});

describe('unknown paths', () => {
	it('are a 404 at the root', async () => {
		expect((await app.request('/does-not-exist')).status).toBe(404);
	});

	it('are a 401 for a guest under a protected prefix, so nothing is revealed', async () => {
		for (const path of ['/devices/1/nope', '/devices/1/nope?x=1']) {
			const res = await app.request(path);

			expect(res.status, path).toBe(401);
			expect(await res.json()).toEqual({ message: 'Unauthenticated.' });
		}

		// A method the route does not have is an unknown path too.
		expect((await app.request('/devices', { method: 'PATCH' })).status).toBe(401);
	});

	it('are a 404 under a protected prefix once signed in', async () => {
		const res = await app.request('/devices/1/nope', { headers: { Authorization: `Bearer ${token}` } });

		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ message: 'The route GET /devices/1/nope could not be found.' });
	});

	it('are a 404 for a guest under a public prefix, or one that only looks protected', async () => {
		expect((await app.request('/calculators/nope')).status).toBe(404);
		// Shares the letters of /devices but is not beneath it.
		expect((await app.request('/devices-export')).status).toBe(404);
	});
});

describe('Better Auth under /auth', () => {
	it('signs in with a Laravel-era password and sets the session cookie beside the token', async () => {
		const res = await app.request('/auth/sign-in/email', {
			method: 'POST',
			headers: json,
			body: JSON.stringify(credentials),
		});

		expect(res.status).toBe(200);
		expect(res.headers.get('set-auth-token')).toBeTruthy();
		expect(res.headers.getSetCookie().length).toBeGreaterThan(0);
	});

	it('accepts the session cookie as well as the bearer token', async () => {
		const signedIn = await app.request('/auth/sign-in/email', {
			method: 'POST',
			headers: json,
			body: JSON.stringify(credentials),
		});
		const cookie = signedIn.headers
			.getSetCookie()
			.map((c) => c.split(';')[0])
			.join('; ');

		expect((await app.request('/devices', { headers: { Cookie: cookie } })).status).toBe(200);
	});

	it('refuses a wrong password', async () => {
		const res = await app.request('/auth/sign-in/email', {
			method: 'POST',
			headers: json,
			body: JSON.stringify({ ...credentials, password: 'wrong-password' }),
		});

		expect(res.status).toBe(401);
	});

	it('reports the session for a token it issued', async () => {
		const res = await app.request('/auth/get-session', { headers: { Authorization: `Bearer ${token}` } });

		expect(res.status).toBe(200);
		expect(((await res.json()) as { user: { email: string } }).user.email).toBe(credentials.email);
	});
});

describe('sendWebResponse', () => {
	const bridge = fastify();

	bridge.get('/cookies', (_request, reply) => {
		const headers = new Headers({ 'Content-Type': 'application/json' });
		// The comma in Expires is the reason these cannot be joined and re-split.
		headers.append('Set-Cookie', 'a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT');
		headers.append('Set-Cookie', 'b=2; Path=/');

		return sendWebResponse(reply, new Response('{"ok":true}', { status: 201, headers }));
	});

	bridge.get('/empty', (_request, reply) => sendWebResponse(reply, new Response(null, { status: 404 })));

	bridge.get('/redirect', (_request, reply) =>
		sendWebResponse(reply, new Response(null, { status: 302, headers: { Location: 'https://example.com/done' } })),
	);

	it('keeps each Set-Cookie as its own header', async () => {
		const res = await bridge.inject('/cookies');

		expect(res.statusCode).toBe(201);
		expect(res.json()).toEqual({ ok: true });
		expect(res.headers['set-cookie']).toEqual(['a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT', 'b=2; Path=/']);
	});

	it('sends an empty body as empty, not as the JSON text null', async () => {
		const res = await bridge.inject('/empty');

		expect(res.statusCode).toBe(404);
		expect(res.body).toBe('');
	});

	it('carries a redirect through', async () => {
		const res = await bridge.inject('/redirect');

		expect(res.statusCode).toBe(302);
		expect(res.headers.location).toBe('https://example.com/done');
	});
});
