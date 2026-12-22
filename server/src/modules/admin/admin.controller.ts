import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { and, asc, desc, eq, ilike, ne, or } from 'drizzle-orm';

import { AdminOnly, CurrentUser } from '../../common/auth/access.js';
import type { AuthUser } from '../../common/auth/session.js';
import { queryParam } from '../../common/query.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { db } from '../../db/client.js';
import { announcements, bugReports, retailers, users } from '../../db/schema.js';
import { serializeRow, serializeRows } from '../../db/serialize.js';
import { HttpError } from '../../http/errors.js';
import { parseId } from '../../http/ownership.js';
import { pageFromQuery, paginate } from '../../http/paginate.js';
// Schemas, column lists and query helpers still live beside the Hono routes and
// are imported rather than copied - see the note in calculators.controller.ts.
import {
	announcementSchema,
	assertRetailerUnique,
	bugReportUpdateSchema,
	retailerAdminColumns,
	retailerStoreSchema,
	retailerUpdateSchema,
	userUpdateSchema,
} from '../../routes/admin.js';
import { availableRetailerSlugs } from '../../services/retailers/factory.js';

/**
 * Admin surface. Ports the controllers under App\Http\Controllers\Admin.
 *
 * Every route is admin-only, mirroring the `admin` middleware group - stated
 * once with @AdminOnly() on the controller rather than per handler, so a new
 * route cannot be added unprotected by omission.
 *
 * The handler bodies are the Hono handlers' bodies from routes/admin.ts,
 * statement for statement.
 *
 * Responses keep their singular/plural envelopes ({ retailer } vs
 * { retailers }) and the paginator shape, because the admin UI types against
 * them.
 */
@AdminOnly()
@Controller('admin')
export class AdminController {
	@Get('retailers/available-slugs')
	async getRetailersAvailableSlugs() {
		const registered = availableRetailerSlugs();
		const taken = (await db().select({ slug: retailers.slug }).from(retailers)).map((r) => r.slug);

		return {
			registered,
			available: registered.filter((slug) => !taken.includes(slug)),
		};
	}

	@Get('retailers')
	async getRetailers() {
		const rows = await db()
			.select(retailerAdminColumns)
			.from(retailers)
			.orderBy(asc(retailers.name));

		return { retailers: serializeRows(rows) };
	}

	@Get('retailers/:id')
	async getRetailersById(@Param() params: Record<string, string>) {
		const [row] = await db()
			.select(retailerAdminColumns)
			.from(retailers)
			.where(eq(retailers.id, parseId(params.id)))
			.limit(1);

		if (!row) throw HttpError.notFound();

		return { retailer: serializeRow(row) };
	}

	@Post('retailers')
	@HttpCode(200)
	async postRetailers(
		@Res({ passthrough: true }) reply: FastifyReply,
		@Body(new ZodValidationPipe(retailerStoreSchema)) data: z.infer<typeof retailerStoreSchema>,
	) {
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

		reply.code(201);
		return { retailer: serializeRow(created!) };
	}

	@Put('retailers/:id')
	async putRetailersById(
		@Param() params: Record<string, string>,
		@Body(new ZodValidationPipe(retailerUpdateSchema)) data: z.infer<typeof retailerUpdateSchema>,
	) {
		const id = parseId(params.id);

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

		return { retailer: serializeRow(updated) };
	}

	@Delete('retailers/:id')
	async deleteRetailersById(@Param() params: Record<string, string>) {
		const id = parseId(params.id);
		const deleted = await db().delete(retailers).where(eq(retailers.id, id)).returning({ id: retailers.id });

		if (deleted.length === 0) throw HttpError.notFound();

		return { message: 'Retailer deleted.' };
	}

	@Get('announcements')
	async getAnnouncements() {
		const rows = await db()
			.select()
			.from(announcements)
			.orderBy(desc(announcements.createdAt), desc(announcements.id));

		return { announcements: serializeRows(rows) };
	}

