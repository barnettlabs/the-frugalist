import { randomUUID } from 'node:crypto';

import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { fastify, LogController, type FastifyInstance } from 'fastify';

import { env } from '../config/env.js';
import { auth } from '../lib/auth.js';
import { logger } from '../lib/logger.js';
import { adminAiRoutes } from '../routes/admin-ai.js';
import { accountRoutes } from '../routes/account.js';
import { adminRoutes } from '../routes/admin.js';
import { aiRoutes } from '../routes/ai.js';
import { authRoutes } from '../routes/auth.js';
import { calculatorRoutes } from '../routes/calculators.js';
import { dashboardRoutes } from '../routes/dashboard.js';
import { deviceRoutes } from '../routes/devices.js';
import { healthRoutes } from '../routes/health.js';
import { notificationRoutes } from '../routes/notifications.js';
import { profileRoutes } from '../routes/profile.js';
import { publicRoutes } from '../routes/public.js';
import { financeSheetRoutes, leaseSheetRoutes, mortgageSheetRoutes } from '../routes/sheets.js';
import { watchRoutes } from '../routes/watch.js';
import { resolveSession } from './auth-middleware.js';
import { errorHandler, notFoundHandler, pathOf } from './errors.js';
import './types.js';
import { sendWebResponse, toWebRequest } from './web.js';

/** What a client may send as X-Request-Id and have echoed into the logs. */
const REQUEST_ID = /^[\w\-=]{1,255}$/;

export type App = FastifyInstance;

export function createApp(): App {
	const config = env();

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
		// instance's logger type parameter, and every plugin would then have to
		// repeat that parameter to be registrable.
	}) as unknown as FastifyInstance;

	// Must match http/types.ts. Declared with null because Fastify shares a
	// decorator's initial value across requests; each is assigned per request.
	app.decorateRequest('user', null);
	app.decorateRequest('sessionId', null);
	app.decorateRequest('validated', null);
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

	app.register(cors, {
		origin: config.CORS_ORIGINS,
		// Sanctum's SPA flow used cookies. Credentials stay on so the Vue app
		// keeps working whether it uses the cookie or the bearer token.
		credentials: true,
		allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
		methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
		maxAge: 86_400,
	});

	/*
	 * One body parser, for every content type.
	 *
	 * Fastify's default answers 400 to an empty or malformed JSON body and 415 to
	 * a content type it does not know. This API has never done either: a body
	 * that cannot be read is treated as "no fields provided", so the route's
	 * schema reports the missing fields in the 422 envelope the forms display.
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

	app.setErrorHandler(errorHandler);
	app.setNotFoundHandler(notFoundHandler);

	// Better Auth owns everything under /auth: sign-in, sign-up, sign-out,
	// session, password reset, email verification.
	app.route({
		method: ['GET', 'POST'],
		url: '/auth/*',
		handler: async (request, reply) => sendWebResponse(reply, await auth().handler(toWebRequest(request))),
	});

	// Everything else. A plugin of its own so the session hook applies to these
	// routes and not to /auth above, which does its own session handling.
	app.register(async (api) => {
		// Resolve the session for every route. Handlers that require a user add
		// requireAuth; handlers that merely behave differently for guests can
		// read request.user without repeating the lookup.
		api.addHook('onRequest', resolveSession);

		api.register(healthRoutes);

		// Public
		api.register(calculatorRoutes, { prefix: '/calculators' });
		api.register(publicRoutes);

		// The clients' auth endpoints, in the API's shape, over Better Auth - see
		// routes/auth.ts.
		api.register(authRoutes);

		// Authenticated
		//
		// Several of these share a path and differ by method: DELETE /profile is
		// account deletion while the profile plugin owns GET and PUT, and
		// DELETE /user sits beside the auth plugin's GET /user. Fastify routes on
		// method and path together and refuses to start if two plugins declare the
		// same pair, so registration order here does not decide anything.
		api.register(accountRoutes);
		api.register(profileRoutes, { prefix: '/profile' });
		api.register(dashboardRoutes, { prefix: '/dashboard' });
		api.register(financeSheetRoutes, { prefix: '/vehicle-finance-sheets' });
		api.register(leaseSheetRoutes, { prefix: '/vehicle-lease-sheets' });
		api.register(mortgageSheetRoutes, { prefix: '/mortgage-sheets' });
		api.register(watchRoutes, { prefix: '/watch' });
		api.register(notificationRoutes, { prefix: '/notifications' });
		api.register(deviceRoutes, { prefix: '/devices' });
		api.register(aiRoutes, { prefix: '/ai' });

		// Admin. /admin/ai is the longer prefix, so its routes and its not-found
		// handler win over the general admin plugin's for anything beneath it.
		api.register(adminAiRoutes, { prefix: '/admin/ai' });
		api.register(adminRoutes, { prefix: '/admin' });
	});

	return app;
}
