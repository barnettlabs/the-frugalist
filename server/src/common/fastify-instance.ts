import { randomUUID } from 'node:crypto';

import helmet from '@fastify/helmet';
import { fastify, LogController, type FastifyInstance, type FastifyRequest } from 'fastify';

import { logger } from '../lib/logger.js';

/** What a client may send as X-Request-Id and have echoed into the logs. */
const REQUEST_ID = /^[\w\-=]{1,255}$/;

declare module 'fastify' {
	// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- module augmentation needs an interface
	interface FastifyRequest {
		/** The body as it arrived, before JSON parsing. */
		rawBody?: string;
	}
}

/**
 * The Fastify instance Nest runs on.
 *
 * Built here and handed to Nest's adapter, rather than left to the adapter's
 * defaults, because several of this API's promises to its clients are made
 * below the framework: how an unreadable body is treated, the request id, the
 * body limit, the one log line per request. Nest's controllers, pipes and
 * filters sit on top of this and do not need to know about any of it.
 */
export function createFastifyInstance(): FastifyInstance {
	const app = fastify({
		// The app's own pino instance, so API and worker lines share one format
		// and one redaction list. Each request gets a child of it as request.log.
		loggerInstance: logger(),
		logController: new LogController({
			requestIdLogLabel: 'requestId',
			// Fastify's own start and end lines, replaced by the single line
			// logged in onResponse below.
			disableRequestLogging: true,
		}),

		// A caller's X-Request-Id is kept so a line can be traced across services,
		// but only when it is short and plain: the value is written to the logs
		// and echoed in a header, and neither is a place for arbitrary input.
		genReqId: (req) => {
			const supplied = req.headers['x-request-id'];
			return typeof supplied === 'string' && REQUEST_ID.test(supplied) ? supplied : randomUUID();
		},

		// No route takes uploads; the largest legitimate body is a sheet with its
		// extra-payment JSON. Enforced while the body is read, so an anonymous
		// request cannot make the server buffer an arbitrarily large payload.
		bodyLimit: 256 * 1024,
		// Cast to the plain FastifyInstance: passing a pino Logger narrows the
		// instance's logger type parameter, which Nest's adapter does not accept.
	}) as unknown as FastifyInstance;

	// Declared with undefined because Fastify shares a decorator's initial value
	// across requests; it is assigned per request by the parser below.
	app.decorateRequest('rawBody', undefined);

	app.addHook('onRequest', async (request, reply) => {
		reply.header('x-request-id', request.id);
	});

	// One line per request, carrying the request id, so it can be traced back to
	// the request that produced it.
	app.addHook('onResponse', async (request, reply) => {
		request.log.info(
			{
				method: request.method,
				path: pathOf(request),
				status: reply.statusCode,
				durationMs: Math.round(reply.elapsedTime * 100) / 100,
			},
			'request',
		);
	});

	app.register(helmet, {
		// This is a JSON API with no pages of its own, so there is nothing for a
		// content security policy to govern.
		contentSecurityPolicy: false,
		// 180 days, the value this API has always sent. Helmet's default is a
		// year; lengthening it is a decision to make on purpose, not a side
		// effect of changing framework.
		strictTransportSecurity: { maxAge: 15_552_000 },
	});

	/*
	 * One body parser, for every content type.
	 *
	 * Fastify's default answers 400 to an empty or malformed JSON body and 415 to
	 * a content type it does not know. This API has never done either: a body
	 * that cannot be read is treated as "no fields provided", so the route's
	 * schema reports the missing fields in the 422 envelope the forms display.
	 *
	 * Nest is created with `bodyParser: false` so it does not add its own
	 * parsers on top of this one.
	 *
	 * The text is kept as well, because Better Auth has to be handed the body as
	 * it arrived rather than a re-serialisation of it.
	 */
	app.removeAllContentTypeParsers();
	app.addContentTypeParser('*', { parseAs: 'string' }, (request, body, done) => {
		request.rawBody = body as string;

		try {
			done(null, JSON.parse(body as string));
		} catch {
			done(null, {});
		}
	});

	return app;
}

/** The request path without its query string. */
export function pathOf(request: FastifyRequest): string {
	const end = request.url.indexOf('?');
	return end === -1 ? request.url : request.url.slice(0, end);
}
