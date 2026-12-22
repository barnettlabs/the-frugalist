import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '../../db/client.js';
import { announcements, notifications, retailers, users } from '../../db/schema.js';
import { createLegacyUser, createPlainUser, signIn } from '../../test/factories.js';
import { createTestApp } from '../../test/nest.js';

/**
 * The `public endpoints` and `dashboard` blocks of routes/api-surface.test.ts, unchanged, pointed at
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

describe('public endpoints', () => {
	it('serves announcements without authentication', async () => {
		const now = new Date();
		await db()
			.insert(announcements)
			.values({ title: 'Public', message: 'Hello', createdAt: now, updatedAt: now } as never);

		const res = await app.request('/announcements');

		expect(res.status).toBe(200);
		expect(Array.isArray(await res.json())).toBe(true);
	});

	it('serves retailers wrapped in { retailers } without authentication', async () => {
		const res = await app.request('/retailers');

		expect(res.status).toBe(200);
		expect(Array.isArray(((await res.json()) as { retailers: unknown[] }).retailers)).toBe(true);
	});

	it('accepts an anonymous bug report', async () => {
		const res = await app.request('/bug-reports', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				subject: 'Anonymous',
				description: 'Something broke',
				page_url: '/estimates',
			}),
		});

		expect(res.status, await res.clone().text()).toBe(201);
		const body = (await res.json()) as { bug_report: { user_id: number | null } };
		expect(body.bug_report.user_id).toBeNull();
	});

	it('attributes a bug report to the signed-in user', async () => {
		const res = await asUser('/bug-reports', {
			method: 'POST',
			body: JSON.stringify({ subject: 'Signed in', description: 'x', page_url: '/watch' }),
		});

		const body = (await res.json()) as { bug_report: { user_id: number | null } };
		expect(body.bug_report.user_id).toBe(userId);
	});

	it('rejects a bug report missing required fields', async () => {
		const res = await app.request('/bug-reports', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ subject: 'Only a subject' }),
		});

		expect(res.status).toBe(422);
		const body = (await res.json()) as { errors: Record<string, string[]> };
		expect(Object.keys(body.errors).sort()).toEqual(['description', 'page_url']);
	});
});

describe('dashboard', () => {
	it('returns counts and recent records in the expected shape', async () => {
		const res = await asUser('/dashboard/stats');

		expect(res.status).toBe(200);
		const body = (await res.json()) as Record<string, unknown>;

		expect(Object.keys(body).sort()).toEqual([
			'finance_sheets_count',
			'lease_sheets_count',
			'mortgage_sheets_count',
			'recent_finance_sheets',
			'recent_lease_sheets',
			'recent_mortgage_sheets',
			'recent_tracked_products',
			'tracked_products_count',
		]);
		expect(typeof body.finance_sheets_count).toBe('number');
	});

	it('caps the recent lists at three', async () => {
		for (let i = 0; i < 5; i++) {
			await asUser('/vehicle-finance-sheets', {
				method: 'POST',
				body: JSON.stringify({ sheet_name: `Sheet ${i}` }),
			});
		}

		const body = (await (await asUser('/dashboard/stats')).json()) as {
			finance_sheets_count: number;
			recent_finance_sheets: unknown[];
		};

		expect(body.finance_sheets_count).toBeGreaterThanOrEqual(5);
		expect(body.recent_finance_sheets).toHaveLength(3);
	});
});
