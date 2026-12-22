import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '../../db/client.js';
import { announcements, notifications, retailers, users } from '../../db/schema.js';
import { createLegacyUser, createPlainUser, signIn } from '../../test/factories.js';
import { createTestApp } from '../../test/nest.js';

/**
 * The `routing`, `admin gate`, `admin retailers` and `admin users` blocks of
 * routes/api-surface.test.ts, unchanged, pointed at the NestJS app. The setup
 * above is that file's too. With these, every block of that file has a copy
 * under modules/.
 */

const app = await createTestApp();

afterAll(() => app.close());

let token = '';
let adminToken = '';
let adminId = 0;
let userId = 0;
let userPassword = '';
let otherUserId = 0;

const authed = (path: string, token_: string, init: RequestInit = {}) =>
	app.request(path, {
		...init,
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${token_}`,
			...(init.headers ?? {}),
		},
	});

const asUser = (path: string, init?: RequestInit) => authed(path, token, init);
const asAdmin = (path: string, init?: RequestInit) => authed(path, adminToken, init);

beforeAll(async () => {
	const user = await createLegacyUser();
	userId = user.id;
	userPassword = user.password;
	token = await signIn(app, user);

	const admin = await createLegacyUser({ isAdmin: true });
	adminId = admin.id;
	adminToken = await signIn(app, admin);

	otherUserId = (await createPlainUser()).id;
});

describe('routing', () => {
	it('answers 404 for an unknown path, not 401', async () => {
		// Regression: mounting a router at the root with a wildcard requireAuth made
		// every unmatched /* request answer 401 before the 404 handler ran.
		// Wrong, and confusing to debug from a client.
		const res = await app.request('/does-not-exist');

		expect(res.status).toBe(404);
		expect((await res.json()) as { message: string }).toHaveProperty('message');
	});

	it('still answers 401 for a real authenticated route', async () => {
		expect((await app.request('/dashboard/stats')).status).toBe(401);
	});
});

describe('admin gate', () => {
	it('refuses a non-admin user', async () => {
		for (const path of ['/admin/retailers', '/admin/users', '/admin/bug-reports']) {
			const res = await asUser(path);
			expect(res.status, path).toBe(403);
		}
	});

	it('refuses an anonymous request', async () => {
		expect((await app.request('/admin/retailers')).status).toBe(401);
	});

	it('allows an admin', async () => {
		const res = await asAdmin('/admin/retailers');

		expect(res.status).toBe(200);
		expect(Array.isArray(((await res.json()) as { retailers: unknown[] }).retailers)).toBe(true);
	});
});

describe('admin retailers', () => {
	it('exposes credentials to admins but never to unauthenticated or ordinary callers', async () => {
		const suffix = Math.random().toString(36).slice(2, 10);
		const now = new Date();

		await db()
			.insert(retailers)
			.values({
				name: `Secret Retailer ${suffix}`,
				slug: `secret-${suffix}`,
				apiBaseUrl: 'https://example.test',
				apiKey: 'super-secret-key',
				createdAt: now,
				updatedAt: now,
			} as never);

		const adminBody = (await (await asAdmin('/admin/retailers')).json()) as {
			retailers: Record<string, unknown>[];
		};
		const adminRow = adminBody.retailers.find((r) => r.slug === `secret-${suffix}`);
		expect(adminRow?.api_key).toBe('super-secret-key');

		const publicBody = (await (await app.request('/retailers')).json()) as {
			retailers: Record<string, unknown>[];
		};
		const publicRow = publicBody.retailers.find((r) => r.slug === `secret-${suffix}`);

		// The row is returned - the client needs the name and logo - but the
		// columns the model kept in $hidden must not be.
		expect(publicRow).toBeTruthy();
		for (const secret of ['api_key', 'api_base_url', 'api_config', 'rate_limit_per_hour']) {
			expect(publicRow, secret).not.toHaveProperty(secret);
		}
	});

	it('does not leak retailer credentials through the watch list', async () => {
		// The watch index and the dashboard both embed a retailer, and both are
		// reachable by any signed-in user.
		const body = (await (await asUser('/watch')).json()) as {
			retailers: Record<string, unknown>[];
		};

		for (const row of body.retailers) {
			expect(row).not.toHaveProperty('api_key');
			expect(row).not.toHaveProperty('api_base_url');
		}
	});

	it('rejects a slug with no registered client', async () => {
		const res = await asAdmin('/admin/retailers', {
			method: 'POST',
			body: JSON.stringify({
				name: `Nope ${Math.random()}`,
				slug: 'walmart',
				api_base_url: 'https://example.test',
			}),
		});

		expect(res.status).toBe(422);
		const body = (await res.json()) as { errors: Record<string, string[]> };
		expect(body.errors.slug?.[0]).toContain('No service class is registered');
	});

	it('lists registered and available slugs', async () => {
		const res = await asAdmin('/admin/retailers/available-slugs');
		const body = (await res.json()) as { registered: string[]; available: string[] };

		expect(body.registered).toContain('bestbuy');
		expect(body.registered).toContain('homedepot');
	});
});

describe('admin users', () => {
	it('paginates in the Laravel envelope and never returns a password hash', async () => {
		const res = await asAdmin('/admin/users');

		expect(res.status).toBe(200);
		const body = (await res.json()) as { users: Record<string, unknown> };

		expect(body.users).toHaveProperty('current_page');
		expect(body.users).toHaveProperty('last_page');
		expect(body.users).toHaveProperty('total');
		expect(Array.isArray(body.users.data)).toBe(true);

		for (const row of body.users.data as Record<string, unknown>[]) {
			expect(row).not.toHaveProperty('password');
		}
	});

	it('refuses to let an admin remove their own admin access', async () => {
		// Addressed by the id this file created, not "the first admin in the
		// list": other test files create admins too and run at the same time, so
		// the first one listed is not reliably the caller.
		const res = await asAdmin(`/admin/users/${adminId}`, {
			method: 'PATCH',
			body: JSON.stringify({ is_admin: false }),
		});

		expect(res.status).toBe(422);
		const body = (await res.json()) as { errors: Record<string, string[]> };
		expect(body.errors.is_admin).toEqual(['You cannot remove your own admin access.']);
	});

	it('can promote another user', async () => {
		const res = await asAdmin(`/admin/users/${otherUserId}`, {
			method: 'PATCH',
			body: JSON.stringify({ is_admin: true }),
		});

		expect(res.status).toBe(200);
		expect(((await res.json()) as { user: { is_admin: boolean } }).user.is_admin).toBe(true);
	});
});
