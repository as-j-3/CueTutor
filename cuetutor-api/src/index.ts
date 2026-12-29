import { deriveUserId, signToken, verifyToken } from "./auth.ts";
import {
	AllModelsUnavailableError,
	callGeminiWithFailover,
	collectSseText,
	sseFromText,
	type FetchLike,
} from "./gemini.ts";
import { buildContentsArray, buildPromptForMode } from "./prompts.ts";
import {
	getIpUsage,
	getNextUtcMidnightIso,
	getRegisterCount,
	getUsage,
	getUtcDateKey,
	incrementIpUsage,
	incrementRegisterCount,
	incrementUsage,
} from "./quota.ts";
import { validateChatBody } from "./validate.ts";

const INSTALL_ID_REGEX = /^[0-9a-f-]{36}$/i;
const REGISTER_DAILY_LIMIT = 10;
const MAP_CACHE_TTL_SECONDS = 604800; // 7 days

export interface HandlerDeps {
	fetch: FetchLike;
}

const defaultDeps: HandlerDeps = {
	fetch: (input, init) => fetch(input, init),
};

function buildCorsHeaders(request: Request): Record<string, string> {
	const origin = request.headers.get("Origin") || "";
	const headers: Record<string, string> = {
		"Access-Control-Allow-Headers": "Content-Type, Authorization",
		"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
		"Access-Control-Expose-Headers":
			"X-CueTutor-Limit, X-CueTutor-Remaining, X-CueTutor-Model, X-CueTutor-Cache",
	};

	if (origin.startsWith("chrome-extension://") || origin.startsWith("http://localhost")) {
		headers["Access-Control-Allow-Origin"] = origin;
		headers["Vary"] = "Origin";
	}

	return headers;
}

function jsonResponse(
	request: Request,
	body: unknown,
	status = 200,
	extraHeaders: Record<string, string> = {},
): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			...buildCorsHeaders(request),
			...extraHeaders,
		},
	});
}

function getClientIp(request: Request): string {
	return request.headers.get("CF-Connecting-IP") || "local";
}

