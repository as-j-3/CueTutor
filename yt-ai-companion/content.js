if (!window.__ytAiCompanionLoaded) {
  window.__ytAiCompanionLoaded = true;

  let cachedVideoId = null;
  let cachedTranscript = [];

  // استخراج معرف الفيديو الحالي من الرابط (يدعم watch و shorts)
  function getCurrentVideoId() {
    const params = new URLSearchParams(window.location.search);
    const v = params.get("v");
    if (v) return v;

    const shortsMatch = window.location.pathname.match(/\/shorts\/([a-zA-Z0-9_-]+)/);
    return shortsMatch ? shortsMatch[1] : null;
  }

// استخراج مصفوفة مسارات الترجمة من كود الصفحة بطريقة آمنة ضد الأقواس المتداخلة
function extractCaptionTracks(html) {
  const marker = '"captionTracks":';
  const startIdx = html.indexOf(marker);
  if (startIdx === -1) return null;

  const arrayStart = html.indexOf("[", startIdx);
  if (arrayStart === -1) return null;

  let depth = 0;
  for (let i = arrayStart; i < html.length; i++) {
    if (html[i] === "[") depth++;
    else if (html[i] === "]") depth--;

    if (depth === 0) {
      const jsonStr = html.slice(arrayStart, i + 1);
      return JSON.parse(jsonStr);
    }
  }
  return null;
}

// جلب نص الترجمة مع التوقيتات وتخزينه مؤقتاً للفيديو الحالي
async function loadTranscript(videoId) {
  if (cachedVideoId === videoId && cachedTranscript.length > 0) {
    return cachedTranscript;
  }

  const response = await fetch(window.location.href);
  if (!response.ok) {
    throw new Error(`فشل جلب صفحة اليوتيوب (رمز الاستجابة: ${response.status})`);
  }
  const html = await response.text();
  const tracks = extractCaptionTracks(html);

  if (!tracks || tracks.length === 0) {
    throw new Error("لا توجد ترجمة (Captions) متاحة لهذا الفيديو. تأكدي أن الفيديو يحتوي على ترجمة CC مفعلة.");
  }

  const preferredTrack =
    tracks.find((t) => t.languageCode === "en") ||
    tracks.find((t) => t.languageCode === "ar") ||
    tracks[0];

  if (!preferredTrack || !preferredTrack.baseUrl) {
    throw new Error("رابط الترجمة غير متوفر لهذا الفيديو.");
  }

  const transcriptRes = await fetch(`${preferredTrack.baseUrl}&fmt=json3`);
  if (!transcriptRes.ok) {
    throw new Error(`فشل جلب ملف الترجمة (رمز الاستجابة: ${transcriptRes.status})`);
  }

  const textBody = await transcriptRes.text();
  if (!textBody || textBody.trim() === "") {
    throw new Error("ملف الترجمة فارغ أو غير متاح حالياً.");
  }

  let data;
  try {
    data = JSON.parse(textBody);
  } catch (err) {
    throw new Error("تعذر تحليل بيانات الترجمة من يوتيوب.");
  }

  cachedTranscript = (data.events || [])
    .filter((ev) => ev.segs && ev.tStartMs !== undefined)
    .map((ev) => ({
      startSec: ev.tStartMs / 1000,
      text: ev.segs
        .map((s) => s.utf8 || "")
        .join("")
        .replace(/\n/g, " ")
        .trim(),
    }))
    .filter((item) => item.text.length > 0);

  if (cachedTranscript.length === 0) {
    throw new Error("لم يتم العثور على نصوص داخل الترجمة.");
  }

  cachedVideoId = videoId;
  return cachedTranscript;
}

// استخراج مقطع النص المحيط بالتوقيت الحالي
function getContextSlice(transcript, currentTime, secondsBack = 60, secondsForward = 10) {
  const from = Math.max(0, currentTime - secondsBack);
  const to = currentTime + secondsForward;

  return transcript
    .filter((item) => item.startSec >= from && item.startSec <= to)
    .map((item) => item.text)
    .join(" ");
}

// الاستماع لأوامر اللوحة الجانبية وتنفيذها على الفيديو الحالي
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "GET_VIDEO_CONTEXT") {
    (async () => {
      try {
        const video = document.querySelector("video");
        const videoId = getCurrentVideoId();

        if (!video || !videoId) {
          sendResponse({ error: "افتحي فيديو يوتيوب أولاً." });
          return;
        }

        if (request.pauseVideo && !video.paused) {
          video.pause();
        }

        const currentTime = Math.floor(video.currentTime);
        const transcript = await loadTranscript(videoId);
        const contextText = getContextSlice(
          transcript,
          currentTime,
          request.secondsBack || 60,
          request.secondsForward || 5
        );

        sendResponse({
          currentTime,
          videoTitle: document.title.replace(" - YouTube", ""),
          contextText,
        });
      } catch (err) {
        sendResponse({ error: err.message });
      }
    })();

    return true;
  }
});
}
