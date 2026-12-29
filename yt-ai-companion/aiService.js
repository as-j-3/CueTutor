const MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3-flash",
  "gemini-4-hydrogen",
  "gemini-2.5-flash-lite",
  "gemma-4-31b-it",
  "gemma-4-26b-it",
];

export const LANGUAGE_OPTIONS = {
  ar: "العربية (فصحى مبسّطة)",
  "ar-gulf": "العربية (لهجة سعودية/خليجية مبسّطة)",
  en: "English",
  es: "Español",
  fr: "Français",
  tr: "Türkçe",
  ur: "اردو",
  hi: "हिन्दी",
};

export const STUDY_LEVEL_OPTIONS = {
  beginner: "مبتدئ (تبسيط شديد وتشبيهات من الحياة اليومية)",
  university: "جامعي (توازن بين الدقة العلمية والوضوح)",
  advanced: "متقدم / مقابلات عمل (تركيز على التفاصيل العميقة والـ Trade-offs)",
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// تحويل الثواني إلى صيغة MM:SS أو HH:MM:SS
export function formatTime(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

// تحويل صيغة MM:SS أو HH:MM:SS إلى ثوانٍ صحيحة
export function parseTimestamp(str) {
  if (str == null) return null;
  const cleaned = String(str)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[^\d:]/g, "");
  if (!cleaned || !cleaned.includes(":")) return null;

  const parts = cleaned.split(":").map(Number);
  if (parts.some((n) => Number.isNaN(n) || n < 0)) return null;

  if (parts.length === 2) {
    const [m, s] = parts;
    if (s >= 60) return null;
    return m * 60 + s;
  }
  if (parts.length === 3) {
    const [h, m, s] = parts;
    if (m >= 60 || s >= 60) return null;
    return h * 3600 + m * 60 + s;
  }
  return null;
}

// بناء التعليمات والطلب حسب الوضع المختار واللغة ومستوى الشرح
function buildPromptForMode({
  mode = "chat",
  videoTitle,
  currentTime,
  contextText,
  userQuestion,
  explainLang = "ar",
  studyLevel = "university",
}) {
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
    taskBlock = `Task: Explain simply and directly what the speaker just said in the last minute. Highlight the main idea, clarify key technical terms, and include relevant [MM:SS] timestamps.`;
  } else if (mode === "map") {
    taskBlock = `Task: Create a structured lecture map covering the full video transcript chronologically.
- Start each section heading or bullet with its timestamp in [MM:SS] format.
- Summarize each section in 1-2 crisp lines.
- End with a short section listing the 3 most important takeaways from the lecture.`;
  } else if (mode === "example") {
    taskBlock = `Task: Explain the concept discussed at the current moment using one concrete, practical real-world example (and a short code or system-design snippet if the topic is technical/programming). Tie it back to the relevant [MM:SS] timestamp.`;
  } else {
    taskBlock = `User request: ${userQuestion}`;
  }

  return `${contextHeader}\n\n${commonRules}\n\n${taskBlock}`;
}

// بناء مصفوفة contents بتناوب صارم (user -> model -> ... -> user) لضمان توافق Gemini و Gemma
export function buildContentsArray(chatHistory, finalPromptText) {
  const contents = [];
  const recent = Array.isArray(chatHistory) ? chatHistory.slice(-6) : [];

  for (const item of recent) {
    if (!item || typeof item.text !== "string") continue;
    const text = item.text.trim();
    if (!text) continue;

    const role = item.role === "model" ? "model" : "user";

    // تجاهل أي رسالة نموذج في البداية حتى يبدأ التاريخ بـ user دائماً
    if (contents.length === 0 && role !== "user") continue;

    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) {
      // دمج الرسائل المتتالية من نفس الدور للحفاظ على التناوب الصارم
      prev.parts[0].text = `${prev.parts[0].text}\n\n${text}`;
    } else {
      contents.push({ role, parts: [{ text }] });
    }
  }

  // التأكد أن آخر عنصر قبل الطلب الحالي هو model حتى لا تتكرر رسالة user مرتين متتاليتين
  while (contents.length > 0 && contents[contents.length - 1].role !== "model") {
    contents.pop();
  }

  contents.push({
    role: "user",
    parts: [{ text: finalPromptText }],
  });

  return contents;
}

