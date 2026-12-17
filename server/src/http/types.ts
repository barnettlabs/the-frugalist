import type { AuthUser } from './auth-middleware.js';
import type { ValidationTarget } from './validate.js';

/*
 * What this app adds to every Fastify request.
 *
 * Fastify's request is extended by declaration merging, which only works on an
 * interface - the one place the `type` over `interface` convention cannot
 * apply. The matching decorateRequest calls are in app.ts; a property declared
 * here but not decorated there would type-check and be undefined at runtime.
 */
declare module 'fastify' {
	interface FastifyRequest {
		/** The signed-in user, or null for a guest. Set by resolveSession. */
		user: AuthUser | null;
		sessionId: string | null;
		/** The body exactly as received. Set by the content-type parser in app.ts. */
		rawBody: string | undefined;
		/** Output of the validate() hook, keyed by what was validated. */
		validated: Partial<Record<ValidationTarget, unknown>> | null;
	}
}

/** Route generics for the many routes addressed by a single `:id`. */
export type ById = { Params: { id: string } };
