import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Res } from '@nestjs/common';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';

import { CurrentUser } from '../../common/auth/access.js';
import type { AuthUser } from '../../common/auth/session.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { db } from '../../db/client.js';
import { readMoney, writeMoney } from '../../db/money.js';
import { retailers, trackedProducts } from '../../db/schema.js';
import { serializeRow, serializeRows } from '../../db/serialize.js';
import { HttpError } from '../../http/errors.js';
import { findOwned, parseId } from '../../http/ownership.js';
// The schemas and the query helpers still live beside the Hono routes and are
// imported rather than copied - see the note in calculators.controller.ts. The
// handler bodies below are the Hono handlers' bodies, statement for statement.
import {
	assertStartDateNotPast,
	insertAlert,
	insertHistory,
	loadRelations,
	requireRetailer,
	retailerPublicColumns,
	storeSchema,
	updateSchema,
	validateSchema,
} from '../../routes/watch.js';
import { createRetailerClient } from '../../services/retailers/factory.js';
import { hasUsablePrice } from '../../services/retailers/types.js';

/**
 * Price tracking ("watch").
 *
 * Ports App\Http\Controllers\PriceTrackerController - the largest controller in
 * the app. Cross-user access answers 403 here because the original called
 * abort(403).
 *
 * The relation loading is preserved precisely because the client renders it:
 * show/update return the retailer, the 50 most recent price-history rows, and
 * the 10 most recent alerts.
 *
 * One behavioural difference, deliberate. The original wrapped its whole store
 * and refresh bodies in `catch (\Exception $e)` and rethrew everything as a
 * validation error on `sku_upc` - so a database failure surfaced to the user as
 * "Error setting up product tracking: SQLSTATE[...]", leaking internals into a
 * form field. Genuine user errors keep their 422s here; unexpected failures are
 * left to the error handler, which logs them and returns a 500 without detail.
 */
@Controller('watch')
export class WatchController {
	@Get()
	async index(@CurrentUser() user: AuthUser) {
		const rows = await db()
			.select({ product: trackedProducts, retailer: retailerPublicColumns })
			.from(trackedProducts)
			.innerJoin(retailers, eq(trackedProducts.retailerId, retailers.id))
			.where(and(eq(trackedProducts.userId, user.id), isNull(trackedProducts.deletedAt)))
			.orderBy(desc(trackedProducts.createdAt), desc(trackedProducts.id));

		// Same credential boundary as the public endpoint - this is a user-facing
		// route, so it must not carry api_key or api_base_url.
		const activeRetailers = await db()
			.select({
				id: retailers.id,
				name: retailers.name,
				slug: retailers.slug,
				logo_url: retailers.logoUrl,
				is_active: retailers.isActive,
				coming_soon: retailers.comingSoon,
				created_at: retailers.createdAt,
				updated_at: retailers.updatedAt,
			})
			.from(retailers)
			.where(eq(retailers.isActive, true));

		return {
			tracked_products: rows.map((row) => ({
				...serializeRow(row.product),
				retailer: serializeRow(row.retailer),
			})),
			retailers: serializeRows(activeRetailers),
		};
	}

	// 200 unless the product is unknown: it looks something up, it creates nothing.
	@Post('validate-product')
	@HttpCode(200)
	async validateProduct(
		@Body(new ZodValidationPipe(validateSchema)) data: z.infer<typeof validateSchema>,
		@Res({ passthrough: true }) reply: FastifyReply,
	) {
		const retailer = await requireRetailer(Number(data.retailer_id));

		const client = createRetailerClient({
			id: Number(retailer.id),
			name: retailer.name,
			slug: retailer.slug,
			apiBaseUrl: retailer.apiBaseUrl,
			apiKey: retailer.apiKey ?? null,
		});

		const product = await client.getProductDetails(data.sku_upc);

		if (!product) {
			reply.code(404);
			return { valid: false, message: 'Product not found or invalid SKU/UPC' };
		}

		return { valid: true, product };
	}

