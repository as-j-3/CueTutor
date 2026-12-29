import {
	LANGUAGE_OPTIONS,
	STUDY_LEVEL_OPTIONS,
	type ChatHistoryItem,
	type ExplainLang,
	type StudyLevel,
	type StudyMode,
} from "./prompts.ts";

const VALID_MODES = new Set<StudyMode>(["explain", "map", "example", "quiz", "chat"]);
const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{6,20}$/;

export interface ValidatedChatRequest {
	mode: StudyMode;
	videoId?: string;
	videoTitle: string;
	currentTime: number;
	contextText: string;
	userQuestion: string;
	explainLang: ExplainLang;
	studyLevel: StudyLevel;
	chatHistory: ChatHistoryItem[];
}

export type ValidationResult =
	| { ok: true; data: ValidatedChatRequest }
	| { ok: false; error: string };

export function validateChatBody(raw: unknown): ValidationResult {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "Request body must be a JSON object." };
	}

	const body = raw as Record<string, unknown>;

	if (typeof body.mode !== "string" || !VALID_MODES.has(body.mode as StudyMode)) {
		return { ok: false, error: "Invalid or missing mode." };
	}
	const mode = body.mode as StudyMode;

	if (typeof body.contextText !== "string") {
		return { ok: false, error: "contextText is required." };
	}
	const contextText = body.contextText.trim();
	if (contextText.length < 1 || contextText.length > 20000) {
		return { ok: false, error: "contextText must be between 1 and 20000 characters." };
	}

	let userQuestion = "";
	if (body.userQuestion !== undefined) {
		if (typeof body.userQuestion !== "string") {
			return { ok: false, error: "userQuestion must be a string." };
		}
		if (body.userQuestion.length > 2000) {
			return { ok: false, error: "userQuestion exceeds 2000 characters." };
		}
		userQuestion = body.userQuestion.trim();
	}

	let videoTitle = "";
	if (body.videoTitle !== undefined) {
		if (typeof body.videoTitle !== "string") {
			return { ok: false, error: "videoTitle must be a string." };
		}
		if (body.videoTitle.length > 300) {
			return { ok: false, error: "videoTitle exceeds 300 characters." };
		}
		videoTitle = body.videoTitle.trim();
	}

	let currentTime = 0;
	if (body.currentTime !== undefined) {
		if (
			typeof body.currentTime !== "number" ||
			!Number.isFinite(body.currentTime) ||
			body.currentTime < 0
		) {
			return { ok: false, error: "currentTime must be a finite number >= 0." };
		}
		currentTime = Math.floor(body.currentTime);
	}

	let videoId: string | undefined;
	if (body.videoId !== undefined && body.videoId !== null && body.videoId !== "") {
		if (typeof body.videoId !== "string" || !VIDEO_ID_REGEX.test(body.videoId)) {
			return { ok: false, error: "Invalid videoId format." };
		}
		videoId = body.videoId;
	}

	let explainLang: ExplainLang = "ar";
	if (body.explainLang !== undefined) {
		if (typeof body.explainLang !== "string" || !(body.explainLang in LANGUAGE_OPTIONS)) {
			return { ok: false, error: "Unsupported explainLang." };
		}
		explainLang = body.explainLang as ExplainLang;
	}

	let studyLevel: StudyLevel = "university";
	if (body.studyLevel !== undefined) {
		if (typeof body.studyLevel !== "string" || !(body.studyLevel in STUDY_LEVEL_OPTIONS)) {
			return { ok: false, error: "Unsupported studyLevel." };
		}
		studyLevel = body.studyLevel as StudyLevel;
	}

	const chatHistory: ChatHistoryItem[] = [];
	if (body.chatHistory !== undefined) {
		if (!Array.isArray(body.chatHistory) || body.chatHistory.length > 6) {
			return { ok: false, error: "chatHistory must be an array of at most 6 items." };
		}
		for (const item of body.chatHistory) {
			if (!item || typeof item !== "object" || Array.isArray(item)) {
				return { ok: false, error: "Invalid chatHistory item." };
			}
			const rec = item as Record<string, unknown>;
			if (rec.role !== "user" && rec.role !== "model") {
				return { ok: false, error: "chatHistory item role must be 'user' or 'model'." };
			}
			if (typeof rec.text !== "string" || rec.text.length > 4000) {
				return { ok: false, error: "chatHistory item text must be a string <= 4000 chars." };
			}
			chatHistory.push({ role: rec.role, text: rec.text });
		}
	}

	return {
		ok: true,
		data: {
			mode,
			videoId,
			videoTitle,
			currentTime,
			contextText,
			userQuestion,
			explainLang,
			studyLevel,
			chatHistory,
		},
	};
}
