import { HttpError } from '@frugalist/contracts';
import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

import type { AuthUser } from './session.js';

/**
 * Who may call a route.
 *
 * `user` is the default and needs no decorator: a controller added without
 * thinking about access is closed to guests, rather than open until someone
 * remembers to guard it. Opening a route is the thing that takes a decision,
 * so it is the thing that takes a decorator.
 */
export const ACCESS = {
	public: 'public',
	user: 'user',
	admin: 'admin',
} as const;

export type Access = (typeof ACCESS)[keyof typeof ACCESS];

export const ACCESS_KEY = 'frugalist:access';

/** Open to guests. The session is still resolved, so the handler can see who is asking. */
export const Public = () => SetMetadata(ACCESS_KEY, ACCESS.public);

/** Requires the `is_admin` flag, mirroring Laravel's EnsureUserIsAdmin middleware. */
export const AdminOnly = () => SetMetadata(ACCESS_KEY, ACCESS.admin);

/**
 * Throws unless `user` satisfies `access`.
 *
 * 401 with `{"message":"Unauthenticated."}` because both clients key their
 * sign-out-and-redirect behaviour off exactly that status and body.
 */
export function assertAccess(access: Access, user: AuthUser | null): void {
	if (access === ACCESS.public) return;
	if (!user) throw HttpError.unauthenticated();
	if (access === ACCESS.admin && !user.is_admin) throw HttpError.forbidden();
}

/**
 * The signed-in user, as a handler argument.
 *
 * Ownership comes from here and never from the request body. Throws rather
 * than handing over null, so using it on a @Public() route by mistake is a 401
 * and not a handler running with no user.
 */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext): AuthUser => {
	const { user } = context.switchToHttp().getRequest<FastifyRequest>();
	if (!user) throw HttpError.unauthenticated();
	return user;
});