	@Post()
	async store(
		@CurrentUser() user: AuthUser,
		@Body(new ZodValidationPipe(storeSchema)) data: z.infer<typeof storeSchema>,
	) {
		const retailerId = Number(data.retailer_id);

		const retailer = await requireRetailer(retailerId);
		const watchType = data.watch_type ?? 'price';

		// tracking_start_date carried `after_or_equal:today`.
		assertStartDateNotPast(data.tracking_start_date);

		const startDate = new Date(data.tracking_start_date);

		if (data.tracking_end_date && data.tracking_end_date <= startDate) {
			throw HttpError.field(
				'tracking_end_date',
				'The tracking end date field must be a date after tracking start date.',
			);
		}

		const [existing] = await db()
			.select({ id: trackedProducts.id })
			.from(trackedProducts)
			.where(
				and(
					eq(trackedProducts.userId, user.id),
					eq(trackedProducts.retailerId, retailerId),
					eq(trackedProducts.skuUpc, data.sku_upc),
					eq(trackedProducts.isActive, true),
					isNull(trackedProducts.deletedAt),
				),
			)
			.limit(1);

		if (existing) {
			throw HttpError.field('sku_upc', 'You are already tracking this product.');
		}

		const client = createRetailerClient({
			id: Number(retailer.id),
			name: retailer.name,
			slug: retailer.slug,
			apiBaseUrl: retailer.apiBaseUrl,
			apiKey: retailer.apiKey ?? null,
		});

		const product = await client.getProductDetails(data.sku_upc);

		if (!product) {
			throw HttpError.field('sku_upc', 'Product not found or invalid SKU/UPC');
		}

		const needsTargetPrice = watchType === 'price' || watchType === 'both';
		const targetPrice = data.target_price === null ? undefined : data.target_price;

		if (needsTargetPrice) {
			if (targetPrice === undefined) {
				throw HttpError.field(
					'target_price',
					'Target price is required when watching for price drops',
				);
			}

			if (targetPrice >= product.current_price) {
				throw HttpError.field(
					'target_price',
					`Target price must be lower than current price ($${product.current_price.toFixed(2)})`,
				);
			}
		}

		const now = new Date();

		const [created] = await db()
			.insert(trackedProducts)
			.values({
				// Ownership from the session only.
				userId: user.id,
				retailerId,
				skuUpc: data.sku_upc,
				productName: product.name,
				productVariant: product.variant,
				productDescription: product.description,
				productImageUrl: product.image_url,
				retailPrice: writeMoney(product.retail_price),
				currentPrice: writeMoney(product.current_price),
				targetPrice: needsTargetPrice ? writeMoney(targetPrice!) : null,
				watchType,
				checkInterval: data.check_interval ?? 60,
				inStock: product.in_stock,
				notificationMethod: data.notification_methods,
				trackingStartDate: startDate,
				trackingEndDate: data.tracking_end_date ?? null,
				productMetadata: product.metadata,
				lastCheckedAt: now,
				isActive: true,
				createdAt: now,
				updatedAt: now,
			})
			.returning();

		await insertHistory(Number(created!.id), product, now);

		return {
			message: 'Product tracking started successfully!',
			tracked_product: await loadRelations(Number(created!.id)),
		};
	}

	@Get(':id')
	async show(@CurrentUser() user: AuthUser, @Param('id') id: string) {
		const row = await this.loadOwned(id, user);
		return { tracked_product: await loadRelations(row.id) };
	}

	@Patch(':id')
	async update(
		@CurrentUser() user: AuthUser,
		@Param('id') id: string,
		@Body(new ZodValidationPipe(updateSchema)) data: z.infer<typeof updateSchema>,
	) {
		const row = await this.loadOwned(id, user);

		const watchType = data.watch_type ?? row.watchType ?? 'price';
		const needsTargetPrice = watchType === 'price' || watchType === 'both';

		if (needsTargetPrice && data.target_price !== undefined && data.target_price !== null) {
			const currentPrice = readMoney(row.currentPrice);

			if (data.target_price >= currentPrice) {
				throw HttpError.field(
					'target_price',
					`Target price must be lower than current price ($${currentPrice.toFixed(2)})`,
				);
			}
		}

		// Only the six keys the original's $request->only() allowed.
		const patch: Record<string, unknown> = { updatedAt: new Date() };

		if (data.target_price !== undefined) {
			patch.targetPrice = data.target_price === null ? null : writeMoney(data.target_price);
		}
		if (data.tracking_end_date !== undefined) patch.trackingEndDate = data.tracking_end_date;
		if (data.is_active !== undefined) patch.isActive = data.is_active;
		if (data.watch_type !== undefined && data.watch_type !== null) patch.watchType = data.watch_type;
		if (data.check_interval !== undefined && data.check_interval !== null) {
			patch.checkInterval = data.check_interval;
		}
		if (data.notification_method !== undefined) {
			patch.notificationMethod = data.notification_method;
		}

		await db().update(trackedProducts).set(patch).where(eq(trackedProducts.id, row.id));

		return {
			message: 'Tracking settings updated successfully!',
			tracked_product: await loadRelations(row.id),
		};
	}

