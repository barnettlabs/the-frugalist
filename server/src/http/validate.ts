import { validationErrorBody, zodToValidationErrors } from '@frugalist/contracts';
import type { FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import type { ZodSchema } from 'zod';

export type ValidationTarget = 'json' | 'query' | 'param';

/**
 * Request validation that fails the way Laravel failed.
 *
 * Fastify's own schema validation answers 400 in its own error format, which no
 * client here can read. This hook swaps the failure for the 422 envelope in
 * contracts/errors, and keeps the Zod schemas - with their Laravel-worded
 * messages - as the single description of each request.
 *
 * Used as a route's preHandler, so it runs after the plugin-level auth hook and
 * before the handler.
 */
export function validate(target: ValidationTarget, schema: ZodSchema): preHandlerAsyncHookHandler {
	return async (request, reply) => {
		const result = schema.safeParse(readTarget(request, target));

		if (!result.success) {
			return reply.code(422).send(validationErrorBody(zodToValidationErrors(result.error.issues)));
		}

		request.validated = { ...request.validated, [target]: result.data };
	};
}

function readTarget(request: FastifyRequest, target: ValidationTarget): unknown {
	switch (target) {
		case 'json':
			// A request with no body at all should read as "no fields provided" so
			// the schema reports the missing fields. A malformed one already reads
			// that way - see the content-type parser in app.ts. Only `undefined`
			// means "no body": a literal JSON `null` is a body, and is the schema's
			// to reject.
			return request.body === undefined ? {} : request.body;
		case 'query':
			return request.query;
		case 'param':
			return request.params;
	}
}

export function validated<T>(request: FastifyRequest, target: ValidationTarget): T {
	return request.validated?.[target] as T;
}