// تحليل آمن لاستجابة الاختبار التفاعلي بصيغة JSON
export function tryParseQuizJson(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) return null;

  let cleaned = rawText.trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  const startIdx = cleaned.indexOf("{");
  const endIdx = cleaned.lastIndexOf("}");
  if (startIdx === -1 || endIdx <= startIdx) return null;

  try {
    const parsed = JSON.parse(cleaned.slice(startIdx, endIdx + 1));
    if (!parsed || !Array.isArray(parsed.questions) || parsed.questions.length === 0) {
      return null;
    }

    const questions = parsed.questions
      .filter((q) => q && typeof q.question === "string" && Array.isArray(q.options) && q.options.length >= 2)
      .map((q) => {
        const opts = q.options.map((o) => String(o ?? "").trim()).filter(Boolean);
        const correctIndex = Number.isInteger(q.correctIndex)
          ? Math.max(0, Math.min(q.correctIndex, opts.length - 1))
          : 0;
        return {
          question: q.question.trim(),
          options: opts,
          correctIndex,
          explanation: typeof q.explanation === "string" ? q.explanation.trim() : "",
          timestamp: typeof q.timestamp === "string" ? q.timestamp.trim() : "",
        };
      })
      .filter((q) => q.options.length >= 2);

    if (questions.length === 0) return null;

    return {
      title: typeof parsed.title === "string" && parsed.title.trim()
        ? parsed.title.trim()
        : "اختبار سريع على الجزء الأخير",
      questions,
    };
  } catch {
    return null;
  }
}

// استخراج نص الدلتا من جزء JSON واحد في استجابة Gemini/Gemma
function extractTextFromCandidatePayload(obj) {
  const parts = obj?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join("");
}

// قراءة تدفق SSE القادم من Gemini أو الخادم الوسيط مع خطة احتياطية لـ JSON العادي
export async function readGeminiSse(response, onChunk) {
  if (!response.body || typeof response.body.getReader !== "function") {
    const rawData = await response.json();
    const text = extractTextFromCandidatePayload(rawData) || "";
    if (text) onChunk?.(text, text);
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let fullText = "";
  let rawFallback = "";

  const processLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith("data:")) return;
    const jsonStr = trimmed.slice(5).trim();
    if (!jsonStr || jsonStr === "[DONE]") return;

    try {
      const chunkObj = JSON.parse(jsonStr);
      const delta = extractTextFromCandidatePayload(chunkObj);
      if (delta) {
        fullText += delta;
        onChunk?.(fullText, delta);
      }
    } catch {
      // تجاهل الأسطر الجزئية غير المكتملة
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;

    const decoded = decoder.decode(value, { stream: true });
    rawFallback += decoded;
    buffer += decoded;

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      processLine(line);
    }
  }

  if (buffer.trim()) {
    processLine(buffer);
  }

  // خطة احتياطية إذا أرجع الخادم JSON عادياً بدلاً من SSE
  if (!fullText && rawFallback.trim()) {
    try {
      const parsed = JSON.parse(rawFallback);
      const candidateArr = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of candidateArr) {
        const delta = extractTextFromCandidatePayload(item);
        if (delta) fullText += delta;
      }
      if (fullText) {
        onChunk?.(fullText, fullText);
      }
    } catch {
      // لا يوجد JSON قابل للتحليل
    }
  }

  return fullText;
}

// إرسال الطلب بتدفق لحظي (SSE Streaming) مع تبديل تلقائي بين النماذج المجانية
export async function streamAskAI({
  apiKey,
  videoTitle,
  currentTime,
  contextText,
  userQuestion = "",
  mode = "chat",
  chatHistory = [],
  explainLang = "ar",
  studyLevel = "university",
  signal,
  onChunk,
}) {
  const finalPromptText = buildPromptForMode({
    mode,
    videoTitle,
    currentTime,
    contextText,
    userQuestion,
    explainLang,
    studyLevel,
  });

  const payload = JSON.stringify({
    contents: buildContentsArray(chatHistory, finalPromptText),
  });

  let lastErrorMessage = "فشل الاتصال بـ Gemini API.";

  for (const model of MODELS) {
    if (signal?.aborted) {
      throw new DOMException("تم إلغاء الطلب.", "AbortError");
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;

    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      signal,
    });

    if (!response.ok) {
      let errMsg = "";
      try {
        const errData = await response.json();
        errMsg = errData?.error?.message || "";
      } catch {
        errMsg = await response.text().catch(() => "");
      }

      lastErrorMessage = errMsg || lastErrorMessage;

      const shouldFallback =
        response.status === 503 ||
        response.status === 429 ||
        response.status === 404 ||
        /high demand|overloaded|unavailable|no longer available|not found|quota|rate limit/i.test(
          errMsg
        );

      if (shouldFallback) {
        await sleep(150);
        continue;
      }

      throw new Error(lastErrorMessage);
    }

    // قراءة التدفق (SSE) كلمة بكلمة
    const fullText = await readGeminiSse(response, onChunk);

    if (fullText) {
      return fullText;
    }

    // في حال أرجع النموذج استجابة فارغة ننتقل للبديل
    lastErrorMessage = "لم يتم استلام رد نصي من النموذج.";
  }

  if (/high demand|overloaded|unavailable/i.test(lastErrorMessage)) {
    throw new Error(
      "خوادم Gemini تشهد ضغطاً عالياً حالياً (503). انتظري ثواني وحاولي مرة أخرى."
    );
  }

  throw new Error(lastErrorMessage);
}

// غلاف متوافق مع الاستخدامات السابقة غير المتدفقة
export async function askAI(params) {
  return streamAskAI(params);
}
