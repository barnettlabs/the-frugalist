import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '../../db/client.js';
import { users } from '../../db/schema.js';
import { createLegacyUser, createPlainUser, signIn } from '../../test/factories.js';
import { createTestApp } from '../../test/nest.js';

/**
 * The `profile` block of routes/api-surface.test.ts, unchanged, pointed at the
 * NestJS app. The setup above it is that file's too.
 */

const app = await createTestApp();

afterAll(() => app.close());

let token = '';
let adminToken = '';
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
	adminToken = await signIn(app, admin);

	otherUserId = (await createPlainUser()).id;
});

describe('profile', () => {
	it('returns only the six whitelisted fields', async () => {
		const res = await asUser('/profile');

		expect(res.status).toBe(200);
		const body = (await res.json()) as Record<string, unknown>;

		// Never the password hash, is_admin, or the verification timestamps.
		expect(Object.keys(body).sort()).toEqual([
			'avatar_url',
			'email',
			'first_name',
			'last_name',
			'username',
			'website',
		]);
	});

	it('requires an email on update', async () => {
		const res = await asUser('/profile', {
			method: 'PUT',
			body: JSON.stringify({ first_name: 'No email' }),
		});

		expect(res.status).toBe(422);
		const body = (await res.json()) as { errors: Record<string, string[]> };
		expect(body.errors.email).toBeTruthy();
	});

	it('rejects an email already taken by another user', async () => {
		const [other] = await db()
			.select({ email: users.email })
			.from(users)
			.where(eq(users.id, otherUserId));

		const res = await asUser('/profile', {
			method: 'PUT',
			body: JSON.stringify({ email: other!.email }),
		});

		expect(res.status).toBe(422);
		const body = (await res.json()) as { errors: Record<string, string[]> };
		expect(body.errors.email).toEqual(['The email has already been taken.']);
	});

	it('requires the current password to change the email', async () => {
		const res = await asUser('/profile', {
			method: 'PUT',
			body: JSON.stringify({ email: `takeover-${Math.random().toString(36).slice(2, 10)}@example.com` }),
		});

		expect(res.status).toBe(422);
		const body = (await res.json()) as { errors: Record<string, string[]> };
		expect(body.errors.current_password).toEqual(['The current password field is required.']);
	});

	it('rejects an email change with the wrong password', async () => {
		const res = await asUser('/profile', {
			method: 'PUT',
			body: JSON.stringify({
				email: `takeover-${Math.random().toString(36).slice(2, 10)}@example.com`,
				current_password: 'not-my-password',
			}),
		});

		expect(res.status).toBe(422);
		const body = (await res.json()) as { errors: Record<string, string[]> };
		expect(body.errors.current_password).toEqual(['The provided password is incorrect.']);
	});

	it('does not ask for a password when the email is unchanged', async () => {
		const [me] = await db().select({ email: users.email }).from(users).where(eq(users.id, userId));

		const res = await asUser('/profile', {
			method: 'PUT',
			body: JSON.stringify({ email: me!.email, first_name: 'Renamed' }),
		});

		expect(res.status).toBe(200);
	});

	it('clears verification when the email actually changes', async () => {
		const fresh = `changed-${Math.random().toString(36).slice(2, 10)}@example.com`;

		await db()
			.update(users)
			.set({ emailVerifiedAt: new Date(), emailVerified: true })
			.where(eq(users.id, userId));

		const res = await asUser('/profile', {
			method: 'PUT',
			body: JSON.stringify({ email: fresh, current_password: userPassword }),
		});

		expect(res.status).toBe(200);

		const [row] = await db()
			.select({ verifiedAt: users.emailVerifiedAt })
			.from(users)
			.where(eq(users.id, userId));

		expect(row!.verifiedAt).toBeNull();
	});

	it('keeps verification when the email is resubmitted unchanged', async () => {
		const [before] = await db()
			.select({ email: users.email })
			.from(users)
			.where(eq(users.id, userId));

		await db()
			.update(users)
			.set({ emailVerifiedAt: new Date(), emailVerified: true })
			.where(eq(users.id, userId));

		await asUser('/profile', {
			method: 'PUT',
			body: JSON.stringify({ email: before!.email, first_name: 'Same email' }),
		});

		const [row] = await db()
			.select({ verifiedAt: users.emailVerifiedAt })
			.from(users)
			.where(eq(users.id, userId));

		// Re-submitting the same address must not silently unverify the account.
		expect(row!.verifiedAt).not.toBeNull();
	});
});
