import { HttpError } from '@frugalist/contracts';
import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Put, type Type } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';

import { CurrentUser } from '../../common/auth/access.js';
import type { AuthUser } from '../../common/auth/session.js';
import { DATABASE, type Database } from '../../common/database.module.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { serializeRow, serializeRows } from '../../db/serialize.js';
import { findOwned, parseId } from '../../http/ownership.js';
// The rules and options still live beside the Hono routes - see the note in
// calculators.controller.ts.
import { presentSheetFields, sheetSchema, type SheetResourceOptions } from '../../routes/sheet-resource.js';

type Row = Record<string, unknown>;

/**
 * The shared CRUD controller for the three estimate sheets.
 *
 * Finance, lease and mortgage were three near-identical Laravel controllers
 * differing only in their validation rules, so they are one factory here rather
 * than three transcriptions - the ownership handling and response shaping are
 * the parts most worth having in exactly one place. The factory returns a
 * controller class for one resource, mounted at `path`.
 *
 * Every id-addressed route resolves through findOwned(), which makes the lookup
 * and the ownership check a single operation. Cross-user access answers 403,
 * matching the Laravel controllers and their tests.
 *
 * `user_id` is never read from the request body. That was a live
 * mass-assignment hole in the Laravel version - fill($request->all()) ran after
 * ownership was assigned, so a supplied user_id overwrote it and let callers
 * create records in other accounts. Ownership here comes only from the session.
 */
export function createSheetsController<T extends PgTable>(path: string, options: SheetResourceOptions<T>): Type {
	const table = options.table as PgTable;
	const body = new ZodValidationPipe(sheetSchema(options));

	@Controller(path)
	class SheetsController {
		constructor(@Inject(DATABASE) private readonly db: Database) {}

		@Get()
		async list(@CurrentUser() user: AuthUser) {
			const rows = await this.db
				.select()
				.from(table)
				.where(eq(options.userIdColumn, user.id))
				.orderBy(desc(options.createdAtColumn), desc(options.idColumn));

			return serializeRows(rows as Row[]);
		}

		@Post()
		async create(@CurrentUser() user: AuthUser, @Body(body) data: Row) {
			const now = new Date();

			const [row] = await this.db
				.insert(table)
				.values({
					...presentSheetFields(data),
					// Ownership from the session, never from the payload.
					userId: user.id,
					createdAt: now,
					updatedAt: now,
				} as never)
				.returning();

			return serializeRow(row as Row);
		}

		@Get(':id')
		async show(@CurrentUser() user: AuthUser, @Param('id') id: string) {
			return serializeRow(await this.load(id, user));
		}

		// Laravel's apiResource routed both verbs to update, and the web client
		// sends PATCH while the app sends PUT. Registering only PUT 404'd every
		// web save. Two methods because a Nest handler carries one verb.
		@Put(':id')
		async replace(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body(body) data: Row) {
			return this.update(user, id, data);
		}

		@Patch(':id')
		async patch(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body(body) data: Row) {
			return this.update(user, id, data);
		}

		@Delete(':id')
		async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
			const existing = await this.load(id, user);

			await this.db.delete(table).where(eq(options.idColumn, existing.id as number));

			return { message: 'Sheet deleted successfully' };
		}

		private async update(user: AuthUser, id: string, data: Row) {
			const existing = await this.load(id, user);

			const [row] = await this.db
				.update(table)
				.set({ ...presentSheetFields(data), updatedAt: new Date() } as never)
				.where(eq(options.idColumn, existing.id as number))
				.returning();

			if (!row) throw HttpError.notFound();

			return serializeRow(row as Row);
		}

		private async load(id: string, user: AuthUser): Promise<Row> {
			return (await findOwned(options.table, {
				id: parseId(id),
				user,
				idColumn: options.idColumn,
				userIdColumn: options.userIdColumn,
				onForeign: 'forbidden',
			})) as Row;
		}
	}

	return SheetsController;
}
