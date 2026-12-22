import type { FastifyRequest } from 'fastify';

// The type still lives beside the Hono middleware, which findOwned() and the
// Hono routes import it from. It moves here when http/ is deleted.
import type { AuthUser } from '../../http/auth-middleware.js';
import { auth } from '../../lib/auth.js';
import { webHeaders } from './web.js';

declare module 'fastify' {
	// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- module augmentation needs an interface
	interface FastifyRequest {
		/** The signed-in user, or null. Undefined until resolveSession has run. */
		user?: AuthUser | null;
		sessionId?: string | null;
	}
}

/**
 * Resolves the session if one is present, without requiring it.
 *
 * Looked up at most once per request: the guard calls this for every route, and
 * the exception filter calls it for an unknown path under a protected prefix,
 * where no guard has run.
 */
export async function resolveSession(request: FastifyRequest): Promise<AuthUser | null> {
	if (request.user !== undefined) return request.user;

	request.user = null;
	request.sessionId = null;

	try {
		const session = await auth().api.getSession({ headers: webHeaders(request) });

		if (session?.user) {
			// Better Auth returns the additional fields camelCased and serialises
			// the id as a string even though the column is bigint.
			const u = session.user as unknown as Record<string, unknown>;
			request.user = {
				id: Number(u.id),
				email: String(u.email),
				is_admin: Boolean(u.isAdmin),
				first_name: (u.firstName as string) ?? null,
				last_name: (u.lastName as string) ?? null,
			};
			request.sessionId = session.session?.id ?? null;
		}
	} catch {
		// A malformed or expired credential is not an error - it is an anonymous
		// request. Routes that require a user will reject it a moment later.
	}

	return request.user;
}

export type { AuthUser };
