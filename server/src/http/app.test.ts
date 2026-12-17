import { fastify } from 'fastify';
import { beforeAll, describe, expect, it } from 'vitest';

import { createLegacyUser, signIn } from '../test/factories.js';
import { request } from '../test/http.js';
import { createApp } from './app.js';
import { queryParam } from './query.js';
import { sendWebResponse } from './web.js';

/**
 * The behaviour the app wiring itself is responsible for.
 *
 * Each of these is something Fastify would do differently by default, and each
 * is relied on by a client or by the security posture of the API. They are
 * pinned here because a framework default is exactly the kind of thing that
 * changes back without anyone deciding it should.
 */

const app = createApp();
const json = { 'Content-Type': 'application/json' };

describe('request bodies', () => {
	it('answers a malformed body with the 422 envelope, not a parse error', async () => {
		const res = await request(app, '/login', { method: 'POST', headers: json, body: '{"email": ' });

		expect(res.status).toBe(422);
		expect(await res.json()).toMatchObject({
			errors: { email: ['The email field is required.'], password: ['The password field is required.'] },
		});
	});

	it('answers an empty body the same way', async () => {
		const res = await request(app, '/login', { method: 'POST', headers: json });

		expect(res.status).toBe(422);
		expect(((await res.json()) as { errors: object }).errors).toHaveProperty('email');
	});

	it('reads JSON whatever the content type says', async () => {
		const res = await request(app, '/login', {
			method: 'POST',
			headers: { 'Content-Type': 'text/plain' },
			body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong-password' }),
		});

		// Reached the handler and failed there, on the credentials.
		expect(res.status).toBe(422);
		expect(await res.json()).toMatchObject({
			errors: { email: ['The provided credentials are incorrect.'] },
		});
	});

	it('leaves a JSON null for the schema to reject rather than treating it as empty', async () => {
		const res = await request(app, '/login', { method: 'POST', headers: json, body: 'null' });

		expect(res.status).toBe(422);
		expect(((await res.json()) as { errors: object }).errors).not.toHaveProperty('email');
	});

	it('refuses a body over the limit with a readable message', async () => {
		const res = await request(app, '/login', {
			method: 'POST',
			headers: json,
			body: JSON.stringify({ email: 'a'.repeat(300 * 1024) }),
		});

		expect(res.status).toBe(413);
		expect(await res.json()).toEqual({ message: 'The request body is too large.' });
	});
});

describe('request ids', () => {
	it('echoes a plain id supplied by the caller', async () => {
		const res = await request(app, '/up', { headers: { 'X-Request-Id': 'trace-abc_123' } });

		expect(res.headers.get('x-request-id')).toBe('trace-abc_123');
	});

	it('replaces one that is not plain', async () => {
		const res = await request(app, '/up', { headers: { 'X-Request-Id': 'a b<script>' } });

		expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
	});
});

describe('unknown paths', () => {
	let token = '';

	beforeAll(async () => {
		token = await signIn(app, await createLegacyUser());
	});

	it('are a 404 naming the route, without the query string', async () => {
		const res = await request(app, '/does-not-exist?x=1');

		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ message: 'The route GET /does-not-exist could not be found.' });
	});

	it('are a 401 for a guest under a protected prefix, so nothing is revealed', async () => {
		for (const path of ['/notifications/1/nope', '/watch/1/nope', '/admin/nope', '/admin/ai/nope']) {
			const res = await request(app, path);
			expect(res.status, path).toBe(401);
		}

		// A method the route does not have is an unknown path too.
		expect((await request(app, '/dashboard/stats', { method: 'PATCH' })).status).toBe(401);
	});

	it('are a 404 under a protected prefix once signed in', async () => {
		const res = await request(app, '/notifications/1/nope', {
			headers: { Authorization: `Bearer ${token}` },
		});

		expect(res.status).toBe(404);
	});

	it('are a 403 under /admin for a signed-in user who is not an admin', async () => {
		const res = await request(app, '/admin/nope', { headers: { Authorization: `Bearer ${token}` } });

		expect(res.status).toBe(403);
	});
});

describe('sign-in', () => {
	it('passes the session cookie through alongside the token', async () => {
		const user = await createLegacyUser();

		const res = await request(app, '/login', {
			method: 'POST',
			headers: json,
			body: JSON.stringify({ email: user.email, password: user.password }),
		});

		expect(res.status).toBe(200);
		expect(((await res.json()) as { token: string }).token).toBeTruthy();
		expect(res.headers.getSetCookie().length).toBeGreaterThan(0);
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

describe('queryParam', () => {
	const withQuery = (query: unknown) => ({ query }) as Parameters<typeof queryParam>[0];

	it('returns a single value as it is', () => {
		expect(queryParam(withQuery({ status: 'open' }), 'status')).toBe('open');
	});

	it('returns the first of a repeated key rather than an array', () => {
		expect(queryParam(withQuery({ status: ['open', 'closed'] }), 'status')).toBe('open');
	});

	it('returns undefined for a key that is absent', () => {
		expect(queryParam(withQuery({}), 'status')).toBeUndefined();
	});
});
