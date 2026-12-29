import { readGeminiSse } from "./aiService.js";
import { DEFAULT_API_BASE_URL } from "./config.js";

const NETWORK_ERROR_MSG = "تعذر الاتصال بخادم CueTutor. تحقق من اتصالك بالإنترنت.";
const BUSY_ERROR_MSG = "خدمة الذكاء الاصطناعي مشغولة حالياً، حاول بعد لحظات.";
const GENERIC_LIMIT_MSG =
  "تم تجاوز حد الطلبات المسموح حالياً. حاول مرة أخرى لاحقاً أو فعّل «استخدام مفتاحي الخاص» من الإعدادات.";

export async function getApiBaseUrl() {
  const { apiBaseUrl } = await chrome.storage.local.get("apiBaseUrl");
  const raw = typeof apiBaseUrl === "string" && apiBaseUrl.trim() ? apiBaseUrl.trim() : DEFAULT_API_BASE_URL;
  return raw.replace(/\/+$/g, "");
}

export async function getInstallId() {
  const { installId } = await chrome.storage.local.get("installId");
  if (typeof installId === "string" && /^[0-9a-f-]{36}$/i.test(installId)) {
    return installId;
  }
  const fresh = crypto.randomUUID();
  await chrome.storage.local.set({ installId: fresh });
  return fresh;
}

export async function ensureToken(force = false) {
  if (!force) {
    const { authToken } = await chrome.storage.local.get("authToken");
    if (typeof authToken === "string" && authToken.trim()) {
      return authToken.trim();
    }
  } else {
    await chrome.storage.local.remove("authToken");
  }

  const [baseUrl, installId] = await Promise.all([getApiBaseUrl(), getInstallId()]);
  let response;
  try {
    response = await fetch(`${baseUrl}/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ installId }),
    });
  } catch {
    throw new Error(NETWORK_ERROR_MSG);
  }

  if (!response.ok) {
    let errBody = null;
    try {
      errBody = await response.json();
    } catch {
      // ignore
    }
    if (response.status === 429) {
      throw new Error(GENERIC_LIMIT_MSG);
    }
    throw new Error(errBody?.error || "تعذر تسجيل الجلسة مع خادم CueTutor.");
  }

  const data = await response.json();
  if (!data?.token) {
    throw new Error("لم يتم استلام رمز الجلسة من الخادم.");
  }

  await chrome.storage.local.set({ authToken: data.token });
  return data.token;
}

export async function fetchUsage() {
  const baseUrl = await getApiBaseUrl();

  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await ensureToken(attempt > 0);
    let response;
    try {
      response = await fetch(`${baseUrl}/v1/me`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      throw new Error(NETWORK_ERROR_MSG);
    }

    if (response.status === 401 && attempt === 0) {
      await chrome.storage.local.remove("authToken");
      continue;
    }

    if (!response.ok) {
      throw new Error("تعذر قراءة حالة الرصيد اليومي.");
    }

    const data = await response.json();
    return data?.usage || null;
  }

  return null;
}

function parseHeaderInt(headers, name) {
  const raw = headers.get(name);
  if (raw == null) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function streamViaProxy({
  mode = "chat",
  videoId,
  videoTitle = "",
  currentTime = 0,
  contextText,
  userQuestion = "",
  chatHistory = [],
  explainLang = "ar",
  studyLevel = "university",
  signal,
  onChunk,
}) {
  const baseUrl = await getApiBaseUrl();
  const payload = JSON.stringify({
    mode,
    videoId: videoId || undefined,
    videoTitle,
    currentTime,
    contextText,
    userQuestion,
    chatHistory,
    explainLang,
    studyLevel,
  });

  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await ensureToken(attempt > 0);

    let response;
    try {
      response = await fetch(`${baseUrl}/v1/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: payload,
        signal,
      });
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      throw new Error(NETWORK_ERROR_MSG);
    }

    if (response.status === 401 && attempt === 0) {
      await chrome.storage.local.remove("authToken");
      continue;
    }

    if (!response.ok) {
      let errBody = null;
      try {
        errBody = await response.json();
      } catch {
        // ignore non-JSON body
      }

      if (response.status === 429) {
        if (errBody?.code === "QUOTA_EXCEEDED") {
          const limit = errBody?.usage?.limit ?? 20;
          throw new Error(
            `انتهى الرصيد اليومي المجاني (${limit} طلب). يتجدد الرصيد تلقائياً بعد منتصف الليل (UTC)، أو فعّل «استخدام مفتاحي الخاص» من الإعدادات.`
          );
        }
        throw new Error(GENERIC_LIMIT_MSG);
      }

      if (response.status === 503) {
        throw new Error(BUSY_ERROR_MSG);
      }

      throw new Error(errBody?.error || "حدث خطأ أثناء الاتصال بخادم CueTutor.");
    }

    const limit = parseHeaderInt(response.headers, "X-CueTutor-Limit");
    const remaining = parseHeaderInt(response.headers, "X-CueTutor-Remaining");
    const text = await readGeminiSse(response, onChunk);

    return {
      text: text || "لم يتم استلام رد.",
      usage:
        limit !== null && remaining !== null
          ? { limit, remaining }
          : null,
    };
  }

  throw new Error("تعذر التحقق من الجلسة مع خادم CueTutor.");
}
