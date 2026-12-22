import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * The seam between Fastify and Better Auth, carried over from the Fastify port.
 *
 * Better Auth speaks the web-standard Request/Response pair; Fastify speaks
 * Node's. Everything that crosses between the two goes through these three
 * functions, so the conversion - and in particular the handling of Set-Cookie,
 * which is the header that is easy to get wrong - lives in one place.
 */

/** The request's headers as a web-standard Headers object. */
export function webHeaders(request: FastifyRequest): Headers {
	const headers = new Headers();

	for (const [name, value] of Object.entries(request.headers)) {
		if (value === undefined) continue;

		// Describes the original body. A caller that sends a different one would
		// otherwise forward a length that no longer matches it.
		if (name === 'content-length') continue;

		if (Array.isArray(value)) {
			for (const v of value) headers.append(name, v);
		} else {
			headers.set(name, value);
		}
	}

	return headers;
}

/** The whole request as a web-standard Request, body included. */
export function toWebRequest(request: FastifyRequest): Request {
	const url = new URL(request.url, `${request.protocol}://${request.host}`);
	const hasBody = request.method !== 'GET' && request.method !== 'HEAD';

	return new Request(url, {
		method: request.method,
		headers: webHeaders(request),
		// The bytes as they arrived, not a re-serialisation of the parsed value:
		// Better Auth should see exactly what the client sent.
		body: hasBody ? request.rawBody : undefined,
	});
}

/** Sends a web-standard Response through a Fastify reply. */
export async function sendWebResponse(reply: FastifyReply, response: Response): Promise<FastifyReply> {
	reply.code(response.status);

	for (const [name, value] of response.headers) {
		// Set-Cookie is handled below. The length is recomputed by Fastify from the
		// body actually sent.
		if (name === 'set-cookie' || name === 'content-length') continue;
		reply.header(name, value);
	}

	// Sign-in sets more than one cookie. Iterating Headers joins repeated values
	// with a comma, and a comma is legal inside a cookie's Expires attribute, so
	// they are read as a list rather than split back apart.
	const cookies = response.headers.getSetCookie();
	if (cookies.length > 0) reply.header('set-cookie', cookies);

	// An empty reply is sent as exactly that. Handing Fastify a null would have it
	// serialised as the JSON text `null`, with a content type to match.
	const body = Buffer.from(await response.arrayBuffer());
	return body.length > 0 ? reply.send(body) : reply.send();
}
