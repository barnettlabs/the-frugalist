import { and, asc, desc, eq, ilike, ne, or, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { db } from '../db/client.js';
import { announcements, bugReports, retailers, users } from '../db/schema.js';
import { serializeRow, serializeRows } from '../db/serialize.js';
import { currentUser, protect, requireAdmin } from '../http/auth-middleware.js';
import { HttpError } from '../http/errors.js';
import { parseId } from '../http/ownership.js';
import { pageFromQuery, paginate } from '../http/paginate.js';
import { queryParam } from '../http/query.js';
import type { ById } from '../http/types.js';
import { validate, validated } from '../http/validate.js';
import { availableRetailerSlugs } from '../services/retailers/factory.js';

/**
 * Admin surface. Ports the controllers under App\Http\Controllers\Admin.
 *
 * Every route is behind requireAdmin, mirroring the `admin` middleware group -
 * applied once to the router rather than per-handler, so a new route cannot be
 * added unprotected by omission.
 *
 * Responses keep their singular/plural envelopes ({ retailer } vs
 * { retailers }) and the paginator shape, because the admin UI types against
 * them.
 */

export const adminRoutes: FastifyPluginAsync = async (app) => {
	protect(app, requireAdmin);

	// ---------------------------------------------------------------- retailers

	/**
	 * The retailer columns the admin UI needs and the public endpoint must not
	 * expose. The Laravel model kept these in $hidden and the admin controller
	 * called makeVisible() - so the public /retailers route hides the API key while
	 * this one shows it. Selecting explicitly makes that boundary visible rather
	 * than depending on a model-level default.
	 */
	const retailerAdminColumns = {
		id: retailers.id,
		name: retailers.name,
		slug: retailers.slug,
		logo_url: retailers.logoUrl,
		is_active: retailers.isActive,
		coming_soon: retailers.comingSoon,
		api_base_url: retailers.apiBaseUrl,
		api_key: retailers.apiKey,
		api_config: retailers.apiConfig,
		rate_limit_per_hour: retailers.rateLimitPerHour,
		created_at: retailers.createdAt,
		updated_at: retailers.updatedAt,
	};

	const retailerStoreSchema = z.object({
		name: z
			.string({ message: 'The name field is required.' })
			.min(1, 'The name field is required.')
			.max(255, 'The name field must not be greater than 255 characters.'),
		slug: z
			.string({ message: 'The slug field is required.' })
			.min(1, 'The slug field is required.')
			.max(255, 'The slug field must not be greater than 255 characters.')
			.regex(/^[A-Za-z0-9_-]+$/, 'The slug field must only contain letters, numbers, dashes and underscores.')
			.refine((v) => availableRetailerSlugs().includes(v), {
				// Message preserved verbatim - the admin UI shows it, and it tells the
				// operator exactly what to do next.
				message:
					'No service class is registered for that slug. Add it to RetailerServiceFactory first.',
			}),
		logo_url: z.union([z.string().max(1000), z.null()]).optional(),
		api_base_url: z
			.string({ message: 'The api base url field is required.' })
			.min(1, 'The api base url field is required.')
			.max(1000, 'The api base url field must not be greater than 1000 characters.'),
		api_key: z.union([z.string().max(1000), z.null()]).optional(),
		api_config: z.union([z.record(z.string(), z.unknown()), z.null()]).optional(),
		is_active: z.boolean().optional(),
		coming_soon: z.boolean().optional(),
		rate_limit_per_hour: z.number().int().min(0).optional(),
	});

	const retailerUpdateSchema = retailerStoreSchema.partial();

	app.get('/retailers/available-slugs', async (request, reply) => {
		const registered = availableRetailerSlugs();
		const taken = (await db().select({ slug: retailers.slug }).from(retailers)).map((r) => r.slug);

		return reply.send({
			registered,
			available: registered.filter((slug) => !taken.includes(slug)),
		});
	});

	app.get('/retailers', async (request, reply) => {
		const rows = await db()
			.select(retailerAdminColumns)
			.from(retailers)
			.orderBy(asc(retailers.name));

		return reply.send({ retailers: serializeRows(rows) });
	});

	app.get<ById>('/retailers/:id', async (request, reply) => {
		const [row] = await db()
			.select(retailerAdminColumns)
			.from(retailers)
			.where(eq(retailers.id, parseId(request.params.id)))
			.limit(1);

		if (!row) throw HttpError.notFound();

		return reply.send({ retailer: serializeRow(row) });
	});

	app.post('/retailers', { preHandler: validate('json', retailerStoreSchema) }, async (request, reply) => {
		const data = validated<z.infer<typeof retailerStoreSchema>>(request, 'json');

		await assertRetailerUnique(retailers.name, data.name, 'name', null);
		await assertRetailerUnique(retailers.slug, data.slug, 'slug', null);

		const now = new Date();

		const [created] = await db()
			.insert(retailers)
			.values({
				name: data.name,
				slug: data.slug,
				logoUrl: data.logo_url ?? null,
				apiBaseUrl: data.api_base_url,
				apiKey: data.api_key ?? null,
				apiConfig: data.api_config ?? null,
				isActive: data.is_active ?? true,
				comingSoon: data.coming_soon ?? false,
				rateLimitPerHour: data.rate_limit_per_hour ?? 100,
				createdAt: now,
				updatedAt: now,
			} as typeof retailers.$inferInsert)
			.returning(retailerAdminColumns);

		return reply.code(201).send({ retailer: serializeRow(created!) });
	});

	app.put<ById>('/retailers/:id', { preHandler: validate('json', retailerUpdateSchema) }, async (request, reply) => {
		const id = parseId(request.params.id);
		const data = validated<z.infer<typeof retailerUpdateSchema>>(request, 'json');

		if (data.name !== undefined) await assertRetailerUnique(retailers.name, data.name, 'name', id);
		if (data.slug !== undefined) await assertRetailerUnique(retailers.slug, data.slug, 'slug', id);

		const patch: Record<string, unknown> = { updatedAt: new Date() };
		const map: Record<string, string> = {
			name: 'name',
			slug: 'slug',
			logo_url: 'logoUrl',
			api_base_url: 'apiBaseUrl',
			api_key: 'apiKey',
			api_config: 'apiConfig',
			is_active: 'isActive',
			coming_soon: 'comingSoon',
			rate_limit_per_hour: 'rateLimitPerHour',
		};

		for (const [key, column] of Object.entries(map)) {
			const value = (data as Record<string, unknown>)[key];
			if (value !== undefined) patch[column] = value;
		}

		const [updated] = await db()
			.update(retailers)
			.set(patch)
			.where(eq(retailers.id, id))
			.returning(retailerAdminColumns);

		if (!updated) throw HttpError.notFound();

		return reply.send({ retailer: serializeRow(updated) });
	});

	app.delete<ById>('/retailers/:id', async (request, reply) => {
		const id = parseId(request.params.id);
		const deleted = await db().delete(retailers).where(eq(retailers.id, id)).returning({ id: retailers.id });

		if (deleted.length === 0) throw HttpError.notFound();

		return reply.send({ message: 'Retailer deleted.' });
	});

	async function assertRetailerUnique(
		column: PgColumn,
		value: string,
		field: string,
		ignoreId: number | null,
	): Promise<void> {
		const conditions: SQL[] = [eq(column, value)];
		if (ignoreId !== null) conditions.push(ne(retailers.id, ignoreId));

		const [clash] = await db()
			.select({ id: retailers.id })
			.from(retailers)
			.where(and(...conditions))
			.limit(1);

		if (clash) throw HttpError.field(field, `The ${field} has already been taken.`);
	}

	// ------------------------------------------------------------ announcements

	const announcementSchema = z.object({
		title: z.union([z.string().max(255), z.null()]).optional(),
		message: z.union([z.string().max(5000), z.null()]).optional(),
	});

	app.get('/announcements', async (request, reply) => {
		const rows = await db()
			.select()
			.from(announcements)
			.orderBy(desc(announcements.createdAt), desc(announcements.id));

		return reply.send({ announcements: serializeRows(rows) });
	});

	app.get<ById>('/announcements/:id', async (request, reply) => {
		const [row] = await db()
			.select()
			.from(announcements)
			.where(eq(announcements.id, parseId(request.params.id)))
			.limit(1);

		if (!row) throw HttpError.notFound();

		return reply.send({ announcement: serializeRow(row) });
	});

	app.post('/announcements', { preHandler: validate('json', announcementSchema) }, async (request, reply) => {
		const data = validated<z.infer<typeof announcementSchema>>(request, 'json');
		const now = new Date();

		const [created] = await db()
			.insert(announcements)
			.values({
				title: data.title ?? null,
				message: data.message ?? null,
				createdAt: now,
				updatedAt: now,
			} as typeof announcements.$inferInsert)
			.returning();

		return reply.code(201).send({ announcement: serializeRow(created!) });
	});

	app.put<ById>('/announcements/:id', { preHandler: validate('json', announcementSchema) }, async (request, reply) => {
		const data = validated<z.infer<typeof announcementSchema>>(request, 'json');
		const patch: Record<string, unknown> = { updatedAt: new Date() };

		if (data.title !== undefined) patch.title = data.title;
		if (data.message !== undefined) patch.message = data.message;

		const [updated] = await db()
			.update(announcements)
			.set(patch)
			.where(eq(announcements.id, parseId(request.params.id)))
			.returning();

		if (!updated) throw HttpError.notFound();

		return reply.send({ announcement: serializeRow(updated) });
	});

	app.delete<ById>('/announcements/:id', async (request, reply) => {
		const deleted = await db()
			.delete(announcements)
			.where(eq(announcements.id, parseId(request.params.id)))
			.returning({ id: announcements.id });

		if (deleted.length === 0) throw HttpError.notFound();

		return reply.send({ message: 'Announcement deleted.' });
	});

	// -------------------------------------------------------------------- users

	const userUpdateSchema = z.object({
		is_admin: z.boolean().optional(),
		first_name: z.string().max(255).optional(),
		last_name: z.string().max(255).optional(),
		email: z.string().email('The email field must be a valid email address.').max(255).optional(),
	});

	app.get('/users', async (request, reply) => {
		const search = queryParam(request, 'search');

		const where = search
			? or(
					ilike(users.email, `%${search}%`),
					ilike(users.firstName, `%${search}%`),
					ilike(users.lastName, `%${search}%`),
				)
			: undefined;

		const page = await paginate({
			table: users,
			where,
			orderBy: [desc(users.createdAt), desc(users.id)],
			page: pageFromQuery(queryParam(request, 'page')),
			// The password hash must never reach the admin UI.
			columns: {
				id: users.id,
				email: users.email,
				first_name: users.firstName,
				last_name: users.lastName,
				username: users.username,
				is_admin: users.isAdmin,
				email_verified_at: users.emailVerifiedAt,
				phone_number: users.phoneNumber,
				phone_verified_at: users.phoneVerifiedAt,
				created_at: users.createdAt,
				updated_at: users.updatedAt,
			},
		});

		return reply.send({ users: { ...page, data: serializeRows(page.data) } });
	});

	app.get<ById>('/users/:id', async (request, reply) => {
		const [row] = await db()
			.select({
				id: users.id,
				email: users.email,
				first_name: users.firstName,
				last_name: users.lastName,
				username: users.username,
				is_admin: users.isAdmin,
				email_verified_at: users.emailVerifiedAt,
				phone_number: users.phoneNumber,
				phone_verified_at: users.phoneVerifiedAt,
				created_at: users.createdAt,
				updated_at: users.updatedAt,
			})
			.from(users)
			.where(eq(users.id, parseId(request.params.id)))
			.limit(1);

		if (!row) throw HttpError.notFound();

		return reply.send({ user: serializeRow(row) });
	});

	app.patch<ById>('/users/:id', { preHandler: validate('json', userUpdateSchema) }, async (request, reply) => {
		const actor = currentUser(request);
		const id = parseId(request.params.id);
		const data = validated<z.infer<typeof userUpdateSchema>>(request, 'json');

		/*
		 * An admin cannot demote themselves.
		 *
		 * Preserved from the original, and worth keeping: with a small number of
		 * admins, self-demotion can leave nobody able to administer the system.
		 * Returns 422 rather than 403 because the message belongs to the is_admin
		 * field in the form.
		 */
		if (data.is_admin === false && id === actor.id) {
			throw HttpError.validation(
				{ is_admin: ['You cannot remove your own admin access.'] },
				'You cannot remove your own admin access.',
			);
		}

		if (data.email !== undefined) {
			const [clash] = await db()
				.select({ id: users.id })
				.from(users)
				.where(and(eq(users.email, data.email), ne(users.id, id)))
				.limit(1);

			if (clash) throw HttpError.field('email', 'The email has already been taken.');
		}

		const patch: Record<string, unknown> = { updatedAt: new Date() };
		if (data.is_admin !== undefined) patch.isAdmin = data.is_admin;
		if (data.first_name !== undefined) patch.firstName = data.first_name;
		if (data.last_name !== undefined) patch.lastName = data.last_name;
		if (data.email !== undefined) patch.email = data.email;

		const [updated] = await db()
			.update(users)
			.set(patch)
			.where(eq(users.id, id))
			.returning({
				id: users.id,
				email: users.email,
				first_name: users.firstName,
				last_name: users.lastName,
				username: users.username,
				is_admin: users.isAdmin,
				created_at: users.createdAt,
				updated_at: users.updatedAt,
			});

		if (!updated) throw HttpError.notFound();

		return reply.send({ user: serializeRow(updated) });
	});

	// -------------------------------------------------------------- bug reports

	const BUG_STATUSES = ['new', 'in_progress', 'resolved', 'closed'] as const;

	const bugReportUpdateSchema = z.object({
		status: z.enum(BUG_STATUSES, { message: 'The selected status is invalid.' }),
	});

	app.get('/bug-reports', async (request, reply) => {
		const status = queryParam(request, 'status');

		const page = await paginate({
			table: bugReports,
			where: status ? eq(bugReports.status, status) : undefined,
			orderBy: [desc(bugReports.createdAt), desc(bugReports.id)],
			page: pageFromQuery(queryParam(request, 'page')),
		});

		// The original eager-loaded user:id,email,first_name,last_name. Attached per
		// row rather than joined, so the paginator count stays correct.
		const reporterIds = [...new Set(page.data.map((r) => (r as { userId?: number }).userId).filter(Boolean))];

		const reporters = reporterIds.length
			? await db()
					.select({
						id: users.id,
						email: users.email,
						first_name: users.firstName,
						last_name: users.lastName,
					})
					.from(users)
			: [];

		const byId = new Map(reporters.map((u) => [Number(u.id), u]));

		return reply.send({
			bug_reports: {
				...page,
				data: page.data.map((row) => {
					const userId = (row as { userId?: number }).userId;
					return {
						...serializeRow(row),
						user: userId ? (serializeRow(byId.get(Number(userId)) ?? {}) ?? null) : null,
					};
				}),
			},
		});
	});

	app.get<ById>('/bug-reports/:id', async (request, reply) => {
		const [row] = await db()
			.select()
			.from(bugReports)
			.where(eq(bugReports.id, parseId(request.params.id)))
			.limit(1);

		if (!row) throw HttpError.notFound();

		return reply.send({ bug_report: serializeRow(row) });
	});

	app.put<ById>('/bug-reports/:id', { preHandler: validate('json', bugReportUpdateSchema) }, async (request, reply) => {
		const data = validated<z.infer<typeof bugReportUpdateSchema>>(request, 'json');

		const [updated] = await db()
			.update(bugReports)
			.set({ status: data.status, updatedAt: new Date() })
			.where(eq(bugReports.id, parseId(request.params.id)))
			.returning();

		if (!updated) throw HttpError.notFound();

		return reply.send({ bug_report: serializeRow(updated) });
	});

	app.delete<ById>('/bug-reports/:id', async (request, reply) => {
		const deleted = await db()
			.delete(bugReports)
			.where(eq(bugReports.id, parseId(request.params.id)))
			.returning({ id: bugReports.id });

		if (deleted.length === 0) throw HttpError.notFound();

		return reply.send({ message: 'Bug report deleted.' });
	});
};
