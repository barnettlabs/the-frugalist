import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { InjectOptions } from 'fastify';

import { createNestApp } from '../create-app.js';

/**
 * The Nest app behind the interface the route tests were written against:
 * `app.request(path, init)` answering with a web-standard Response.
 *
 * Fastify's `inject` does the work - the whole app runs, hooks, routing, pipes
 * and filters, without opening a socket. Its response object is reshaped into a
 * Response so that assertions read the way a client would read them
 * (`res.status`, `await res.json()`, `res.headers.get(...)`), and so a test file
 * can move from the Hono app to this one with its assertions untouched. That is
 * what makes "the same tests pass" a meaningful definition of parity.
 */
export type TestApp = {
	nest: NestFastifyApplication;
	request: (path: string, init?: RequestInit) => Promise<Response>;
	close: () => Promise<void>;
};

export async function createTestApp(): Promise<TestApp> {
	const nest = await createNestApp();

	return {
		nest,
		close: () => nest.close(),
		request: async (path, init = {}) => {
			const res = await nest.inject({
				method: (init.method ?? 'GET') as InjectOptions['method'],
				url: path,
				headers: Object.fromEntries(new Headers(init.headers)),
				payload: (init.body ?? undefined) as string | undefined,
			});

			const headers = new Headers();

			for (const [name, value] of Object.entries(res.headers)) {
				if (value === undefined) continue;

				if (Array.isArray(value)) {
					for (const v of value) headers.append(name, v);
				} else {
					headers.set(name, String(value));
				}
			}

			// A Response with one of these statuses may not carry a body, even an empty one.
			const bodiless = res.statusCode === 204 || res.statusCode === 304;

			return new Response(bodiless ? null : res.rawPayload, { status: res.statusCode, headers });
		},
	};
}
