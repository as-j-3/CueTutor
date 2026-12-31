import { deriveUserId, signToken, timingSafeCompare, verifyToken } from "./auth.ts";
import { parseLemonSqueezyWebhook, verifyLemonSqueezySignature } from "./billing.ts";
import {
	ensureSchema,
	getAdminStats,
	getUserById,
	isProActive,
	recordUsageEvent,
	updateSubscription,
	upsertAnonymousUser,
	upsertGoogleUser,
} from "./db.ts";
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
		"Access-Control-Allow-Headers": "Content-Type, Authorization, X-Admin-Key",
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

		// ضمان وجود جداول D1 تلقائياً قبل أي عملية تعتمد على قاعدة البيانات
		await ensureSchema(env.DB);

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
			const user = await upsertAnonymousUser(env.DB, userId);
			const token = await signToken(user.id, env.TOKEN_SECRET);
			await incrementRegisterCount(env.CUETUTOR_KV, ip, regCount, dateKey);

			logRequest({ path, status: 200, userId: user.id });
			return jsonResponse(request, { token, userId: user.id, plan: user.plan }, 200);
		}

		if (request.method === "POST" && path === "/v1/auth/google") {
			let body: unknown;
			try {
				body = await request.json();
			} catch {
				logRequest({ path, status: 400 });
				return jsonResponse(request, { error: "Invalid JSON body." }, 400);
			}

			const accessToken =
				body && typeof body === "object" && !Array.isArray(body)
					? (body as Record<string, unknown>).accessToken
					: undefined;

			if (typeof accessToken !== "string" || accessToken.trim().length < 10) {
				logRequest({ path, status: 400 });
				return jsonResponse(request, { error: "Valid Google accessToken is required." }, 400);
			}

			const googleRes = await deps.fetch(env.GOOGLE_USERINFO_URL, {
				method: "GET",
				headers: { Authorization: `Bearer ${accessToken.trim()}` },
			});

			if (!googleRes.ok) {
				logRequest({ path, status: 401 });
				return jsonResponse(
					request,
					{ code: "INVALID_GOOGLE_TOKEN", error: "Google token verification failed." },
					401,
				);
			}

			const profile = (await googleRes.json()) as {
				sub?: string;
				email?: string;
				name?: string;
				picture?: string;
			};

			if (!profile.sub || !profile.email) {
				logRequest({ path, status: 401 });
				return jsonResponse(
					request,
					{ code: "INVALID_GOOGLE_PROFILE", error: "Google account missing sub or email." },
					401,
				);
			}

			const user = await upsertGoogleUser(env.DB, {
				googleSub: profile.sub,
				email: profile.email,
				name: profile.name || profile.email.split("@")[0] || "User",
				picture: profile.picture || "",
			});

			const token = await signToken(user.id, env.TOKEN_SECRET);
			const now = new Date();
			const dateKey = getUtcDateKey(now);
			const limit = parsePositiveInt(env.FREE_DAILY_LIMIT, 20);
			const used = await getUsage(env.CUETUTOR_KV, user.id, dateKey);
			const pro = isProActive(user);

			logRequest({ path, status: 200, userId: user.id });
			return jsonResponse(
				request,
				{
					token,
					user: {
						id: user.id,
						email: user.email,
						name: user.name,
						picture: user.picture,
						plan: pro ? "pro" : "free",
						subscriptionStatus: user.subscription_status,
					},
					usage: {
						used,
						limit: pro ? null : limit,
						remaining: pro ? null : Math.max(0, limit - used),
						unlimited: pro,
						resetAt: getNextUtcMidnightIso(now),
					},
				},
				200,
			);
		}

		if (request.method === "GET" && path === "/v1/me") {
			const token = parseBearerToken(request);
			const verified = token ? await verifyToken(token, env.TOKEN_SECRET) : null;
			if (!verified) {
				logRequest({ path, status: 401 });
				return jsonResponse(
					request,
					{ code: "UNAUTHORIZED", error: "Invalid or missing token." },
					401,
				);
			}

			const user = await getUserById(env.DB, verified.sub);
			const pro = isProActive(user);
			const now = new Date();
			const dateKey = getUtcDateKey(now);
			const limit = parsePositiveInt(env.FREE_DAILY_LIMIT, 20);
			const used = await getUsage(env.CUETUTOR_KV, verified.sub, dateKey);
			const resetAt = getNextUtcMidnightIso(now);

			logRequest({ path, status: 200, userId: verified.sub });
			return jsonResponse(
				request,
				{
					userId: verified.sub,
					email: user?.email ?? null,
					name: user?.name ?? null,
					picture: user?.picture ?? null,
					isAuthenticated: Boolean(user?.google_sub),
					plan: pro ? "pro" : "free",
					subscriptionStatus: user?.subscription_status ?? "none",
					usage: {
						used,
						limit: pro ? null : limit,
						remaining: pro ? null : Math.max(0, limit - used),
						unlimited: pro,
						resetAt,
					},
				},
				200,
			);
		}

		if (request.method === "POST" && path === "/v1/billing/webhook") {
			const rawBody = await request.text();
			const sigHeader = request.headers.get("X-Signature");
			const validSig = await verifyLemonSqueezySignature(
				rawBody,
				sigHeader,
				env.LEMON_SQUEEZY_WEBHOOK_SECRET,
			);

			if (!validSig) {
				logRequest({ path, status: 401 });
				return jsonResponse(request, { code: "INVALID_SIGNATURE", error: "Invalid webhook signature." }, 401);
			}

			const parsed = parseLemonSqueezyWebhook(rawBody);
			if (!parsed) {
				logRequest({ path, status: 200 });
				return jsonResponse(request, { ok: true, handled: false }, 200);
			}

			const updatedUser = await updateSubscription(env.DB, {
				userId: parsed.userId,
				email: parsed.email,
				plan: parsed.plan,
				subscriptionStatus: parsed.subscriptionStatus,
				customerId: parsed.customerId,
				subscriptionId: parsed.subscriptionId,
				currentPeriodEnd: parsed.currentPeriodEnd,
			});

			logRequest({ path, status: 200, userId: updatedUser?.id });
			return jsonResponse(
				request,
				{
					ok: true,
					handled: true,
					event: parsed.eventName,
					userId: updatedUser?.id ?? null,
					plan: updatedUser?.plan ?? parsed.plan,
				},
				200,
			);
		}

		if (request.method === "GET" && path === "/v1/admin/stats") {
			const providedKey = request.headers.get("X-Admin-Key") || "";
			const ok = await timingSafeCompare(providedKey, env.ADMIN_API_KEY);
			if (!ok) {
				logRequest({ path, status: 401 });
				return jsonResponse(request, { code: "UNAUTHORIZED", error: "Invalid admin key." }, 401);
			}

			const stats = await getAdminStats(env.DB, getUtcDateKey());
			logRequest({ path, status: 200 });
			return jsonResponse(request, stats, 200);
		}

		if (request.method === "POST" && path === "/v1/chat") {
			const token = parseBearerToken(request);
			const verified = token ? await verifyToken(token, env.TOKEN_SECRET) : null;
			if (!verified) {
				logRequest({ path, status: 401 });
				return jsonResponse(
					request,
					{ code: "UNAUTHORIZED", error: "Invalid or missing token." },
					401,
				);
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

			const [userRecord, used, ipUsed] = await Promise.all([
				getUserById(env.DB, verified.sub),
				getUsage(env.CUETUTOR_KV, verified.sub, dateKey),
				getIpUsage(env.CUETUTOR_KV, ip, dateKey),
			]);
			const pro = isProActive(userRecord);

			const resetAt = getNextUtcMidnightIso(now);
			if (!pro && used >= freeLimit) {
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

			if (!pro && ipUsed >= ipLimit) {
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
					const remainingHeader = pro ? "unlimited" : String(Math.max(0, freeLimit - used));
					const limitHeader = pro ? "unlimited" : String(freeLimit);

					ctx.waitUntil(
						recordUsageEvent(env.DB, {
							userId: verified.sub,
							mode: data.mode,
							videoId: data.videoId,
							model: "cache",
							cached: true,
						}).catch(() => {}),
					);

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
							"X-CueTutor-Limit": limitHeader,
							"X-CueTutor-Remaining": remainingHeader,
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
			const limitHeader = pro ? "unlimited" : String(freeLimit);
			const remainingHeader = pro ? "unlimited" : String(Math.max(0, freeLimit - nextUsed));

			ctx.waitUntil(
				recordUsageEvent(env.DB, {
					userId: verified.sub,
					mode: data.mode,
					videoId: data.videoId,
					model: geminiResult.model,
					cached: false,
				}).catch(() => {}),
			);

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
					"X-CueTutor-Limit": limitHeader,
					"X-CueTutor-Remaining": remainingHeader,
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
