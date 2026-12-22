import { Body, Controller, Get, Param, Post, Req } from '@nestjs/common';
import { asc, desc, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { z } from 'zod';

import { Public } from '../../common/auth/access.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { db } from '../../db/client.js';
import { announcements, bugReports, retailers } from '../../db/schema.js';
import { serializeRow, serializeRows } from '../../db/serialize.js';
import { HttpError } from '../../http/errors.js';
import { parseId } from '../../http/ownership.js';
import { bugReportSchema, retailerPublicColumns } from '../../routes/public.js';

/**
 * Endpoints that do not require authentication.
 *
 * Announcements and retailers were public in the Laravel app, and the SEO work
 * depends on them staying that way - the prerendered pages fetch them. A
 * logged-in user is resolved by the guard but never required.
 */
@Public()
@Controller()
export class PublicController {
	@Get('announcements')
	async announcements() {
		const rows = await db()
			.select()
			.from(announcements)
			.orderBy(desc(announcements.createdAt), desc(announcements.id));

		return serializeRows(rows);
	}

	@Get('announcements/:id')
	async announcement(@Param('id') id: string) {
		const [row] = await db().select().from(announcements).where(eq(announcements.id, parseId(id))).limit(1);

		if (!row) throw HttpError.notFound();

		return serializeRow(row);
	}

	/**
	 * Public retailer list, wrapped in { retailers } as the inline closure in
	 * routes/api.php was.
	 *
	 * The columns are listed explicitly, and that is the whole point of this
	 * handler. The Retailer model declared api_base_url, api_key, api_config and
	 * rate_limit_per_hour in $hidden, and the admin controller opted back in with
	 * makeVisible() - so serialisation, not the query, was what kept credentials
	 * out of this response.
	 *
	 * Drizzle has no equivalent of $hidden: a bare select() returns every column
	 * and the serialiser will happily emit it. A first cut of this route did
	 * exactly that and published every retailer's API key to unauthenticated
	 * callers. Selecting explicitly makes the boundary something you can see while
	 * reading the handler rather than something inherited from a model two files
	 * away.
	 */
	@Get('retailers')
	async retailers() {
		// retailerPublicColumns is that explicit list.
		const rows = await db().select(retailerPublicColumns).from(retailers).orderBy(asc(retailers.name));

		return { retailers: serializeRows(rows) };
	}

	/**
	 * Bug reports.
	 *
	 * The Laravel route lived in web.php and answered with a session redirect
	 * (`back()->with('success')`), which is useless to an API client - the Vue app
	 * posts here with XHR and reads nothing back. It returns JSON here instead, and
	 * a 201 with the created id, which is what an API should do. That is a
	 * deliberate improvement rather than a port; the web client ignores the body
	 * either way, so nothing breaks.
	 *
	 * user_id is nullable: the original used Auth::id(), which is null for a guest,
	 * so anonymous reports were allowed and still are.
	 */
	@Post('bug-reports')
	async reportBug(
		@Req() request: FastifyRequest,
		@Body(new ZodValidationPipe(bugReportSchema)) data: z.infer<typeof bugReportSchema>,
	) {
		const user = request.user;
		const now = new Date();

		const [row] = await db()
			.insert(bugReports)
			.values({
				userId: user ? user.id : null,
				subject: data.subject,
				description: data.description,
				pageUrl: data.page_url,
				metadata: data.metadata ?? null,
				createdAt: now,
				updatedAt: now,
			} as typeof bugReports.$inferInsert)
			.returning();

		return {
			bug_report: serializeRow(row as Record<string, unknown>),
			message: 'Bug report submitted successfully. Thank you for your feedback!',
		};
	}
}
