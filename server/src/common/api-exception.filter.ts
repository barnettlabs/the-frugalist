import { HttpError, validationErrorBody, zodToValidationErrors } from '@frugalist/contracts';
import { Catch, HttpException, NotFoundException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';

import { isProduction } from '../config/env.js';
import { captureError } from '../observability/sentry.js';
import { assertAccess } from './auth/access.js';
import { ProtectedPrefixes } from './auth/protected-prefixes.js';
import { resolveSession } from './auth/session.js';
import { pathOf } from './fastify-instance.js';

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
 *
 * Registered globally, and it catches everything: Nest's default filter would
 * otherwise answer with its own `{ statusCode, message, error }` body, which
 * neither client reads.
 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
	constructor(private readonly protectedPrefixes: ProtectedPrefixes) {}

	catch(err: unknown, host: ArgumentsHost): void {
		const http = host.switchToHttp();
		const request = http.getRequest<FastifyRequest>();
		const reply = http.getResponse<FastifyReply>();

		// No controller claimed the path. Nest raises this itself, with a message
		// of its own.
		if (err instanceof NotFoundException && err.message.startsWith('Cannot ')) {
			void this.unknownPath(request, reply);
			return;
		}

		this.respond(err, request, reply);
	}

	/**
	 * An unknown path is a 404 naming the route - unless it is under a prefix
	 * that is closed to the caller, in which case it is answered as the routes
	 * beside it would be. See ProtectedPrefixes for why.
	 */
	private async unknownPath(request: FastifyRequest, reply: FastifyReply): Promise<void> {
		try {
			const access = this.protectedPrefixes.match(pathOf(request));
			if (access) assertAccess(access, await resolveSession(request));

			reply
				.code(404)
				.send({ message: `The route ${request.method} ${pathOf(request)} could not be found.` });
		} catch (err) {
			this.respond(err, request, reply);
		}
	}

	private respond(err: unknown, request: FastifyRequest, reply: FastifyReply): void {

		if (err instanceof HttpError) {
			reply.code(err.status).send(err.toBody());
			return;
		}

		// A Zod failure, normally thrown by ZodValidationPipe.
		if (err instanceof ZodError) {
			reply.code(422).send(validationErrorBody(zodToValidationErrors(err.issues)));
			return;
		}

		// A refusal that already carries its status: one of Nest's HttpExceptions,
		// or Fastify's own (a malformed request line). They are the client's doing
		// rather than ours.
		const status = err instanceof HttpException ? err.getStatus() : statusOf(err);

		// A body over the limit reaches here as either kind, depending on where
		// the read was cut off, so it is recognised by status and given one wording.
		if (status === 413) {
			reply.code(413).send({ message: 'The request body is too large.' });
			return;
		}

		if (err instanceof HttpException || (status !== undefined && status >= 400 && status < 500)) {
			reply.code(status ?? 500).send({ message: (err as Error).message || 'Request failed.' });
			return;
		}

		/*
		 * Anything unrecognised is a bug: log it, report it, and tell the client
		 * nothing about internals.
		 *
		 * Note what is *not* reported - everything that returned above. A 422 from
		 * a form or a 404 from a bad id is not a defect, and reporting them would
		 * bury the real failures under routine traffic.
		 */
		request.log.error({ err }, 'unhandled error');

		captureError(err, {
			requestId: request.id,
			userId: request.user?.id,
			path: pathOf(request),
			method: request.method,
		});

		reply.code(500).send({
			message: 'Server Error',
			...(isProduction() ? {} : { detail: err instanceof Error ? err.message : String(err) }),
		});
	}
}

function statusOf(err: unknown): number | undefined {
	if (typeof err !== 'object' || err === null || !('statusCode' in err)) return undefined;
	return typeof err.statusCode === 'number' ? err.statusCode : undefined;
}
