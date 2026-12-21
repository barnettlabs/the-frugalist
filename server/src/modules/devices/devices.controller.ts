import { Body, Controller, Delete, Get, Inject, Param, Post, Put, Res } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';

import { CurrentUser } from '../../common/auth/access.js';
import type { AuthUser } from '../../common/auth/session.js';
import { DATABASE, type Database } from '../../common/database.module.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { userDevices } from '../../db/schema.js';
import { serializeRow, serializeRows } from '../../db/serialize.js';
import { findOwned, parseId } from '../../http/ownership.js';
// Imported rather than copied while the Hono routes still exist - see the note
// in calculators.controller.ts.
import { registerSchema, updateSchema } from '../../routes/devices.js';

/**
 * Push-notification device registry.
 *
 * Ports App\Http\Controllers\UserDeviceController. The registration path is
 * more interesting than it looks: push_token is globally unique, so the same
 * physical device can present a token that already belongs to a different user
 * - after a reinstall, or a handset changing hands. The original handled all
 * three cases and they are preserved, including the differing response
 * messages, which the mobile client displays.
 *
 * Note this endpoint deliberately *reassigns* ownership of an existing token
 * row. That is correct here and not the mass-assignment problem the sheets had:
 * ownership comes from the session, and the token is proof the caller holds the
 * device.
 *
 * No access decorator: signed-in users only, which is the default.
 */
@Controller('devices')
export class DevicesController {
	constructor(@Inject(DATABASE) private readonly db: Database) {}

	@Get()
	async list(@CurrentUser() user: AuthUser) {
		const rows = await this.db
			.select()
			.from(userDevices)
			.where(eq(userDevices.userId, user.id))
			.orderBy(desc(userDevices.lastUsedAt));

		// Wrapped in { devices }, unlike the sheet endpoints which return a bare
		// array. Inconsistent, but it is what the client reads.
		return { devices: serializeRows(rows) };
	}

	@Post()
	async register(
		@CurrentUser() user: AuthUser,
		@Body(new ZodValidationPipe(registerSchema)) data: z.infer<typeof registerSchema>,
		@Res({ passthrough: true }) reply: FastifyReply,
	) {
		const now = new Date();

		const [existing] = await this.db
			.select()
			.from(userDevices)
			.where(eq(userDevices.pushToken, data.push_token))
			.limit(1);

		if (existing) {
			const owned = Number(existing.userId) === user.id;

			const [updated] = await this.db
				.update(userDevices)
				.set({
					userId: user.id,
					deviceName: data.device_name ?? existing.deviceName,
					deviceType: data.device_type,
					isActive: true,
					lastUsedAt: now,
					updatedAt: now,
				})
				.where(eq(userDevices.id, existing.id))
				.returning();

			// 200 for a token that already had a row; the 201 below is only for a
			// new one.
			reply.code(200);

			return {
				device: serializeRow(updated!),
				// The original distinguished these two, and the client shows the text.
				message: owned ? 'Device updated successfully.' : 'Device registered successfully.',
			};
		}

		const [created] = await this.db
			.insert(userDevices)
			.values({
				userId: user.id,
				pushToken: data.push_token,
				deviceType: data.device_type,
				deviceName: data.device_name ?? null,
				isActive: true,
				lastUsedAt: now,
				createdAt: now,
				updatedAt: now,
			} as typeof userDevices.$inferInsert)
			.returning();

		return { device: serializeRow(created!), message: 'Device registered successfully.' };
	}

	@Put(':id')
	async update(
		@CurrentUser() user: AuthUser,
		@Param('id') id: string,
		@Body(new ZodValidationPipe(updateSchema)) data: z.infer<typeof updateSchema>,
	) {
		const existing = await this.findOwnedDevice(id, user);

		const patch: Record<string, unknown> = { updatedAt: new Date() };
		if (data.is_active !== undefined) patch.isActive = data.is_active;
		if (data.device_name !== undefined) patch.deviceName = data.device_name;

		const [updated] = await this.db
			.update(userDevices)
			.set(patch)
			.where(eq(userDevices.id, existing.id))
			.returning();

		return { device: serializeRow(updated!), message: 'Device updated successfully.' };
	}

	@Delete(':id')
	async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
		const existing = await this.findOwnedDevice(id, user);

		await this.db.delete(userDevices).where(eq(userDevices.id, existing.id));

		return { message: 'Device removed successfully.' };
	}

	private findOwnedDevice(id: string, user: AuthUser) {
		return findOwned(userDevices, {
			id: parseId(id),
			user,
			idColumn: userDevices.id,
			userIdColumn: userDevices.userId,
			onForeign: 'forbidden',
		});
	}
}
