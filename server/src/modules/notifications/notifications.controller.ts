import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { and, desc, eq, isNull } from 'drizzle-orm';

import { CurrentUser } from '../../common/auth/access.js';
import type { AuthUser } from '../../common/auth/session.js';
import { db } from '../../db/client.js';
import { notifications } from '../../db/schema.js';
import { serializeRow, serializeRows } from '../../db/serialize.js';
import { findOwned, parseId } from '../../http/ownership.js';

/** Port of App\Http\Controllers\NotificationController. */
@Controller('notifications')
export class NotificationsController {
	@Get()
	async list(@CurrentUser() user: AuthUser) {
		const rows = await db()
			.select()
			.from(notifications)
			.where(eq(notifications.userId, user.id))
			.orderBy(desc(notifications.createdAt), desc(notifications.id));

		return serializeRows(rows);
	}

	/**
	 * "read-all" is not parsed as an id.
	 *
	 * In Laravel and in Hono that depended on declaring this route before the
	 * /:id ones. Here it does not: POST /notifications/read-all and
	 * POST /notifications/:id/read differ in shape, and Fastify prefers a static
	 * segment over a parameter in any case. The test for it stays.
	 */
	@Post('read-all')
	@HttpCode(200)
	async readAll(@CurrentUser() user: AuthUser) {
		await db()
			.update(notifications)
			.set({ readAt: new Date(), updatedAt: new Date() })
			.where(and(eq(notifications.userId, user.id), isNull(notifications.readAt)));

		return { message: 'All notifications marked as read.' };
	}

	@Get(':id')
	async show(@CurrentUser() user: AuthUser, @Param('id') id: string) {
		return serializeRow(await this.load(id, user));
	}

	@Post(':id/read')
	@HttpCode(200)
	async read(@CurrentUser() user: AuthUser, @Param('id') id: string) {
		const row = await this.load(id, user);

		// markAsRead() was idempotent - it set read_at unconditionally - so a second
		// call refreshes the timestamp rather than erroring.
		const [updated] = await db()
			.update(notifications)
			.set({ readAt: new Date(), updatedAt: new Date() })
			.where(eq(notifications.id, row.id))
			.returning();

		return serializeRow(updated!);
	}

	private load(id: string, user: AuthUser) {
		return findOwned(notifications, {
			id: parseId(id),
			user,
			idColumn: notifications.id,
			userIdColumn: notifications.userId,
			onForeign: 'forbidden',
		});
	}
}
