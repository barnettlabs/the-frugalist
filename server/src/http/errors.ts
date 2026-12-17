import { HttpError, validationErrorBody, zodToValidationErrors } from '@frugalist/contracts';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';

import { isProduction } from '../config/env.js';
import { captureError } from '../observability/sentry.js';

/**
 * Single place where a thrown error becomes a response body.
 *
 * The response shape is fixed by the clients, not by us. Both
 * web/src/api/client.ts and app/src/api/common/client.tsx read
 * `error.response.data.errors` as a field -> string[] map, so a 422 has to look
 * exactly like Laravel's:
 *
 *     { "message": "The given data was invalid.",
 *       "errors": { "email": ["The email field is required."] } }
 *
 * Anything else breaks every form in both apps simultaneously, which is why
 * this is centralised and covered by tests rather than shaped per-handler.
 */

export function errorHandler(err: FastifyError | Error, request: FastifyRequest, reply: FastifyReply) {
	if (err instanceof HttpError) {
		return reply.code(err.status).send(err.toBody());
	}

	// A Zod failure that escaped the validate() hook.
	if (err instanceof ZodError) {
		return reply.code(422).send(validationErrorBody(zodToValidationErrors(err.issues)));
	}

	// Fastify's own refusals - a body over the limit, a malformed request line.
	// They carry the status they should be answered with, and are the client's
	// doing rather than ours.
	const status = 'statusCode' in err ? err.statusCode : undefined;

	if (status === 413) {
		return reply.code(413).send({ message: 'The request body is too large.' });
	}

	if (status !== undefined && status >= 400 && status < 500) {
		return reply.code(status).send({ message: err.message || 'Request failed.' });
	}

	/*
	 * Anything unrecognised is a bug: log it, report it, and tell the client
	 * nothing about internals.
	 *
	 * Note what is *not* reported - HttpError, ZodError and Fastify's 4xx errors
	 * all return above. A 422 from a form or a 404 from a bad id is not a defect,
	 * and reporting them would bury the real failures under routine traffic.
	 */
	request.log.error({ err }, 'unhandled error');

	captureError(err, {
		requestId: request.id,
		userId: request.user?.id,
		path: pathOf(request),
		method: request.method,
	});

	return reply.code(500).send({
		message: 'Server Error',
		...(isProduction() ? {} : { detail: err instanceof Error ? err.message : String(err) }),
	});
}

export function notFoundHandler(request: FastifyRequest, reply: FastifyReply) {
	return reply
		.code(404)
		.send({ message: `The route ${request.method} ${pathOf(request)} could not be found.` });
}

/** The request path without its query string. */
export function pathOf(request: FastifyRequest): string {
	const end = request.url.indexOf('?');
	return end === -1 ? request.url : request.url.slice(0, end);
}

export { HttpError };
