import type { FastifyInstance } from 'fastify';

import { auth } from '../../lib/auth.js';
import { sendWebResponse, toWebRequest } from './web.js';

/**
 * Hands everything under /auth to Better Auth: sign-in, sign-up, sign-out,
 * session, password reset, email verification.
 *
 * A plain Fastify route rather than a Nest controller, on purpose. Better Auth
 * is its own router and does its own session handling, so the guard, pipes and
 * exception filter have nothing to add, and it needs the request and response
 * as they are rather than as Nest would shape them.
 */
export function mountBetterAuth(app: FastifyInstance): void {
	app.route({
		method: ['GET', 'POST'],
		url: '/auth/*',
		handler: async (request, reply) => sendWebResponse(reply, await auth().handler(toWebRequest(request))),
	});
}
