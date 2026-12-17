import type { InjectOptions } from 'fastify';

import type { App } from '../http/app.js';

/**
 * Sends a request through the whole app - hooks, routing, error handling -
 * without opening a socket, and answers with a web-standard Response.
 *
 * Fastify's `inject` does the work. Its own response object is reshaped into a
 * Response so that assertions read the way a client would read them
 * (`res.status`, `await res.json()`, `res.headers.get(...)`), and so the suite
 * describes the HTTP contract rather than the framework that serves it.
 */
export async function request(app: App, path: string, init: RequestInit = {}): Promise<Response> {
	const res = await app.inject({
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
}
