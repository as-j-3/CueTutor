import type { GeminiContent } from "./prompts.ts";

export const MODELS = [
	"gemini-3.5-flash-lite",
	"gemini-3.1-flash-lite",
	"gemini-3.8-flash",
	"gemini-3.6-flash",
	"gemini-3-flash",
	"gemini-4-hydrogen",
	"gemini-2.5-flash-lite",
	"gemma-4-31b-it",
	"gemma-4-26b-it",
] as const;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const FAILOVER_PATTERN =
	/high demand|overloaded|unavailable|no longer available|not found|quota|rate limit/i;

export class AllModelsUnavailableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AllModelsUnavailableError";
	}
}

export async function callGeminiWithFailover(
	contents: GeminiContent[],
	env: Env,
	fetchFn: FetchLike,
): Promise<{ response: Response; model: string }> {
	const base = env.GEMINI_API_BASE.replace(/\/+$/g, "");
	const payload = JSON.stringify({ contents });
	let lastErrorMessage = "All Gemini models are currently unavailable.";

	for (const model of MODELS) {
		const endpoint = `${base}/models/${model}:streamGenerateContent?alt=sse`;

		const response = await fetchFn(endpoint, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-goog-api-key": env.GEMINI_API_KEY,
			},
			body: payload,
		});

		if (response.ok) {
			return { response, model };
		}

		let errMsg = "";
		try {
			const text = await response.text();
			try {
				const parsed = JSON.parse(text) as { error?: { message?: string } };
				errMsg = parsed?.error?.message || text;
			} catch {
				errMsg = text;
			}
		} catch {
			errMsg = `Upstream error (${response.status})`;
		}

		lastErrorMessage = errMsg || lastErrorMessage;

		const shouldFailover =
			response.status === 503 ||
			response.status === 429 ||
			response.status === 404 ||
			FAILOVER_PATTERN.test(errMsg);

		if (shouldFailover) {
			continue;
		}

		throw new Error(lastErrorMessage);
	}

	throw new AllModelsUnavailableError(lastErrorMessage);
}

function extractCandidateText(obj: unknown): string {
	const candidates = (obj as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> })
		?.candidates;
	const parts = candidates?.[0]?.content?.parts;
	if (!Array.isArray(parts)) return "";
	return parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join("");
}

export async function collectSseText(
	stream: ReadableStream<Uint8Array>,
	maxChars = 100000,
): Promise<string> {
	const reader = stream.getReader();
	const decoder = new TextDecoder("utf-8");
	let buffer = "";
	let fullText = "";

	const processLine = (line: string): void => {
		const trimmed = line.trim();
		if (!trimmed || !trimmed.startsWith("data:")) return;
		const jsonStr = trimmed.slice(5).trim();
		if (!jsonStr || jsonStr === "[DONE]") return;
		try {
			const chunk = JSON.parse(jsonStr);
			const delta = extractCandidateText(chunk);
			if (delta && fullText.length < maxChars) {
				fullText += delta.slice(0, maxChars - fullText.length);
			}
		} catch {
			// Ignore malformed partial SSE frames
		}
	};

	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const lines = buffer.split("\n");
			buffer = lines.pop() ?? "";
			for (const line of lines) {
				processLine(line);
			}
		}
		if (buffer.trim()) {
			processLine(buffer);
		}
	} finally {
		reader.releaseLock();
	}

	return fullText;
}

export function sseFromText(text: string): string {
	const payload = {
		candidates: [
			{
				content: {
					parts: [{ text }],
				},
			},
		],
	};
	return `data: ${JSON.stringify(payload)}\n\n`;
}
