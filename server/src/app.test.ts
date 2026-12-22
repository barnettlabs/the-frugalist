import { afterAll, describe, expect, it } from 'vitest';

import { createTestApp } from './test/nest.js';

/**
 * The behaviour the app wiring itself is responsible for.
 *
 * Each of these is something NestJS or Fastify would do differently by default,
 * and each is relied on by a client or by the security posture of the API. They
 * are pinned here because a framework default is exactly the kind of thing that
 * changes back without anyone deciding it should.
 *
 * The calculators stand in for "a route with a body" until the auth routes are
 * ported; every field of theirs is optional, which is why an unreadable body is
 * a 200 with nothing echoed rather than a 422 listing required fields.
 */

const app = await createTestApp();
const json = { 'Content-Type': 'application/json' };
const compute = '/calculators/finance/compute';

afterAll(() => app.close());

describe('health', () => {
	it('answers liveness without touching anything', async () => {
		const res = await app.request('/up');

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: 'ok' });
	});

	it('reports the database in readiness', async () => {
		const res = await app.request('/health');

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: 'ok', checks: { database: 'ok' } });
	});
});

describe('request bodies', () => {
	it('reads a malformed body as no fields, not as a parse error', async () => {
		const res = await app.request(compute, { method: 'POST', headers: json, body: '{"msrp": ' });

		expect(res.status).toBe(200);
		expect(((await res.json()) as { inputs: object }).inputs).toEqual({});
	});

	it('reads an empty body the same way', async () => {
		const res = await app.request(compute, { method: 'POST', headers: json });

		expect(res.status).toBe(200);
		expect(((await res.json()) as { inputs: object }).inputs).toEqual({});
	});

	it('reads JSON whatever the content type says', async () => {
		const res = await app.request(compute, {
			method: 'POST',
			headers: { 'Content-Type': 'text/plain' },
			body: JSON.stringify({ msrp: 42000 }),
		});

		expect(res.status).toBe(200);
		expect(((await res.json()) as { inputs: object }).inputs).toEqual({ msrp: 42000 });
	});

	it('leaves a JSON null for the schema to reject rather than treating it as empty', async () => {
		const res = await app.request(compute, { method: 'POST', headers: json, body: 'null' });

		expect(res.status).toBe(422);
		expect(await res.json()).toHaveProperty('errors');
	});

	it('answers a failed rule with the 422 envelope both clients read', async () => {
		const res = await app.request(compute, {
			method: 'POST',
			headers: json,
			body: JSON.stringify({ msrp: '$42,000', fees: 'abc' }),
		});

		expect(res.status).toBe(422);
		expect(await res.json()).toEqual({
			message: 'The msrp field must be a number. (and 1 more error)',
			errors: {
				msrp: ['The msrp field must be a number.'],
				fees: ['The fees field must be a number.'],
			},
		});
	});

	it('refuses a body over the limit with a readable message', async () => {
		const res = await app.request(compute, {
			method: 'POST',
			headers: json,
			body: JSON.stringify({ msrp: 'a'.repeat(300 * 1024) }),
		});

		expect(res.status).toBe(413);
		expect(await res.json()).toEqual({ message: 'The request body is too large.' });
	});
});

describe('responses', () => {
	it('answer a computing POST with 200, not the 201 Nest gives a POST by default', async () => {
		const res = await app.request(compute, { method: 'POST', headers: json, body: '{}' });

		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
	});

	it('carry the security headers this API has always sent', async () => {
		const res = await app.request('/up');

		// 180 days. Helmet's default is a year.
		expect(res.headers.get('strict-transport-security')).toBe('max-age=15552000; includeSubDomains');
		expect(res.headers.get('x-content-type-options')).toBe('nosniff');
		// A JSON API has no pages for a content security policy to govern.
		expect(res.headers.get('content-security-policy')).toBeNull();
		expect(res.headers.get('x-powered-by')).toBeNull();
	});
});

describe('request ids', () => {
	it('echoes a plain id supplied by the caller', async () => {
		const res = await app.request('/up', { headers: { 'X-Request-Id': 'trace-abc_123' } });

		expect(res.headers.get('x-request-id')).toBe('trace-abc_123');
	});

	it('replaces one that is not plain', async () => {
		const res = await app.request('/up', { headers: { 'X-Request-Id': 'a b<script>' } });

		expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
	});
});

describe('unknown paths', () => {
	it('are a 404 naming the route, without the query string', async () => {
		const res = await app.request('/does-not-exist?x=1');

		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ message: 'The route GET /does-not-exist could not be found.' });
	});

	it('include a method the route does not have', async () => {
		const res = await app.request(compute);

		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ message: `The route GET ${compute} could not be found.` });
	});
});

describe('CORS', () => {
	it('answers a preflight from the web app with credentials allowed', async () => {
		const res = await app.request(compute, {
			method: 'OPTIONS',
			headers: {
				Origin: 'http://localhost:5173',
				'Access-Control-Request-Method': 'POST',
				'Access-Control-Request-Headers': 'content-type,authorization',
			},
		});

		expect(res.status).toBe(204);
		expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
		expect(res.headers.get('access-control-allow-credentials')).toBe('true');
		expect(res.headers.get('access-control-max-age')).toBe('86400');
	});

	it('does not name an origin it was not configured with', async () => {
		const res = await app.request('/up', { headers: { Origin: 'https://evil.example' } });

		expect(res.headers.get('access-control-allow-origin')).toBeNull();
	});
});
