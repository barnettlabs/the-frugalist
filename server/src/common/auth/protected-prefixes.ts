import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryService, Reflector } from '@nestjs/core';

import { ACCESS, ACCESS_KEY, type Access } from './access.js';

/**
 * Which path prefixes belong to controllers that are closed to guests.
 *
 * Needed because a guard only runs for a route that exists. Without this, a
 * guest asking for `/admin/no-such-thing` would be told 404, and this API has
 * always answered 401 for anything under a protected prefix, whether or not the
 * path exists, so a guest learns nothing about which routes are there. The
 * exception filter asks here when no controller claimed a path.
 *
 * Read from the controllers themselves at startup rather than kept as a list,
 * so a new protected controller is covered without anyone remembering to add it.
 * A controller mounted at the root has no prefix to protect and is skipped.
 */
@Injectable()
export class ProtectedPrefixes implements OnApplicationBootstrap {
	private prefixes: { prefix: string; access: Access }[] = [];

	constructor(
		private readonly discovery: DiscoveryService,
		private readonly reflector: Reflector,
	) {}

	onApplicationBootstrap(): void {
		this.prefixes = this.discovery
			.getControllers()
			.flatMap((wrapper) => {
				const controller = wrapper.metatype;
				if (!controller) return [];

				const access = this.reflector.get<Access | undefined>(ACCESS_KEY, controller) ?? ACCESS.user;
				const path = this.reflector.get<string | string[] | undefined>('path', controller);

				return [path ?? []].flat().map((p) => ({ prefix: `/${p.replace(/^\/+|\/+$/g, '')}`, access }));
			})
			.filter(({ prefix, access }) => prefix !== '/' && access !== ACCESS.public)
			// Longest first, so /admin/ai is matched before /admin.
			.sort((a, b) => b.prefix.length - a.prefix.length);
	}

	/** The access level guarding `path`, or undefined when it is under no protected prefix. */
	match(path: string): Access | undefined {
		return this.prefixes.find(({ prefix }) => path === prefix || path.startsWith(`${prefix}/`))?.access;
	}
}
