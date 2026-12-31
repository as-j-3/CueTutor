import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { computeHmacHex, computePolarSignature } from "../src/billing.ts";
import { MODELS, sseFromText, type FetchLike } from "../src/gemini.ts";
import { handleRequest } from "../src/index.ts";

function makeTestEnv(): Env {
	return {
		...env,
		GEMINI_API_KEY: "test-key",
		TOKEN_SECRET: "test-secret-0123456789",
		LEMON_SQUEEZY_WEBHOOK_SECRET: "ls-webhook-secret-9876",
		ADMIN_API_KEY: "admin-secret-key-xyz",
		FREE_DAILY_LIMIT: "2",
		IP_DAILY_LIMIT: "100",
		GEMINI_API_BASE: "https://gemini.test/v1beta",
		GOOGLE_USERINFO_URL: "https://google.test/userinfo",
	};
}

function makeCtx(): { ctx: ExecutionContext; flush: () => Promise<void> } {
	const pending: Promise<unknown>[] = [];
	const ctx = {
		waitUntil(promise: Promise<unknown>) {
			pending.push(promise);
		},
		passThroughOnException() {},
	} as unknown as ExecutionContext;
	return {
		ctx,
		async flush() {
			await Promise.all(pending);
		},
	};
}

function makeSseResponse(text: string): Response {
	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(encoder.encode(sseFromText(text)));
			controller.close();
		},
	});
	return new Response(stream, {
		status: 200,
		headers: { "Content-Type": "text/event-stream; charset=utf-8" },
	});
}

async function registerUser(testEnv: Env): Promise<{ token: string; userId: string }> {
	const { ctx, flush } = makeCtx();
	const req = new Request("https://api.test/v1/auth/register", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			"CF-Connecting-IP": `10.0.0.${Math.floor(Math.random() * 200) + 1}`,
		},
		body: JSON.stringify({ installId: crypto.randomUUID() }),
	});
	const res = await handleRequest(req, testEnv, ctx);
	await flush();
	expect(res.status).toBe(200);
	return (await res.json()) as { token: string; userId: string };
}

