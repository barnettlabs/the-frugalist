import { expect } from 'vitest';

import { createApp } from '../http/app.js';
import { createLegacyUser, signIn } from './factories.js';
import { createTestApp } from './nest.js';

/**
 * Runs one scenario against the Hono app and the NestJS app and requires the
 * same answers.
 *
 * The copied route tests prove the Nest app meets the assertions someone
 * thought to write. This covers the rest of a module's surface without
 * restating it: whatever Hono answers, status and body, is the expectation.
 * It goes away with the Hono app.
 */

export type ParityClient = {
	/** A request as this run's primary user. */
	asUser: (path: string, init?: RequestInit) => Promise<Response>;
	/** A request as a second user, for ownership checks. */
	asOther: (path: string, init?: RequestInit) => Promise<Response>;
	/** A request as an admin. */
	asAdmin: (path: string, init?: RequestInit) => Promise<Response>;
	/** A request with no credentials. */
	asGuest: (path: string, init?: RequestInit) => Promise<Response>;
	/**
	 * Records a response under `label` for comparison, and returns its parsed body.
	 *
	 * `pick` reduces the body to the part worth comparing. It is for responses
	 * that include rows the scenario did not make: test files run at the same
	 * time against one database, so a list of, say, every active retailer differs
	 * between the two runs for reasons that have nothing to do with the apps.
	 */
	record: (label: string, response: Response | Promise<Response>, pick?: (body: unknown) => unknown) => Promise<unknown>;
};

type Recorded = { label: string; status: number; body: unknown };
type App = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

/**
 * Values that legitimately differ between two runs: generated ids, timestamps,
 * and anything the scenario says is unique to a run (`scrub`).
 */
function normalize(value: unknown, scrub: RegExp | undefined, key = ''): unknown {
	if (Array.isArray(value)) return value.map((v) => normalize(v, scrub, key));

	if (value !== null && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v, scrub, k)]));
	}

	// created_by and the like hold a user id too.
	if (value !== null && (key === 'id' || key.endsWith('_id') || key.endsWith('_by'))) return '<id>';

	if (typeof value === 'string') {
		if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d/.test(value)) return '<timestamp>';
		// An id inside a path, as in "The route PUT /watch/356 could not be found."
		const text = value.replace(/\/\d+(?=\/|\s|$)/g, '/<id>');
		return scrub ? text.replace(scrub, '<unique>') : text;
	}

	return value;
}

async function run(app: App, scenario: (client: ParityClient) => Promise<void>, scrub?: RegExp) {
	const token = await signIn(app, await createLegacyUser());
	const otherToken = await signIn(app, await createLegacyUser());
	const adminToken = await signIn(app, await createLegacyUser({ isAdmin: true }));
	const recorded: Recorded[] = [];

	const as = (bearer: string | null) => async (path: string, init: RequestInit = {}) =>
		app.request(path, {
			...init,
			headers: {
				'Content-Type': 'application/json',
				...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
				...(init.headers ?? {}),
			},
		});

	await scenario({
		asUser: as(token),
		asOther: as(otherToken),
		asAdmin: as(adminToken),
		asGuest: as(null),
		record: async (label, response, pick) => {
			const res = await response;
			const text = await res.text();

			let body: unknown = text;
			try {
				body = JSON.parse(text);
			} catch {
				// Not JSON; compared as text.
			}

			recorded.push({ label, status: res.status, body: normalize(pick ? pick(body) : body, scrub) });
			return body;
		},
	});

	return recorded;
}

/**
 * Runs `scenario` once per app, each with its own fresh users, and
 * asserts the recorded responses match. `scrub` removes text that is unique to
 * a run, such as a random SKU the scenario generated.
 */
export async function expectParity(
	scenario: (client: ParityClient) => Promise<void>,
	options: { scrub?: RegExp } = {},
): Promise<{ steps: number }> {
	const nest = await createTestApp();

	try {
		const fromHono = await run(createApp(), scenario, options.scrub);
		const fromNest = await run(nest, scenario, options.scrub);

		expect(fromNest.map((r) => r.label)).toEqual(fromHono.map((r) => r.label));

		for (const [i, hono] of fromHono.entries()) {
			expect(fromNest[i], hono.label).toEqual(hono);
		}

		return { steps: fromHono.length };
	} finally {
		await nest.close();
	}
}
