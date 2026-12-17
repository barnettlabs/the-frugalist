import { and, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';

import { db } from '../db/client.js';
import { notifications } from '../db/schema.js';
import { serializeRow, serializeRows } from '../db/serialize.js';
import { currentUser, protect } from '../http/auth-middleware.js';
import { findOwned, parseId } from '../http/ownership.js';
import type { ById } from '../http/types.js';

/** Port of App\Http\Controllers\NotificationController. */

export const notificationRoutes: FastifyPluginAsync = async (app) => {
	protect(app);

	app.get('/', async (request, reply) => {
		const user = currentUser(request);

		const rows = await db()
			.select()
			.from(notifications)
			.where(eq(notifications.userId, user.id))
			.orderBy(desc(notifications.createdAt), desc(notifications.id));

		return reply.send(serializeRows(rows));
	});

	// "read-all" is not at risk of being parsed as an id: Fastify matches a
	// static segment before a parametric one, whatever order they are declared in.
	app.post('/read-all', async (request, reply) => {
		const user = currentUser(request);

		await db()
			.update(notifications)
			.set({ readAt: new Date(), updatedAt: new Date() })
			.where(and(eq(notifications.userId, user.id), isNull(notifications.readAt)));

		return reply.send({ message: 'All notifications marked as read.' });
	});

	app.get<ById>('/:id', async (request, reply) => {
		const row = await findOwned(notifications, {
			id: parseId(request.params.id),
			user: currentUser(request),
			idColumn: notifications.id,
			userIdColumn: notifications.userId,
			onForeign: 'forbidden',
		});

		return reply.send(serializeRow(row));
	});

	app.post<ById>('/:id/read', async (request, reply) => {
		const row = await findOwned(notifications, {
			id: parseId(request.params.id),
			user: currentUser(request),
			idColumn: notifications.id,
			userIdColumn: notifications.userId,
			onForeign: 'forbidden',
		});

		// markAsRead() was idempotent - it set read_at unconditionally - so a second
		// call refreshes the timestamp rather than erroring.
		const [updated] = await db()
			.update(notifications)
			.set({ readAt: new Date(), updatedAt: new Date() })
			.where(eq(notifications.id, row.id))
			.returning();

		return reply.send(serializeRow(updated!));
	});
};
