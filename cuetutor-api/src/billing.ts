import { timingSafeCompare } from "./auth.ts";

const encoder = new TextEncoder();

export interface ParsedBillingEvent {
	eventName: string;
	userId?: string;
	email?: string;
	plan: "free" | "pro";
	subscriptionStatus: string;
	customerId?: string;
	subscriptionId?: string;
	currentPeriodEnd?: string | null;
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary);
}

function decodeWebhookSecretBytes(secret: string): Uint8Array {
	const trimmed = secret.trim();
	if (trimmed.startsWith("whsec_")) {
		const rawB64 = trimmed.slice(6);
		try {
			const bin = atob(rawB64);
			const out = new Uint8Array(bin.length);
			for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
			return out;
		} catch {
			// Fallback to UTF-8 bytes
		}
	}
	return encoder.encode(trimmed);
}

export async function computeHmacHex(rawBody: string, secret: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sigBuffer = await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody));
	return Array.from(new Uint8Array(sigBuffer))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

export async function computePolarSignature(
	webhookId: string,
	webhookTimestamp: string,
	rawBody: string,
	secret: string,
): Promise<string> {
	const keyBytes = decodeWebhookSecretBytes(secret);
	const key = await crypto.subtle.importKey(
		"raw",
		keyBytes,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signedPayload = `${webhookId}.${webhookTimestamp}.${rawBody}`;
	const sigBuffer = await crypto.subtle.sign("HMAC", key, encoder.encode(signedPayload));
	return `v1,${bytesToBase64(new Uint8Array(sigBuffer))}`;
}

export async function verifyPolarSignature(
	rawBody: string,
	headers: Headers,
	secret: string,
): Promise<boolean> {
	if (!secret) return false;
	const webhookId = headers.get("webhook-id") || "";
	const webhookTimestamp = headers.get("webhook-timestamp") || "";
	const sigHeader = headers.get("webhook-signature") || "";
	if (!webhookId || !webhookTimestamp || !sigHeader) return false;

	// Standard Webhooks replay protection (5 minutes tolerance)
	const tsSec = Number.parseInt(webhookTimestamp, 10);
	const nowSec = Math.floor(Date.now() / 1000);
	if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > 300) {
		return false;
	}

	const expected = await computePolarSignature(webhookId, webhookTimestamp, rawBody, secret);
	const candidates = sigHeader.split(/\s+/).filter(Boolean);
	for (const candidate of candidates) {
		if (await timingSafeCompare(candidate, expected)) {
			return true;
		}
	}
	return false;
}

export async function verifyLemonSqueezySignature(
	rawBody: string,
	signatureHeader: string | null,
	secret: string,
): Promise<boolean> {
	if (!signatureHeader || !secret) return false;
	const expectedHex = await computeHmacHex(rawBody, secret);
	return timingSafeCompare(signatureHeader.trim().toLowerCase(), expectedHex);
}

export async function verifyBillingWebhookSignature(
	rawBody: string,
	headers: Headers,
	secret: string,
): Promise<"polar" | "lemonsqueezy" | null> {
	if (headers.get("webhook-signature")) {
		const ok = await verifyPolarSignature(rawBody, headers, secret);
		return ok ? "polar" : null;
	}
	if (headers.get("X-Signature")) {
		const ok = await verifyLemonSqueezySignature(rawBody, headers.get("X-Signature"), secret);
		return ok ? "lemonsqueezy" : null;
	}
	return null;
}

