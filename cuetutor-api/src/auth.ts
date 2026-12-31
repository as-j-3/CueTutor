const encoder = new TextEncoder();
const decoder = new TextDecoder();

const TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

export interface TokenPayload {
	v: number;
	sub: string;
	iat: number;
	exp: number;
}

function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array | null {
	if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
	const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
	try {
		const binary = atob(padded);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) {
			bytes[i] = binary.charCodeAt(i);
		}
		return bytes;
	} catch {
		return null;
	}
}

async function importHmacKey(secret: string, usages: ("sign" | "verify")[]): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		usages,
	);
}

export async function deriveUserId(installId: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(installId));
	const hex = Array.from(new Uint8Array(digest))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
	return `u_${hex.slice(0, 32)}`;
}

export async function timingSafeCompare(provided: string, expected: string): Promise<boolean> {
	if (!provided || !expected) return false;
	const [providedHash, expectedHash] = await Promise.all([
		crypto.subtle.digest("SHA-256", encoder.encode(provided)),
		crypto.subtle.digest("SHA-256", encoder.encode(expected)),
	]);
	return crypto.subtle.timingSafeEqual(providedHash, expectedHash);
}

export async function signToken(sub: string, secret: string): Promise<string> {
	const iat = Math.floor(Date.now() / 1000);
	const payload: TokenPayload = {
		v: 1,
		sub,
		iat,
		exp: iat + TOKEN_TTL_SECONDS,
	};
	const payloadB64 = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
	const key = await importHmacKey(secret, ["sign"]);
	const sigBuffer = await crypto.subtle.sign("HMAC", key, encoder.encode(payloadB64));
	const sigB64 = bytesToBase64Url(new Uint8Array(sigBuffer));
	return `${payloadB64}.${sigB64}`;
}

export async function verifyToken(token: string, secret: string): Promise<{ sub: string } | null> {
	if (!token || !secret) return null;
	const parts = token.split(".");
	if (parts.length !== 2) return null;

	const [payloadB64, sigB64] = parts;
	const sigBytes = base64UrlToBytes(sigB64);
	const payloadBytes = base64UrlToBytes(payloadB64);
	if (!sigBytes || !payloadBytes) return null;

	try {
		const key = await importHmacKey(secret, ["verify"]);
		const isValid = await crypto.subtle.verify(
			"HMAC",
			key,
			sigBytes,
			encoder.encode(payloadB64),
		);
		if (!isValid) return null;

		const parsed = JSON.parse(decoder.decode(payloadBytes)) as Partial<TokenPayload>;
		const nowSec = Math.floor(Date.now() / 1000);
		if (
			parsed.v !== 1 ||
			typeof parsed.sub !== "string" ||
			!parsed.sub ||
			typeof parsed.exp !== "number" ||
			parsed.exp <= nowSec
		) {
			return null;
		}
		return { sub: parsed.sub };
	} catch {
		return null;
	}
}
