// إرسال السياق والسؤال إلى Gemini API وإرجاع الشرح بالعربي
export async function askAI({ apiKey, videoTitle, currentTime, contextText, userQuestion }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;

  const systemPrompt = `أنت مساعد تعليمي ذكي تتابع فيديو يوتيوب مع المستخدم.
عنوان الفيديو: ${videoTitle}
التوقيت الحالي: ${formatTime(currentTime)}
نص المقطع الذي يُعرض حالياً:
"""
${contextText}
"""

المطلوب:
- اشرح بالعربية بأسلوب واضح، مباشر، ومبسّط.
- حافظ على المصطلحات التقنية بالإنجليزية مع توضيح معناها بالعربي عند الحاجة.
- التزم بسياق المقطع المذكور أعلاه ولا تطل في المقدمات.`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [{ text: `${systemPrompt}\n\nطلب المستخدم: ${userQuestion}` }],
        },
      ],
    }),
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error?.message || "فشل الاتصال بـ Gemini API.");
  }

  return data.candidates?.[0]?.content?.parts?.[0]?.text || "لم يتم استلام رد.";
}

// تحويل الثواني إلى صيغة MM:SS
export function formatTime(totalSeconds) {
  const mins = Math.floor(totalSeconds / 60);
  const secs = Math.floor(totalSeconds % 60);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}