export function parsePolarWebhook(rawBody: string): ParsedBillingEvent | null {
	let payload: unknown;
	try {
		payload = JSON.parse(rawBody);
	} catch {
		return null;
	}

	if (!payload || typeof payload !== "object") return null;
	const root = payload as {
		type?: string;
		data?: {
			id?: string;
			status?: string;
			email?: string;
			customer_id?: string;
			current_period_end?: string | null;
			ends_at?: string | null;
			customer?: { id?: string; email?: string; external_id?: string };
			metadata?: Record<string, unknown>;
			active_subscriptions?: Array<{ id?: string; current_period_end?: string | null }>;
		};
	};

	const eventName = root.type || "";
	const data = root.data;
	if (!eventName || !data) return null;

	const metaUserId =
		typeof data.metadata?.user_id === "string"
			? data.metadata.user_id.trim()
			: typeof data.metadata?.userId === "string"
				? data.metadata.userId.trim()
				: typeof data.customer?.external_id === "string"
					? data.customer.external_id.trim()
					: undefined;

	const email =
		(typeof data.customer?.email === "string" && data.customer.email.trim()) ||
		(typeof data.email === "string" && data.email.trim()) ||
		undefined;

	const customerId = data.customer_id || data.customer?.id || undefined;
	const subscriptionId = data.id || undefined;
	const currentPeriodEnd = data.current_period_end || data.ends_at || null;
	const rawStatus = (data.status || "").toLowerCase();

	if (
		eventName === "subscription.active" ||
		eventName === "subscription.uncanceled" ||
		eventName === "order.paid"
	) {
		return {
			eventName,
			userId: metaUserId,
			email,
			plan: "pro",
			subscriptionStatus: "active",
			customerId,
			subscriptionId,
			currentPeriodEnd,
		};
	}

	if (eventName === "subscription.created" || eventName === "subscription.updated") {
		if (rawStatus === "revoked" || rawStatus === "unpaid" || rawStatus === "incomplete_expired") {
			return {
				eventName,
				userId: metaUserId,
				email,
				plan: "free",
				subscriptionStatus: "expired",
				customerId,
				subscriptionId,
				currentPeriodEnd,
			};
		}
		if (rawStatus === "active" || rawStatus === "trialing") {
			return {
				eventName,
				userId: metaUserId,
				email,
				plan: "pro",
				subscriptionStatus: "active",
				customerId,
				subscriptionId,
				currentPeriodEnd,
			};
		}
		return null;
	}

	if (eventName === "subscription.canceled") {
		return {
			eventName,
			userId: metaUserId,
			email,
			plan: "pro",
			subscriptionStatus: "cancelled",
			customerId,
			subscriptionId,
			currentPeriodEnd,
		};
	}

	if (eventName === "subscription.revoked") {
		return {
			eventName,
			userId: metaUserId,
			email,
			plan: "free",
			subscriptionStatus: "expired",
			customerId,
			subscriptionId,
			currentPeriodEnd,
		};
	}

	if (eventName === "customer.state_changed") {
		const activeSubs = Array.isArray(data.active_subscriptions) ? data.active_subscriptions : [];
		const hasActive = activeSubs.length > 0;
		return {
			eventName,
			userId: metaUserId,
			email,
			plan: hasActive ? "pro" : "free",
			subscriptionStatus: hasActive ? "active" : "expired",
			customerId: data.id || customerId,
			subscriptionId: activeSubs[0]?.id,
			currentPeriodEnd: activeSubs[0]?.current_period_end || null,
		};
	}

	return null;
}

export function parseLemonSqueezyWebhook(rawBody: string): ParsedBillingEvent | null {
	let payload: unknown;
	try {
		payload = JSON.parse(rawBody);
	} catch {
		return null;
	}

	if (!payload || typeof payload !== "object") return null;
	const root = payload as {
		meta?: {
			event_name?: string;
			custom_data?: { user_id?: string };
		};
		data?: {
			id?: string | number;
			attributes?: {
				status?: string;
				user_email?: string;
				customer_id?: string | number;
				renews_at?: string | null;
				ends_at?: string | null;
			};
		};
	};

	const eventName = root.meta?.event_name || "";
	if (!eventName) return null;

	const attrs = root.data?.attributes || {};
	const userId =
		typeof root.meta?.custom_data?.user_id === "string" && root.meta.custom_data.user_id.trim()
			? root.meta.custom_data.user_id.trim()
			: undefined;
	const email =
		typeof attrs.user_email === "string" && attrs.user_email.trim()
			? attrs.user_email.trim()
			: undefined;
	const customerId = attrs.customer_id != null ? String(attrs.customer_id) : undefined;
	const subscriptionId = root.data?.id != null ? String(root.data.id) : undefined;
	const currentPeriodEnd = attrs.renews_at || attrs.ends_at || null;
	const rawStatus = (attrs.status || "").toLowerCase();

	if (
		eventName === "subscription_created" ||
		eventName === "subscription_resumed" ||
		eventName === "order_created"
	) {
		return {
			eventName,
			userId,
			email,
			plan: "pro",
			subscriptionStatus: "active",
			customerId,
			subscriptionId,
			currentPeriodEnd,
		};
	}

	if (eventName === "subscription_updated") {
		if (rawStatus === "expired" || rawStatus === "unpaid") {
			return {
				eventName,
				userId,
				email,
				plan: "free",
				subscriptionStatus: "expired",
				customerId,
				subscriptionId,
				currentPeriodEnd,
			};
		}
		return {
			eventName,
			userId,
			email,
			plan: "pro",
			subscriptionStatus: rawStatus || "active",
			customerId,
			subscriptionId,
			currentPeriodEnd,
		};
	}

	if (eventName === "subscription_cancelled") {
		return {
			eventName,
			userId,
			email,
			plan: "pro",
			subscriptionStatus: "cancelled",
			customerId,
			subscriptionId,
			currentPeriodEnd,
		};
	}

	if (eventName === "subscription_expired") {
		return {
			eventName,
			userId,
			email,
			plan: "free",
			subscriptionStatus: "expired",
			customerId,
			subscriptionId,
			currentPeriodEnd,
		};
	}

	if (eventName === "subscription_payment_failed") {
		return {
			eventName,
			userId,
			email,
			plan: "pro",
			subscriptionStatus: "past_due",
			customerId,
			subscriptionId,
			currentPeriodEnd,
		};
	}

	return null;
}