	@Get('announcements/:id')
	async getAnnouncementsById(@Param() params: Record<string, string>) {
		const [row] = await db()
			.select()
			.from(announcements)
			.where(eq(announcements.id, parseId(params.id)))
			.limit(1);

		if (!row) throw HttpError.notFound();

		return { announcement: serializeRow(row) };
	}

	@Post('announcements')
	@HttpCode(200)
	async postAnnouncements(
		@Res({ passthrough: true }) reply: FastifyReply,
		@Body(new ZodValidationPipe(announcementSchema)) data: z.infer<typeof announcementSchema>,
	) {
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

		reply.code(201);
		return { announcement: serializeRow(created!) };
	}

	@Put('announcements/:id')
	async putAnnouncementsById(
		@Param() params: Record<string, string>,
		@Body(new ZodValidationPipe(announcementSchema)) data: z.infer<typeof announcementSchema>,
	) {
		const patch: Record<string, unknown> = { updatedAt: new Date() };

		if (data.title !== undefined) patch.title = data.title;
		if (data.message !== undefined) patch.message = data.message;

		const [updated] = await db()
			.update(announcements)
			.set(patch)
			.where(eq(announcements.id, parseId(params.id)))
			.returning();

		if (!updated) throw HttpError.notFound();

		return { announcement: serializeRow(updated) };
	}

	@Delete('announcements/:id')
	async deleteAnnouncementsById(@Param() params: Record<string, string>) {
		const deleted = await db()
			.delete(announcements)
			.where(eq(announcements.id, parseId(params.id)))
			.returning({ id: announcements.id });

		if (deleted.length === 0) throw HttpError.notFound();

		return { message: 'Announcement deleted.' };
	}

	@Get('users')
	async getUsers(@Req() request: FastifyRequest) {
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

		return { users: { ...page, data: serializeRows(page.data) } };
	}

	@Get('users/:id')
	async getUsersById(@Param() params: Record<string, string>) {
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
			.where(eq(users.id, parseId(params.id)))
			.limit(1);

		if (!row) throw HttpError.notFound();

		return { user: serializeRow(row) };
	}

	@Patch('users/:id')
	async patchUsersById(
		@CurrentUser() user: AuthUser,
		@Param() params: Record<string, string>,
		@Body(new ZodValidationPipe(userUpdateSchema)) data: z.infer<typeof userUpdateSchema>,
	) {
		const actor = user;
		const id = parseId(params.id);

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

		return { user: serializeRow(updated) };
	}

	@Get('bug-reports')
	async getBugReports(@Req() request: FastifyRequest) {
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

		return {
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
		};
	}

	@Get('bug-reports/:id')
	async getBugReportsById(@Param() params: Record<string, string>) {
		const [row] = await db()
			.select()
			.from(bugReports)
			.where(eq(bugReports.id, parseId(params.id)))
			.limit(1);

		if (!row) throw HttpError.notFound();

		return { bug_report: serializeRow(row) };
	}

	@Put('bug-reports/:id')
	async putBugReportsById(
		@Param() params: Record<string, string>,
		@Body(new ZodValidationPipe(bugReportUpdateSchema)) data: z.infer<typeof bugReportUpdateSchema>,
	) {
		const [updated] = await db()
			.update(bugReports)
			.set({ status: data.status, updatedAt: new Date() })
			.where(eq(bugReports.id, parseId(params.id)))
			.returning();

		if (!updated) throw HttpError.notFound();

		return { bug_report: serializeRow(updated) };
	}

	@Delete('bug-reports/:id')
	async deleteBugReportsById(@Param() params: Record<string, string>) {
		const deleted = await db()
			.delete(bugReports)
			.where(eq(bugReports.id, parseId(params.id)))
			.returning({ id: bugReports.id });

		if (deleted.length === 0) throw HttpError.notFound();

		return { message: 'Bug report deleted.' };
	}
}
