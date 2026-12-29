export const LANGUAGE_OPTIONS = {
	ar: "العربية (فصحى مبسّطة)",
	"ar-gulf": "العربية (لهجة سعودية/خليجية مبسّطة)",
	en: "English",
	es: "Español",
	fr: "Français",
	tr: "Türkçe",
	ur: "اردو",
	hi: "हिन्दी",
} as const;

export const STUDY_LEVEL_OPTIONS = {
	beginner: "مبتدئ (تبسيط شديد وتشبيهات من الحياة اليومية)",
	university: "جامعي (توازن بين الدقة العلمية والوضوح)",
	advanced: "متقدم / مقابلات عمل (تركيز على التفاصيل العميقة والـ Trade-offs)",
} as const;

export type ExplainLang = keyof typeof LANGUAGE_OPTIONS;
export type StudyLevel = keyof typeof STUDY_LEVEL_OPTIONS;
export type StudyMode = "explain" | "map" | "example" | "quiz" | "chat";

export interface ChatHistoryItem {
	role: "user" | "model";
	text: string;
}

export interface GeminiContent {
	role: "user" | "model";
	parts: Array<{ text: string }>;
}

export function formatTime(totalSeconds: number): string {
	const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
	const hrs = Math.floor(safe / 3600);
	const mins = Math.floor((safe % 3600) / 60);
	const secs = safe % 60;
	if (hrs > 0) {
		return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
	}
	return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function buildPromptForMode(params: {
	mode: StudyMode;
	videoTitle: string;
	currentTime: number;
	contextText: string;
	userQuestion: string;
	explainLang: ExplainLang;
	studyLevel: StudyLevel;
}): string {
	const { mode, videoTitle, currentTime, contextText, userQuestion, explainLang, studyLevel } =
		params;
	const langLabel = LANGUAGE_OPTIONS[explainLang] || LANGUAGE_OPTIONS.ar;
	const levelLabel = STUDY_LEVEL_OPTIONS[studyLevel] || STUDY_LEVEL_OPTIONS.university;
	const isFullMode = mode === "map";

	const contextHeader = isFullMode
		? `You are a smart study tutor following a YouTube video with the learner.
Video title: ${videoTitle}
Current playback time: ${formatTime(currentTime)}
Output language: ${langLabel}
Explanation level: ${levelLabel}

Full video transcript with timestamps:
"""
${contextText}
"""`
		: `You are a smart study tutor following a YouTube video with the learner.
Video title: ${videoTitle}
Current playback time: ${formatTime(currentTime)}
Output language: ${langLabel}
Explanation level: ${levelLabel}

Transcript around the current moment:
"""
${contextText}
"""`;

	const commonRules = `General rules:
- Always respond strictly in the requested output language: ${langLabel}.
- Adapt depth and vocabulary to the explanation level: ${levelLabel}.
- Keep essential technical terms in English alongside a brief explanation in the output language when helpful.
- Cite relevant timestamps from the transcript using exact [MM:SS] (or [HH:MM:SS]) format when referring to moments.
- Be clear, direct, and skip unnecessary fluff.`;

	if (mode === "quiz") {
		return `${contextHeader}

Task: Create a quick interactive comprehension quiz of EXACTLY 3 multiple-choice questions based strictly on the transcript segment above.
Language rule: Write "title", "question", all 4 "options", and "explanation" strictly in ${langLabel} (keep technical English terms as needed).
Level rule: Match the difficulty to ${levelLabel}.

CRITICAL OUTPUT FORMAT:
Return ONLY valid JSON with NO markdown prose or commentary outside the JSON object, matching this exact schema:
{
  "title": "Quick quiz title in ${langLabel}",
  "questions": [
    {
      "question": "Question text",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctIndex": 0,
      "explanation": "Short clear explanation of why this answer is right",
      "timestamp": "MM:SS"
    }
  ]
}`;
	}

	let taskBlock = "";
	if (mode === "explain") {
		taskBlock =
			"Task: Explain simply and directly what the speaker just said in the last minute. Highlight the main idea, clarify key technical terms, and include relevant [MM:SS] timestamps.";
	} else if (mode === "map") {
		taskBlock = `Task: Create a structured lecture map covering the full video transcript chronologically.
- Start each section heading or bullet with its timestamp in [MM:SS] format.
- Summarize each section in 1-2 crisp lines.
- End with a short section listing the 3 most important takeaways from the lecture.`;
	} else if (mode === "example") {
		taskBlock =
			"Task: Explain the concept discussed at the current moment using one concrete, practical real-world example (and a short code or system-design snippet if the topic is technical/programming). Tie it back to the relevant [MM:SS] timestamp.";
	} else {
		taskBlock = `User request: ${userQuestion}`;
	}

	return `${contextHeader}\n\n${commonRules}\n\n${taskBlock}`;
}

export function buildContentsArray(
	chatHistory: ChatHistoryItem[],
	finalPromptText: string,
	mode: StudyMode = "chat",
): GeminiContent[] {
	const contents: GeminiContent[] = [];
	const recent = mode === "map" ? [] : chatHistory.slice(-6);

	for (const item of recent) {
		const text = item.text.trim();
		if (!text) continue;

		const role = item.role === "model" ? "model" : "user";
		if (contents.length === 0 && role !== "user") continue;

		const prev = contents[contents.length - 1];
		if (prev && prev.role === role) {
			prev.parts[0].text = `${prev.parts[0].text}\n\n${text}`;
		} else {
			contents.push({ role, parts: [{ text }] });
		}
	}

	while (contents.length > 0 && contents[contents.length - 1].role !== "model") {
		contents.pop();
	}

	contents.push({
		role: "user",
		parts: [{ text: finalPromptText }],
	});

	return contents;
}
