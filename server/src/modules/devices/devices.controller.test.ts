import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '../../db/client.js';
import { userDevices } from '../../db/schema.js';
import { createLegacyUser, signIn } from '../../test/factories.js';
import { createTestApp } from '../../test/nest.js';

/**
 * The devices endpoints on the NestJS app.
 *
 * The first describe block is the `devices` block of routes/api-surface.test.ts,
 * unchanged, pointed at the Nest app. The rest covers what that block left to
 * other files or did not cover: the access rules, and ownership across users.
 */

const app = await createTestApp();

let token = '';
let otherToken = '';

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
const asOther = (path: string, init?: RequestInit) => authed(path, otherToken, init);

beforeAll(async () => {
	token = await signIn(app, await createLegacyUser());
	otherToken = await signIn(app, await createLegacyUser());
});

afterAll(() => app.close());

describe('devices', () => {
	const pushToken = `ExponentPushToken[${Math.random().toString(36).slice(2, 12)}]`;

	it('registers a device and wraps it in { device }', async () => {
		const res = await asUser('/devices', {
			method: 'POST',
			body: JSON.stringify({ push_token: pushToken, device_type: 'ios', device_name: 'Phone' }),
		});

		expect(res.status, await res.clone().text()).toBe(201);
		const body = (await res.json()) as { device: Record<string, unknown>; message: string };

		expect(body.device.push_token).toBe(pushToken);
		expect(body.message).toBe('Device registered successfully.');
	});

	it('updates rather than duplicating a token the caller already owns', async () => {
		const res = await asUser('/devices', {
			method: 'POST',
			body: JSON.stringify({ push_token: pushToken, device_type: 'android' }),
		});

		expect(res.status).toBe(200);
		const body = (await res.json()) as { device: Record<string, unknown>; message: string };

		expect(body.device.device_type).toBe('android');
		// Distinct from the registration message; the client shows it.
		expect(body.message).toBe('Device updated successfully.');
	});

	it('rejects an invalid device type', async () => {
		const res = await asUser('/devices', {
			method: 'POST',
			body: JSON.stringify({ push_token: 'ExponentPushToken[x]', device_type: 'blackberry' }),
		});

		expect(res.status).toBe(422);
	});

	it('lists devices wrapped in { devices }', async () => {
		const res = await asUser('/devices');
		const body = (await res.json()) as { devices: unknown[] };

		expect(Array.isArray(body.devices)).toBe(true);
	});
});

describe('device ownership', () => {
	const pushToken = `ExponentPushToken[${Math.random().toString(36).slice(2, 12)}]`;
	let deviceId = 0;

	beforeAll(async () => {
		const res = await asUser('/devices', {
			method: 'POST',
			body: JSON.stringify({ push_token: pushToken, device_type: 'ios' }),
		});

		deviceId = Number(((await res.json()) as { device: { id: number } }).device.id);
	});

	it("does not list another user's device", async () => {
		const body = (await (await asOther('/devices')).json()) as { devices: { id: number }[] };

		expect(body.devices.map((d) => Number(d.id))).not.toContain(deviceId);
	});

	it("refuses to update or remove another user's device", async () => {
		const update = await asOther(`/devices/${deviceId}`, {
			method: 'PUT',
			body: JSON.stringify({ is_active: false }),
		});
		const remove = await asOther(`/devices/${deviceId}`, { method: 'DELETE' });

		expect(update.status).toBe(403);
		expect(remove.status).toBe(403);

		const [row] = await db().select().from(userDevices).where(eq(userDevices.id, deviceId));
		expect(row?.isActive).toBe(true);
	});

	it('answers 404 for an id that does not exist or is not a number', async () => {
		expect((await asUser('/devices/999999999', { method: 'DELETE' })).status).toBe(404);
		expect((await asUser('/devices/abc', { method: 'DELETE' })).status).toBe(404);
	});

	it('updates and then removes a device the caller owns', async () => {
		const update = await asUser(`/devices/${deviceId}`, {
			method: 'PUT',
			body: JSON.stringify({ is_active: false, device_name: 'Old phone' }),
		});

		expect(update.status).toBe(200);
		expect(await update.json()).toMatchObject({
			device: { is_active: false, device_name: 'Old phone' },
			message: 'Device updated successfully.',
		});

		const remove = await asUser(`/devices/${deviceId}`, { method: 'DELETE' });

		expect(remove.status).toBe(200);
		expect(await remove.json()).toEqual({ message: 'Device removed successfully.' });
	});

	it('hands a token that belonged to someone else to the caller who now presents it', async () => {
		const handedOver = `ExponentPushToken[${Math.random().toString(36).slice(2, 12)}]`;
		const body = JSON.stringify({ push_token: handedOver, device_type: 'ios' });

		await asUser('/devices', { method: 'POST', body });
		const res = await asOther('/devices', { method: 'POST', body });

		expect(res.status).toBe(200);
		// "registered", not "updated": it is new to this user.
		expect(((await res.json()) as { message: string }).message).toBe('Device registered successfully.');

		const mine = (await (await asUser('/devices')).json()) as { devices: { push_token: string }[] };
		expect(mine.devices.map((d) => d.push_token)).not.toContain(handedOver);
	});
});
