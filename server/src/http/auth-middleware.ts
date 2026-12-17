import { HttpError } from '@frugalist/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { auth } from '../lib/auth.js';
import { notFoundHandler } from './errors.js';
import { webHeaders } from './web.js';

export type AuthUser = {
	id: number;
	email: string;
	is_admin: boolean;
	first_name: string | null;
	last_name: string | null;
};

/**
 * Resolves the session if one is present, without requiring it.
 *
 * Runs on every route so that handlers which behave differently for guests -
 * the public calculators, announcements, retailers - can see who is asking
 * without each one repeating the lookup.
 *
 * `request.user` starts as null on every request (see decorateRequest in
 * app.ts), so there is nothing to reset here.
 */
export async function resolveSession(request: FastifyRequest): Promise<void> {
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
}

/**
 * Requires an authenticated user.
 *
 * 401 with `{"message":"Unauthenticated."}` because both clients key their
 * sign-out-and-redirect behaviour off exactly that status and body.
 */
export async function requireAuth(request: FastifyRequest): Promise<void> {
	if (!request.user) throw HttpError.unauthenticated();
}

/** Requires the `is_admin` flag, mirroring the EnsureUserIsAdmin middleware. */
export async function requireAdmin(request: FastifyRequest): Promise<void> {
	if (!request.user) throw HttpError.unauthenticated();
	if (!request.user.is_admin) throw HttpError.forbidden();
}

/**
 * Puts a whole plugin behind a guard.
 *
 * The hook covers every route the plugin declares. The not-found handler covers
 * everything else under the plugin's prefix, and is there because Fastify only
 * runs a plugin's hooks for routes that exist: without it, a guest asking for
 * `/admin/no-such-thing` would be told 404. This API has always answered 401
 * for anything under a protected prefix, whether or not the path exists, so a
 * guest learns nothing about which routes are there.
 *
 * Only usable in a plugin registered with a prefix of its own. Fastify allows
 * one not-found handler per prefix, and the root's is set in app.ts.
 */
export function protect(app: FastifyInstance, guard: typeof requireAuth = requireAuth): void {
	app.addHook('onRequest', guard);
	app.setNotFoundHandler({ preHandler: guard }, notFoundHandler);
}

/** The current user, or throw. For handlers already behind requireAuth. */
export function currentUser(request: { user: AuthUser | null }): AuthUser {
	if (!request.user) throw HttpError.unauthenticated();
	return request.user;
}
