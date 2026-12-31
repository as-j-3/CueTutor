import { readGeminiSse } from "./aiService.js";
import {
  DEFAULT_API_BASE_URL,
  GOOGLE_OAUTH_CLIENT_ID,
  LEMON_SQUEEZY_CHECKOUT_URL,
} from "./config.js";
import { t } from "./i18n.js";

export async function getApiBaseUrl() {
  const { apiBaseUrl } = await chrome.storage.local.get("apiBaseUrl");
  const raw =
    typeof apiBaseUrl === "string" && apiBaseUrl.trim()
      ? apiBaseUrl.trim()
      : DEFAULT_API_BASE_URL;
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
    throw new Error(t("ar", "errNetwork"));
  }

  if (!response.ok) {
    let errBody = null;
    try {
      errBody = await response.json();
    } catch {
      // ignore
    }
    if (response.status === 429) {
      throw new Error(t("ar", "errLimit"));
    }
    throw new Error(errBody?.error || t("ar", "errNetwork"));
  }

  const data = await response.json();
  if (!data?.token) {
    throw new Error("Missing session token.");
  }

  await chrome.storage.local.set({ authToken: data.token });
  return data.token;
}

export async function fetchAccountStatus() {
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
      throw new Error(t("ar", "errNetwork"));
    }

    if (response.status === 401 && attempt === 0) {
      await chrome.storage.local.remove(["authToken", "userProfile"]);
      continue;
    }

    if (!response.ok) {
      throw new Error("Failed to load account status.");
    }

    const data = await response.json();
    if (data?.isAuthenticated) {
      await chrome.storage.local.set({
        userProfile: {
          id: data.userId,
          email: data.email,
          name: data.name,
          picture: data.picture,
          plan: data.plan,
          subscriptionStatus: data.subscriptionStatus,
        },
      });
    }
    return data;
  }

  return null;
}

export async function fetchUsage() {
  const status = await fetchAccountStatus();
  return status?.usage || null;
}

export async function signInWithGoogle(explainLang = "ar") {
  if (!GOOGLE_OAUTH_CLIENT_ID || !GOOGLE_OAUTH_CLIENT_ID.trim()) {
    throw new Error(t(explainLang, "googleNotConfigured"));
  }

  const redirectUri = chrome.identity.getRedirectURL();
  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", GOOGLE_OAUTH_CLIENT_ID.trim());
  authUrl.searchParams.set("response_type", "token");
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("scope", "openid email profile");
  authUrl.searchParams.set("prompt", "select_account");

  const finalUrl = await new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow(
      { url: authUrl.toString(), interactive: true },
      (responseUrl) => {
        if (chrome.runtime.lastError || !responseUrl) {
          reject(new Error(t(explainLang, "signInFailed")));
          return;
        }
        resolve(responseUrl);
      }
    );
  });

  const hashParams = new URLSearchParams(new URL(finalUrl).hash.replace(/^#/, ""));
  const accessToken = hashParams.get("access_token");
  if (!accessToken) {
    throw new Error(t(explainLang, "signInFailed"));
  }

  const baseUrl = await getApiBaseUrl();
  const res = await fetch(`${baseUrl}/v1/auth/google`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accessToken }),
  });

  if (!res.ok) {
    throw new Error(t(explainLang, "signInFailed"));
  }

  const data = await res.json();
  await chrome.storage.local.set({
    authToken: data.token,
    userProfile: data.user,
  });

  return data;
}

export async function signOutAccount() {
  await chrome.storage.local.remove(["authToken", "userProfile"]);
}

export function buildProCheckoutUrl(account) {
  if (!LEMON_SQUEEZY_CHECKOUT_URL || !LEMON_SQUEEZY_CHECKOUT_URL.trim()) {
    return null;
  }
  try {
    const url = new URL(LEMON_SQUEEZY_CHECKOUT_URL.trim());
    const isPolar = url.hostname.includes("polar.sh");
    if (isPolar) {
      if (account?.email) {
        url.searchParams.set("customer_email", account.email);
      }
      if (account?.userId) {
        url.searchParams.set("metadata", JSON.stringify({ user_id: account.userId }));
      }
    } else {
      if (account?.userId) {
        url.searchParams.set("checkout[custom][user_id]", account.userId);
      }
      if (account?.email) {
        url.searchParams.set("checkout[email]", account.email);
      }
    }
    return url.toString();
  } catch {
    return null;
  }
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
      throw new Error(t(explainLang, "errNetwork"));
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
          throw new Error(t(explainLang, "errQuota", { limit }));
        }
        throw new Error(t(explainLang, "errLimit"));
      }

      if (response.status === 503) {
        throw new Error(t(explainLang, "errBusy"));
      }

      throw new Error(errBody?.error || t(explainLang, "errNetwork"));
    }

    const remainingHeader = response.headers.get("X-CueTutor-Remaining");
    const isUnlimited = remainingHeader === "unlimited";
    const limit = parseHeaderInt(response.headers, "X-CueTutor-Limit");
    const remaining = parseHeaderInt(response.headers, "X-CueTutor-Remaining");
    const text = await readGeminiSse(response, onChunk);

    return {
      text: text || "—",
      usage: isUnlimited
        ? { unlimited: true, limit: null, remaining: null }
        : limit !== null && remaining !== null
          ? { unlimited: false, limit, remaining }
          : null,
    };
  }

  throw new Error(t(explainLang, "errNetwork"));
}