	@Delete(':id')
	async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
		const row = await this.loadOwned(id, user);

		// The model uses SoftDeletes, so this sets deleted_at rather than removing
		// the row - price history and alerts stay intact.
		await db()
			.update(trackedProducts)
			.set({ deletedAt: new Date(), updatedAt: new Date() })
			.where(eq(trackedProducts.id, row.id));

		return { message: 'Product tracking stopped successfully!' };
	}

	@Post(':id/refresh')
	@HttpCode(200)
	async refresh(
		@CurrentUser() user: AuthUser,
		@Param('id') id: string,
		@Res({ passthrough: true }) reply: FastifyReply,
	) {
		const row = await this.loadOwned(id, user);

		const [retailer] = await db()
			.select()
			.from(retailers)
			.where(eq(retailers.id, row.retailerId))
			.limit(1);

		if (!retailer) throw HttpError.notFound();

		const client = createRetailerClient({
			id: Number(retailer.id),
			name: retailer.name,
			slug: retailer.slug,
			apiBaseUrl: retailer.apiBaseUrl,
			apiKey: retailer.apiKey ?? null,
		});

		const product = await client.getProductDetails(row.skuUpc);
		const now = new Date();

		if (!product) {
			// The scraper error is persisted so the UI can explain a stale price.
			await db()
				.update(trackedProducts)
				.set({
					lastScraperError: 'Unable to fetch current product data',
					lastErrorAt: now,
					updatedAt: now,
				})
				.where(eq(trackedProducts.id, row.id));

			reply.code(400);
			return { error: 'Unable to fetch current product data' };
		}

		const oldPrice = readMoney(row.currentPrice);
		// An unknown price leaves the stored one alone, so it can never read as a
		// drop - see hasUsablePrice.
		const priceKnown = hasUsablePrice(product);
		const newPrice = priceKnown ? product.current_price : oldPrice;
		const oldInStock = row.inStock ?? true;
		const newInStock = product.in_stock;

		await db()
			.update(trackedProducts)
			.set({
				currentPrice: writeMoney(newPrice),
				inStock: newInStock,
				productMetadata: product.metadata,
				lastCheckedAt: now,
				lastScraperError: priceKnown ? null : 'Retailer returned no price',
				lastErrorAt: priceKnown ? null : now,
				updatedAt: now,
			})
			.where(eq(trackedProducts.id, row.id));

		if (priceKnown) await insertHistory(row.id, product, now);

		const watchesPrice = row.watchType === 'price' || row.watchType === 'both';
		const watchesStock = row.watchType === 'stock' || row.watchType === 'both';

		/*
		 * Note this raises the alert row but sends nothing.
		 *
		 * That is the original behaviour: a manual refresh records the alert and
		 * leaves notification_sent false, so the send-alerts job picks it up within
		 * fifteen minutes. The scheduled price check notifies inline instead. Both
		 * paths set notification_sent, so nobody is emailed twice.
		 */
		if (watchesPrice && newPrice < oldPrice) {
			const targetPrice = readMoney(row.targetPrice);
			const alertType = targetPrice && newPrice <= targetPrice ? 'target_reached' : 'price_drop';

			await insertAlert(row.id, oldPrice, newPrice, alertType, now);
		}

		if (watchesStock && !oldInStock && newInStock) {
			await insertAlert(row.id, oldPrice, newPrice, 'back_in_stock', now);
		}

		return {
			message: 'Price updated successfully!',
			tracked_product: await loadRelations(row.id),
		};
	}

	private loadOwned(id: string, user: AuthUser) {
		return findOwned(trackedProducts, {
			id: parseId(id),
			user,
			idColumn: trackedProducts.id,
			userIdColumn: trackedProducts.userId,
			deletedAtColumn: trackedProducts.deletedAt,
			onForeign: 'forbidden',
		});
	}
}
