import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';

import { ACCESS, ACCESS_KEY, assertAccess, type Access } from './access.js';
import { resolveSession } from './session.js';

/**
 * The one guard, applied to every route.
 *
 * It resolves the session for all of them - so a @Public() handler that
 * behaves differently for guests can read the user without repeating the
 * lookup - and then enforces the route's access level: the handler's own
 * decorator if it has one, else its controller's, else `user`.
 */
@Injectable()
export class AuthGuard implements CanActivate {
	constructor(private readonly reflector: Reflector) {}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		const request = context.switchToHttp().getRequest<FastifyRequest>();
		const user = await resolveSession(request);

		const access =
			this.reflector.getAllAndOverride<Access | undefined>(ACCESS_KEY, [
				context.getHandler(),
				context.getClass(),
			]) ?? ACCESS.user;

		assertAccess(access, user);

		return true;
	}
}
