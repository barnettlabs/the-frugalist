import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '../../db/client.js';
import { announcements, notifications, retailers, users } from '../../db/schema.js';
import { createLegacyUser, createPlainUser, signIn } from '../../test/factories.js';
import { createTestApp } from '../../test/nest.js';

/**
 * The `notifications` block of routes/api-surface.test.ts, unchanged, pointed at
 * the NestJS app. The setup above is that file's too.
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

describe('notifications', () => {
	let mine = 0;
	let theirs = 0;

	beforeAll(async () => {
		const now = new Date();

		const [a] = await db()
			.insert(notifications)
			.values({ userId, title: 'Mine', message: 'x', createdAt: now, updatedAt: now } as never)
			.returning();
		mine = Number(a!.id);

		const [b] = await db()
			.insert(notifications)
			.values({
				userId: otherUserId,
				title: 'Theirs',
				message: 'x',
				createdAt: now,
				updatedAt: now,
			} as never)
			.returning();
		theirs = Number(b!.id);
	});

	it('lists only the current user notifications', async () => {
		const res = await asUser('/notifications');
		const rows = (await res.json()) as { id: number }[];

		expect(rows.map((r) => r.id)).toContain(mine);
		expect(rows.map((r) => r.id)).not.toContain(theirs);
	});

	it('does not leak another user notification', async () => {
		expect((await asUser(`/notifications/${theirs}`)).status).toBe(403);
	});

	it('marks one as read', async () => {
		const res = await asUser(`/notifications/${mine}/read`, { method: 'POST' });

		expect(res.status).toBe(200);
		expect(((await res.json()) as { read_at: string | null }).read_at).not.toBeNull();
	});

	it('resolves read-all as a literal path, not an id', async () => {
		// Registration order matters: /read-all must be matched before /:id.
		const res = await asUser('/notifications/read-all', { method: 'POST' });

		expect(res.status).toBe(200);
		expect((await res.json()) as { message: string }).toEqual({
			message: 'All notifications marked as read.',
		});
	});
});
