import type { FastifyRequest } from 'fastify';

/**
 * One query-string value, as a string or not at all.
 *
 * Fastify parses a repeated key (`?status=a&status=b`) into an array, so a
 * handler that reads `request.query.status` and passes it to a query builder
 * has a string on every request it was tested with and an array on the one it
 * was not. Every handler here wants a single value; a repeated key yields its
 * first.
 */
export function queryParam(request: FastifyRequest, name: string): string | undefined {
	const value = (request.query as Record<string, string | string[] | undefined>)[name];
	return Array.isArray(value) ? value[0] : value;
}