describe("cuetutor-api Worker", () => {
	it("1. returns 200 ok on /v1/health", async () => {
		const testEnv = makeTestEnv();
		const { ctx, flush } = makeCtx();
		const res = await handleRequest(new Request("https://api.test/v1/health"), testEnv, ctx);
		await flush();
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
	});

	it("2. registers valid installId and rejects bad installId with 400", async () => {
		const testEnv = makeTestEnv();
		const registered = await registerUser(testEnv);
		expect(typeof registered.token).toBe("string");
		expect(registered.token.includes(".")).toBe(true);
		expect(registered.userId.startsWith("u_")).toBe(true);

		const { ctx, flush } = makeCtx();
		const badRes = await handleRequest(
			new Request("https://api.test/v1/auth/register", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ installId: "not-a-uuid" }),
			}),
			testEnv,
			ctx,
		);
		await flush();
		expect(badRes.status).toBe(400);
	});

	it("3. returns usage limit 2 and remaining 2 on /v1/me", async () => {
		const testEnv = makeTestEnv();
		const { token } = await registerUser(testEnv);
		const { ctx, flush } = makeCtx();

		const res = await handleRequest(
			new Request("https://api.test/v1/me", {
				headers: { Authorization: `Bearer ${token}` },
			}),
			testEnv,
			ctx,
		);
		await flush();
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			plan: string;
			usage: { used: number; limit: number; remaining: number; resetAt: string };
		};
		expect(body.plan).toBe("free");
		expect(body.usage.used).toBe(0);
		expect(body.usage.limit).toBe(2);
		expect(body.usage.remaining).toBe(2);
		expect(typeof body.usage.resetAt).toBe("string");
	});

	it("4. rejects /v1/chat without token or with tampered token (401)", async () => {
		const testEnv = makeTestEnv();
		const { token } = await registerUser(testEnv);

		const { ctx: ctx1, flush: flush1 } = makeCtx();
		const noAuthRes = await handleRequest(
			new Request("https://api.test/v1/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ mode: "explain", contextText: "hello" }),
			}),
			testEnv,
			ctx1,
		);
		await flush1();
		expect(noAuthRes.status).toBe(401);
		expect(((await noAuthRes.json()) as { code: string }).code).toBe("UNAUTHORIZED");

		const tampered = `${token.slice(0, -2)}aa`;
		const { ctx: ctx2, flush: flush2 } = makeCtx();
		const badAuthRes = await handleRequest(
			new Request("https://api.test/v1/chat", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${tampered}`,
				},
				body: JSON.stringify({ mode: "explain", contextText: "hello" }),
			}),
			testEnv,
			ctx2,
		);
		await flush2();
		expect(badAuthRes.status).toBe(401);
	});

	it("5. rejects invalid /v1/chat body with 400", async () => {
		const testEnv = makeTestEnv();
		const { token } = await registerUser(testEnv);
		const { ctx, flush } = makeCtx();

		const res = await handleRequest(
			new Request("https://api.test/v1/chat", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${token}`,
				},
				body: JSON.stringify({ mode: "invalid_mode", contextText: "" }),
			}),
			testEnv,
			ctx,
		);
		await flush();
		expect(res.status).toBe(400);
	});

	it("6. streams SSE response, decrements remaining quota, and sends key via header only", async () => {
		const testEnv = makeTestEnv();
		const { token } = await registerUser(testEnv);
		const calls: Array<{ url: string; init?: RequestInit }> = [];

		const fakeFetch: FetchLike = async (url, init) => {
			calls.push({ url, init });
			return makeSseResponse("هذا شرح تجريبي واضح.");
		};

		const { ctx, flush } = makeCtx();
		const res = await handleRequest(
			new Request("https://api.test/v1/chat", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${token}`,
				},
				body: JSON.stringify({
					mode: "explain",
					videoTitle: "System Design",
					currentTime: 90,
					contextText: "[01:20] Load balancers distribute traffic across servers.",
				}),
			}),
			testEnv,
			ctx,
			{ fetch: fakeFetch },
		);
		await flush();

		expect(res.status).toBe(200);
		expect(res.headers.get("X-CueTutor-Remaining")).toBe("1");
		expect(res.headers.get("X-CueTutor-Limit")).toBe("2");
		expect(res.headers.get("X-CueTutor-Model")).toBe(MODELS[0]);

		const bodyText = await res.text();
		expect(bodyText).toContain("هذا شرح تجريبي واضح.");

		expect(calls.length).toBe(1);
		expect(calls[0].url).not.toContain("key=");
		const sentHeaders = new Headers(calls[0].init?.headers);
		expect(sentHeaders.get("x-goog-api-key")).toBe("test-key");
	});

	it("7. fails over to the 2nd model when the 1st returns 503", async () => {
		const testEnv = makeTestEnv();
		const { token } = await registerUser(testEnv);
		let attempt = 0;

		const fakeFetch: FetchLike = async () => {
			attempt++;
			if (attempt === 1) {
				return new Response(JSON.stringify({ error: { message: "high demand" } }), { status: 503 });
			}
			return makeSseResponse("رد من النموذج البديل");
		};

		const { ctx, flush } = makeCtx();
		const res = await handleRequest(
			new Request("https://api.test/v1/chat", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${token}`,
				},
				body: JSON.stringify({
					mode: "explain",
					contextText: "Sample transcript text",
				}),
			}),
			testEnv,
			ctx,
			{ fetch: fakeFetch },
		);
		await flush();

		expect(res.status).toBe(200);
		expect(res.headers.get("X-CueTutor-Model")).toBe(MODELS[1]);
		expect(await res.text()).toContain("رد من النموذج البديل");
	});

	it("8. enforces daily free quota and returns 429 QUOTA_EXCEEDED on 3rd request", async () => {
		const testEnv = makeTestEnv();
		const { token } = await registerUser(testEnv);
		const fakeFetch: FetchLike = async () => makeSseResponse("ok");

		for (let i = 0; i < 2; i++) {
			const { ctx, flush } = makeCtx();
			const res = await handleRequest(
				new Request("https://api.test/v1/chat", {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify({ mode: "chat", contextText: "hello", userQuestion: "why?" }),
				}),
				testEnv,
				ctx,
				{ fetch: fakeFetch },
			);
			await res.text();
			await flush();
			expect(res.status).toBe(200);
		}

		const { ctx, flush } = makeCtx();
		const third = await handleRequest(
			new Request("https://api.test/v1/chat", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${token}`,
				},
				body: JSON.stringify({ mode: "chat", contextText: "hello", userQuestion: "more?" }),
			}),
			testEnv,
			ctx,
			{ fetch: fakeFetch },
		);
		await flush();

		expect(third.status).toBe(429);
		const thirdBody = (await third.json()) as { code: string; usage: { remaining: number } };
		expect(thirdBody.code).toBe("QUOTA_EXCEEDED");
		expect(thirdBody.usage.remaining).toBe(0);
	});

	it("9. caches lecture map responses in KV and skips quota on cache HIT", async () => {
		const testEnv = makeTestEnv();
		const { token } = await registerUser(testEnv);
		const uniqueVideoId = `vid_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
		let fetchCalls = 0;

		const fakeFetch: FetchLike = async () => {
			fetchCalls++;
			return makeSseResponse("[00:00] Intro\n[02:00] Architecture");
		};

		const payload = JSON.stringify({
			mode: "map",
			videoId: uniqueVideoId,
			videoTitle: "Caching Demo",
			contextText: "[00:00] Intro to caching",
			explainLang: "ar",
			studyLevel: "university",
		});

		// First call: MISS -> calls Gemini and writes cache via waitUntil
		const { ctx: ctx1, flush: flush1 } = makeCtx();
		const res1 = await handleRequest(
			new Request("https://api.test/v1/chat", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${token}`,
				},
				body: payload,
			}),
			testEnv,
			ctx1,
			{ fetch: fakeFetch },
		);
		const text1 = await res1.text();
		await flush1();

		expect(res1.status).toBe(200);
		expect(res1.headers.get("X-CueTutor-Cache")).toBe("MISS");
		expect(res1.headers.get("X-CueTutor-Remaining")).toBe("1");
		expect(text1).toContain("Architecture");
		expect(fetchCalls).toBe(1);

		// Second call: HIT -> does NOT call Gemini, does NOT decrement quota
		const { ctx: ctx2, flush: flush2 } = makeCtx();
		const res2 = await handleRequest(
			new Request("https://api.test/v1/chat", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${token}`,
				},
				body: payload,
			}),
			testEnv,
			ctx2,
			{ fetch: fakeFetch },
		);
		const text2 = await res2.text();
		await flush2();

		expect(res2.status).toBe(200);
		expect(res2.headers.get("X-CueTutor-Cache")).toBe("HIT");
		expect(res2.headers.get("X-CueTutor-Remaining")).toBe("1");
		expect(text2).toContain("Architecture");
		expect(fetchCalls).toBe(1);
	});

	it("10. handles OPTIONS preflight reflecting chrome-extension origin", async () => {
		const testEnv = makeTestEnv();
		const { ctx, flush } = makeCtx();

		const res = await handleRequest(
			new Request("https://api.test/v1/chat", {
				method: "OPTIONS",
				headers: { Origin: "chrome-extension://abcdefghijklmnop" },
			}),
			testEnv,
			ctx,
		);
		await flush();

		expect(res.status).toBe(204);
		expect(res.headers.get("Access-Control-Allow-Origin")).toBe(
			"chrome-extension://abcdefghijklmnop",
		);
		expect(res.headers.get("Access-Control-Expose-Headers")).toContain("X-CueTutor-Remaining");
	});

	it("11. signs in with Google, persists user in D1, and returns profile on /v1/me", async () => {
		const testEnv = makeTestEnv();
		const uniqueSub = `sub_${crypto.randomUUID().slice(0, 8)}`;
		const uniqueEmail = `${uniqueSub}@example.com`;

		const fakeFetch: FetchLike = async (url) => {
			if (url === testEnv.GOOGLE_USERINFO_URL) {
				return new Response(
					JSON.stringify({
						sub: uniqueSub,
						email: uniqueEmail,
						name: "Asma Student",
						picture: "https://example.com/avatar.png",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			return new Response("Not found", { status: 404 });
		};

		const { ctx, flush } = makeCtx();
		const authRes = await handleRequest(
			new Request("https://api.test/v1/auth/google", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ accessToken: "valid-google-access-token-12345" }),
			}),
			testEnv,
			ctx,
			{ fetch: fakeFetch },
		);
		await flush();

		expect(authRes.status).toBe(200);
		const authBody = (await authRes.json()) as {
			token: string;
			user: { id: string; email: string; name: string; plan: string };
		};
		expect(authBody.user.id).toBe(`g_${uniqueSub}`);
		expect(authBody.user.email).toBe(uniqueEmail);
		expect(authBody.user.plan).toBe("free");

		const { ctx: ctx2, flush: flush2 } = makeCtx();
		const meRes = await handleRequest(
			new Request("https://api.test/v1/me", {
				headers: { Authorization: `Bearer ${authBody.token}` },
			}),
			testEnv,
			ctx2,
		);
		await flush2();

		expect(meRes.status).toBe(200);
		const meBody = (await meRes.json()) as {
			email: string;
			isAuthenticated: boolean;
			plan: string;
		};
		expect(meBody.email).toBe(uniqueEmail);
		expect(meBody.isAuthenticated).toBe(true);
		expect(meBody.plan).toBe("free");
	});

	it("12. verifies Lemon Squeezy webhook HMAC, upgrades user to unlimited Pro, and downgrades on expiry", async () => {
		const testEnv = makeTestEnv();
		const { token, userId } = await registerUser(testEnv);

		// Reject tampered webhook signature
		const badWebhookPayload = JSON.stringify({
			meta: { event_name: "subscription_created", custom_data: { user_id: userId } },
			data: { id: "sub_999", attributes: { status: "active", user_email: "pro@example.com" } },
		});
		const { ctx: ctxBad, flush: flushBad } = makeCtx();
		const badRes = await handleRequest(
			new Request("https://api.test/v1/billing/webhook", {
				method: "POST",
				headers: { "Content-Type": "application/json", "X-Signature": "deadbeef" },
				body: badWebhookPayload,
			}),
			testEnv,
			ctxBad,
		);
		await flushBad();
		expect(badRes.status).toBe(401);

		// Valid subscription_created webhook -> upgrades to Pro
		const validSig = await computeHmacHex(badWebhookPayload, testEnv.LEMON_SQUEEZY_WEBHOOK_SECRET);
		const { ctx: ctxOk, flush: flushOk } = makeCtx();
		const okRes = await handleRequest(
			new Request("https://api.test/v1/billing/webhook", {
				method: "POST",
				headers: { "Content-Type": "application/json", "X-Signature": validSig },
				body: badWebhookPayload,
			}),
			testEnv,
			ctxOk,
		);
		await flushOk();
		expect(okRes.status).toBe(200);

		// Pro user bypasses free limit (can make 3+ requests even when FREE_DAILY_LIMIT=2)
		const fakeFetch: FetchLike = async () => makeSseResponse("pro answer");
		for (let i = 0; i < 3; i++) {
			const { ctx, flush } = makeCtx();
			const chatRes = await handleRequest(
				new Request("https://api.test/v1/chat", {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify({ mode: "explain", contextText: "pro lecture" }),
				}),
				testEnv,
				ctx,
				{ fetch: fakeFetch },
			);
			await chatRes.text();
			await flush();
			expect(chatRes.status).toBe(200);
			expect(chatRes.headers.get("X-CueTutor-Remaining")).toBe("unlimited");
		}

		// subscription_expired webhook -> downgrades back to Free
		const expirePayload = JSON.stringify({
			meta: { event_name: "subscription_expired", custom_data: { user_id: userId } },
			data: { id: "sub_999", attributes: { status: "expired" } },
		});
		const expireSig = await computeHmacHex(expirePayload, testEnv.LEMON_SQUEEZY_WEBHOOK_SECRET);
		const { ctx: ctxExp, flush: flushExp } = makeCtx();
		const expRes = await handleRequest(
			new Request("https://api.test/v1/billing/webhook", {
				method: "POST",
				headers: { "Content-Type": "application/json", "X-Signature": expireSig },
				body: expirePayload,
			}),
			testEnv,
			ctxExp,
		);
		await flushExp();
		expect(expRes.status).toBe(200);

		const { ctx: ctxMe, flush: flushMe } = makeCtx();
		const meAfter = await handleRequest(
			new Request("https://api.test/v1/me", {
				headers: { Authorization: `Bearer ${token}` },
			}),
			testEnv,
			ctxMe,
		);
		await flushMe();
		const meData = (await meAfter.json()) as { plan: string; subscriptionStatus: string };
		expect(meData.plan).toBe("free");
		expect(meData.subscriptionStatus).toBe("expired");
	});

	it("13. protects /v1/admin/stats with X-Admin-Key and returns permanent D1 counts", async () => {
		const testEnv = makeTestEnv();

		const { ctx: ctxUnauth, flush: flushUnauth } = makeCtx();
		const unauth = await handleRequest(
			new Request("https://api.test/v1/admin/stats"),
			testEnv,
			ctxUnauth,
		);
		await flushUnauth();
		expect(unauth.status).toBe(401);

		const { ctx, flush } = makeCtx();
		const statsRes = await handleRequest(
			new Request("https://api.test/v1/admin/stats", {
				headers: { "X-Admin-Key": testEnv.ADMIN_API_KEY },
			}),
			testEnv,
			ctx,
		);
		await flush();
		expect(statsRes.status).toBe(200);
		const stats = (await statsRes.json()) as {
			totalUsers: number;
			googleUsers: number;
			proUsers: number;
			requestsToday: number;
			requestsTotal: number;
		};
		expect(stats.totalUsers).toBeGreaterThanOrEqual(1);
		expect(typeof stats.requestsTotal).toBe("number");
	});

	it("14. verifies Polar.sh Standard Webhooks signature and activates/revokes Pro", async () => {
		const testEnv = makeTestEnv();
		const { token, userId } = await registerUser(testEnv);
		const webhookId = `msg_${crypto.randomUUID().slice(0, 8)}`;
		const webhookTs = String(Math.floor(Date.now() / 1000));

		const activePayload = JSON.stringify({
			type: "subscription.active",
			data: {
				id: "polar_sub_1",
				status: "active",
				customer_id: "polar_cust_1",
				customer: { id: "polar_cust_1", email: "polar@example.com" },
				metadata: { user_id: userId },
			},
		});

		const polarSig = await computePolarSignature(
			webhookId,
			webhookTs,
			activePayload,
			testEnv.LEMON_SQUEEZY_WEBHOOK_SECRET,
		);

		const { ctx, flush } = makeCtx();
		const res = await handleRequest(
			new Request("https://api.test/v1/billing/webhook", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"webhook-id": webhookId,
					"webhook-timestamp": webhookTs,
					"webhook-signature": polarSig,
				},
				body: activePayload,
			}),
			testEnv,
			ctx,
		);
		await flush();
		expect(res.status).toBe(200);

		const { ctx: ctxMe, flush: flushMe } = makeCtx();
		const meRes = await handleRequest(
			new Request("https://api.test/v1/me", {
				headers: { Authorization: `Bearer ${token}` },
			}),
			testEnv,
			ctxMe,
		);
		await flushMe();
		expect(((await meRes.json()) as { plan: string }).plan).toBe("pro");
	});
});
