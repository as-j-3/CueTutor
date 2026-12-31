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

export async function verifyLemonSqueezySignature(
	rawBody: string,
	signatureHeader: string | null,
	secret: string,
): Promise<boolean> {
	if (!signatureHeader || !secret) return false;
	const expectedHex = await computeHmacHex(rawBody, secret);
	return timingSafeCompare(signatureHeader.trim().toLowerCase(), expectedHex);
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
