import { beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '../../db/client.js';
import { retailers } from '../../db/schema.js';
import type { RetailerProduct } from '../../services/retailers/types.js';
import { expectParity } from '../../test/parity.js';

/**
 * The whole watch surface, Hono against Nest.
 *
 * routes/watch.test.ts has three tests for the largest controller in the app,
 * so the copied tests alone say little about the port. This walks every route
 * through its ordinary and its refused paths on both apps and requires the same
 * status and body from each.
 */

const stubProduct = vi.fn<(sku: string) => Promise<RetailerProduct | null>>();

vi.mock('../../services/retailers/factory.js', async () => {
	const actual = await vi.importActual<typeof import('../../services/retailers/factory.js')>(
		'../../services/retailers/factory.js',
	);

	return {
		...actual,
		createRetailerClient: () => ({
			slug: 'bestbuy',
			getProductDetails: (sku: string) => stubProduct(sku),
			searchProduct: (sku: string) => stubProduct(sku),
			validateProduct: async () => true,
			setDebugMode() {
				return this;
			},
			getLastRawResponse: () => null,
		}),
	};
});

const today = () => new Date().toISOString().slice(0, 10);
const json = (body: unknown) => JSON.stringify(body);

function product(overrides: Partial<RetailerProduct> = {}): RetailerProduct {
	return {
		name: 'Test Product',
		variant: null,
		description: null,
		image_url: null,
		retail_price: 200,
		current_price: 150,
		in_stock: false,
		sku_upc: 'SKU',
		retailer_url: null,
		metadata: {},
		...overrides,
	};
}

let retailerId = 0;
let retailerSuffix = '';

beforeAll(async () => {
	retailerSuffix = Math.random().toString(36).slice(2, 10);

	const [retailer] = await db()
		.insert(retailers)
		.values({
			name: `Parity Retailer ${retailerSuffix}`,
			slug: `parity-${retailerSuffix}`,
			apiBaseUrl: 'https://example.test',
			createdAt: new Date(),
			updatedAt: new Date(),
		} as typeof retailers.$inferInsert)
		.returning();

	retailerId = Number(retailer!.id);
});

describe('watch, Hono against Nest', () => {
	it('answers every route the same way', async () => {
		const { steps } = await expectParity(async ({ asUser, asOther, asGuest, record }) => {
			const base = { retailer_id: retailerId, notification_methods: ['email'], tracking_start_date: today() };
			const create = (body: object) => asUser('/watch', { method: 'POST', body: json({ ...base, ...body }) });
			// The list reduced to what this scenario made: it also returns every
			// active retailer, and other test files add their own while this runs.
			const mine = (body: unknown) => {
				const list = body as { tracked_products: { sku_upc: string }[]; retailers: { slug: string }[] };
				return {
					products: list.tracked_products.map((p) => p.sku_upc),
					hasRetailer: list.retailers.some((r) => r.slug === `parity-${retailerSuffix}`),
					retailerKeys: Object.keys(list.retailers[0] ?? {}).sort(),
				};
			};

			// Guests and the empty state.
			await record('guest list', asGuest('/watch'));
			await record('guest create', asGuest('/watch', { method: 'POST', body: '{}' }));
			await record('guest unknown path', asGuest('/watch/1/nope'));
			expect(mine(await record('empty list', asUser('/watch'), mine)).products).toEqual([]);

			// validate-product
			stubProduct.mockResolvedValue(product());
			await record('validate ok', asUser('/watch/validate-product', { method: 'POST', body: json({ sku_upc: 'SKU', retailer_id: retailerId }) }));
			stubProduct.mockResolvedValue(null);
			await record('validate unknown product', asUser('/watch/validate-product', { method: 'POST', body: json({ sku_upc: 'SKU', retailer_id: retailerId }) }));
			await record('validate empty body', asUser('/watch/validate-product', { method: 'POST', body: '{}' }));
			await record('validate unknown retailer', asUser('/watch/validate-product', { method: 'POST', body: json({ sku_upc: 'SKU', retailer_id: 999999999 }) }));

			// Refusals on create.
			stubProduct.mockResolvedValue(product());
			await record('create empty', asUser('/watch', { method: 'POST', body: '{}' }));
			await record('create malformed', asUser('/watch', { method: 'POST', body: '{"sku_upc":' }));
			await record('create bad methods', create({ sku_upc: 'A', target_price: 100, notification_methods: ['carrier-pigeon'] }));
			await record('create no methods', create({ sku_upc: 'A', target_price: 100, notification_methods: [] }));
			await record('create past start', create({ sku_upc: 'A', target_price: 100, tracking_start_date: '2020-01-01' }));
			await record('create bad start', create({ sku_upc: 'A', target_price: 100, tracking_start_date: 'soon' }));
			await record('create end before start', create({ sku_upc: 'A', target_price: 100, tracking_end_date: '2020-01-01' }));
			await record('create no target', create({ sku_upc: 'A' }));
			await record('create target too high', create({ sku_upc: 'A', target_price: 150 }));
			await record('create target zero', create({ sku_upc: 'A', target_price: 0 }));
			await record('create bad interval', create({ sku_upc: 'A', target_price: 100, check_interval: 5000 }));
			await record('create bad watch type', create({ sku_upc: 'A', target_price: 100, watch_type: 'vibes' }));
			await record('create unknown retailer', create({ sku_upc: 'A', target_price: 100, retailer_id: 999999999 }));
			stubProduct.mockResolvedValue(null);
			await record('create unknown product', create({ sku_upc: 'A', target_price: 100 }));

			// Create, and what a duplicate gets.
			stubProduct.mockResolvedValue(product({ sku_upc: 'A' }));
			const created = (await record('create', create({ sku_upc: 'A', target_price: 100, check_interval: 30 }))) as {
				tracked_product: { id: number };
			};
			const id = created.tracked_product.id;
			await record('create duplicate', create({ sku_upc: 'A', target_price: 100 }));
			stubProduct.mockResolvedValue(product({ sku_upc: 'B', in_stock: false }));
			const stock = (await record('create stock watch', create({ sku_upc: 'B', watch_type: 'stock' }))) as {
				tracked_product: { id: number };
			};

			const listed = mine(await record('list', asUser('/watch'), mine));
			expect(listed.products.sort()).toEqual(['A', 'B']);
			expect(listed.hasRetailer).toBe(true);
			// The credential boundary: no api_key, api_base_url or api_config.
			expect(listed.retailerKeys).toEqual(
				['coming_soon', 'created_at', 'id', 'is_active', 'logo_url', 'name', 'slug', 'updated_at'].sort(),
			);

			// Show, and ids that are not the caller's or not ids.
			await record('show', asUser(`/watch/${id}`));
			await record('show foreign', asOther(`/watch/${id}`));
			await record('show missing', asUser('/watch/999999999'));
			await record('show not a number', asUser('/watch/abc'));

			// Update.
			await record('update', asUser(`/watch/${id}`, { method: 'PATCH', body: json({ target_price: 90, check_interval: 120, is_active: true, notification_method: ['push'] }) }));
			await record('update target too high', asUser(`/watch/${id}`, { method: 'PATCH', body: json({ target_price: 500 }) }));
			await record('update bad type', asUser(`/watch/${id}`, { method: 'PATCH', body: json({ watch_type: 'vibes' }) }));
			await record('update empty', asUser(`/watch/${id}`, { method: 'PATCH', body: '{}' }));
			await record('update foreign', asOther(`/watch/${id}`, { method: 'PATCH', body: json({ is_active: false }) }));
			await record('update with PUT', asUser(`/watch/${id}`, { method: 'PUT', body: '{}' }));

			// Refresh: a drop to the target, no price, no product, back in stock.
			stubProduct.mockResolvedValue(product({ sku_upc: 'A', current_price: 80 }));
			await record('refresh, target reached', asUser(`/watch/${id}/refresh`, { method: 'POST' }));
			stubProduct.mockResolvedValue(product({ sku_upc: 'A', current_price: 0 }));
			await record('refresh, no price', asUser(`/watch/${id}/refresh`, { method: 'POST' }));
			stubProduct.mockResolvedValue(null);
			await record('refresh, no product', asUser(`/watch/${id}/refresh`, { method: 'POST' }));
			stubProduct.mockResolvedValue(product({ sku_upc: 'B', in_stock: true }));
			await record('refresh, back in stock', asUser(`/watch/${stock.tracked_product.id}/refresh`, { method: 'POST' }));
			await record('refresh foreign', asOther(`/watch/${id}/refresh`, { method: 'POST' }));
			await record('show after refreshes', asUser(`/watch/${id}`));

			// Delete is a soft delete: gone to the API afterwards.
			await record('delete foreign', asOther(`/watch/${id}`, { method: 'DELETE' }));
			await record('delete', asUser(`/watch/${id}`, { method: 'DELETE' }));
			await record('show deleted', asUser(`/watch/${id}`));
			await record('delete again', asUser(`/watch/${id}`, { method: 'DELETE' }));
			expect(mine(await record('list after delete', asUser('/watch'), mine)).products).toEqual(['B']);
		});

		expect(steps).toBeGreaterThan(40);
	});
});