function parseBearerToken(request: Request): string | null {
	const header = request.headers.get("Authorization") || "";
	if (!header.startsWith("Bearer ")) return null;
	const token = header.slice(7).trim();
	return token || null;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
	const parsed = Number.parseInt(raw || "", 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function logRequest(fields: {
	path: string;
	status: number;
	userId?: string;
	model?: string;
	cache?: string;
}): void {
	console.log(
		JSON.stringify({
			path: fields.path,
			status: fields.status,
			userId: fields.userId ? fields.userId.slice(0, 10) : undefined,
			model: fields.model,
			cache: fields.cache,
		}),
	);
}

export async function handleRequest(
	request: Request,
	env: Env,
	ctx: ExecutionContext,
	deps: HandlerDeps = defaultDeps,
): Promise<Response> {
	const url = new URL(request.url);
	const path = url.pathname;

	try {
		if (request.method === "OPTIONS") {
			return new Response(null, {
				status: 204,
				headers: buildCorsHeaders(request),
			});
		}

		if (request.method === "GET" && path === "/v1/health") {
			logRequest({ path, status: 200 });
			return jsonResponse(request, { ok: true }, 200);
		}

		if (request.method === "POST" && path === "/v1/auth/register") {
			let body: unknown;
			try {
				body = await request.json();
			} catch {
				logRequest({ path, status: 400 });
				return jsonResponse(request, { error: "Invalid JSON body." }, 400);
			}

			const installId =
				body && typeof body === "object" && !Array.isArray(body)
					? (body as Record<string, unknown>).installId
					: undefined;

			if (typeof installId !== "string" || !INSTALL_ID_REGEX.test(installId)) {
				logRequest({ path, status: 400 });
				return jsonResponse(request, { error: "Valid installId (UUID) is required." }, 400);
			}

			const ip = getClientIp(request);
			const dateKey = getUtcDateKey();
			const regCount = await getRegisterCount(env.CUETUTOR_KV, ip, dateKey);
			if (regCount >= REGISTER_DAILY_LIMIT) {
				logRequest({ path, status: 429 });
				return jsonResponse(
					request,
					{ code: "REGISTER_LIMIT", error: "Too many registration attempts today." },
					429,
				);
			}

			const userId = await deriveUserId(installId);
			const token = await signToken(userId, env.TOKEN_SECRET);
			await incrementRegisterCount(env.CUETUTOR_KV, ip, regCount, dateKey);

			logRequest({ path, status: 200, userId });
			return jsonResponse(request, { token, userId, plan: "free" }, 200);
		}

		if (request.method === "GET" && path === "/v1/me") {
			const token = parseBearerToken(request);
			const verified = token ? await verifyToken(token, env.TOKEN_SECRET) : null;
			if (!verified) {
				logRequest({ path, status: 401 });
				return jsonResponse(request, { code: "UNAUTHORIZED", error: "Invalid or missing token." }, 401);
			}

			const now = new Date();
			const dateKey = getUtcDateKey(now);
			const limit = parsePositiveInt(env.FREE_DAILY_LIMIT, 20);
			const used = await getUsage(env.CUETUTOR_KV, verified.sub, dateKey);
			const remaining = Math.max(0, limit - used);
			const resetAt = getNextUtcMidnightIso(now);

			logRequest({ path, status: 200, userId: verified.sub });
			return jsonResponse(
				request,
				{
					userId: verified.sub,
					plan: "free",
					usage: { used, limit, remaining, resetAt },
				},
				200,
			);
		}

		if (request.method === "POST" && path === "/v1/chat") {
			const token = parseBearerToken(request);
			const verified = token ? await verifyToken(token, env.TOKEN_SECRET) : null;
			if (!verified) {
				logRequest({ path, status: 401 });
				return jsonResponse(request, { code: "UNAUTHORIZED", error: "Invalid or missing token." }, 401);
			}

			let rawBody: unknown;
			try {
				rawBody = await request.json();
			} catch {
				logRequest({ path, status: 400, userId: verified.sub });
				return jsonResponse(request, { error: "Invalid JSON body." }, 400);
			}

			const validation = validateChatBody(rawBody);
			if (!validation.ok) {
				logRequest({ path, status: 400, userId: verified.sub });
				return jsonResponse(request, { error: validation.error }, 400);
			}

			const data = validation.data;
			const now = new Date();
			const dateKey = getUtcDateKey(now);
			const freeLimit = parsePositiveInt(env.FREE_DAILY_LIMIT, 20);
			const ipLimit = parsePositiveInt(env.IP_DAILY_LIMIT, 200);
			const ip = getClientIp(request);

			const [used, ipUsed] = await Promise.all([
				getUsage(env.CUETUTOR_KV, verified.sub, dateKey),
				getIpUsage(env.CUETUTOR_KV, ip, dateKey),
			]);

			const resetAt = getNextUtcMidnightIso(now);
			if (used >= freeLimit) {
				logRequest({ path, status: 429, userId: verified.sub });
				return jsonResponse(
					request,
					{
						code: "QUOTA_EXCEEDED",
						error: "Daily free quota exceeded.",
						usage: { used, limit: freeLimit, remaining: 0, resetAt },
					},
					429,
				);
			}

			if (ipUsed >= ipLimit) {
				logRequest({ path, status: 429, userId: verified.sub });
				return jsonResponse(
					request,
					{ code: "IP_LIMIT", error: "Daily IP limit exceeded." },
					429,
				);
			}

			const mapCacheKey =
				data.mode === "map" && data.videoId
					? `cache:map:v1:${data.videoId}:${data.explainLang}:${data.studyLevel}`
					: null;

			if (mapCacheKey) {
				const cachedText = await env.CUETUTOR_KV.get(mapCacheKey);
				if (cachedText) {
					const remaining = Math.max(0, freeLimit - used);
					logRequest({
						path,
						status: 200,
						userId: verified.sub,
						model: "cache",
						cache: "HIT",
					});
					return new Response(sseFromText(cachedText), {
						status: 200,
						headers: {
							"Content-Type": "text/event-stream; charset=utf-8",
							"Cache-Control": "no-cache",
							"X-CueTutor-Limit": String(freeLimit),
							"X-CueTutor-Remaining": String(remaining),
							"X-CueTutor-Model": "cache",
							"X-CueTutor-Cache": "HIT",
							...buildCorsHeaders(request),
						},
					});
				}
			}

			const promptText = buildPromptForMode({
				mode: data.mode,
				videoTitle: data.videoTitle,
				currentTime: data.currentTime,
				contextText: data.contextText,
				userQuestion: data.userQuestion,
				explainLang: data.explainLang,
				studyLevel: data.studyLevel,
			});
			const contents = buildContentsArray(data.chatHistory, promptText, data.mode);

			let geminiResult: { response: Response; model: string };
			try {
				geminiResult = await callGeminiWithFailover(contents, env, deps.fetch);
			} catch (err) {
				if (err instanceof AllModelsUnavailableError) {
					logRequest({ path, status: 503, userId: verified.sub, cache: "MISS" });
					return jsonResponse(
						request,
						{ code: "AI_UNAVAILABLE", error: "AI service is currently busy." },
						503,
					);
				}
				throw err;
			}

			const [nextUsed] = await Promise.all([
				incrementUsage(env.CUETUTOR_KV, verified.sub, used, dateKey),
				incrementIpUsage(env.CUETUTOR_KV, ip, ipUsed, dateKey),
			]);
			const remaining = Math.max(0, freeLimit - nextUsed);

			let responseStream: ReadableStream<Uint8Array> | null = geminiResult.response.body;
			if (mapCacheKey && responseStream) {
				const [clientStream, cacheStream] = responseStream.tee();
				responseStream = clientStream;
				ctx.waitUntil(
					collectSseText(cacheStream)
						.then((fullText) => {
							if (fullText) {
								return env.CUETUTOR_KV.put(mapCacheKey, fullText, {
									expirationTtl: MAP_CACHE_TTL_SECONDS,
								});
							}
							return undefined;
						})
						.catch((err) => {
							console.error(
								JSON.stringify({
									message: "map cache write failed",
									error: err instanceof Error ? err.message : String(err),
								}),
							);
						}),
				);
			}

			logRequest({
				path,
				status: 200,
				userId: verified.sub,
				model: geminiResult.model,
				cache: "MISS",
			});

			return new Response(responseStream, {
				status: 200,
				headers: {
					"Content-Type": "text/event-stream; charset=utf-8",
					"Cache-Control": "no-cache",
					"X-CueTutor-Limit": String(freeLimit),
					"X-CueTutor-Remaining": String(remaining),
					"X-CueTutor-Model": geminiResult.model,
					"X-CueTutor-Cache": "MISS",
					...buildCorsHeaders(request),
				},
			});
		}

		logRequest({ path, status: 404 });
		return jsonResponse(request, { error: "Not found" }, 404);
	} catch (error) {
		console.error(
			JSON.stringify({
				message: "unhandled error",
				path,
				error: error instanceof Error ? error.message : String(error),
			}),
		);
		return jsonResponse(request, { error: "Internal server error" }, 500);
	}
}

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		return handleRequest(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
