import {
  streamAskAI,
  formatTime,
  parseTimestamp,
  tryParseQuizJson,
} from "./aiService.js";
import {
  buildProCheckoutUrl,
  fetchAccountStatus,
  signInWithGoogle,
  signOutAccount,
  streamViaProxy,
} from "./apiClient.js";
import {
  applyDocumentLocale,
  detectDefaultExplainLang,
  resolveUiLocale,
  t,
} from "./i18n.js";

// عناصر الواجهة الرئيسية
const chatBox = document.getElementById("chatBox");
const questionInput = document.getElementById("questionInput");
const sendBtn = document.getElementById("sendBtn");
const explainRecentBtn = document.getElementById("explainRecentBtn");
const modeMapBtn = document.getElementById("modeMapBtn");
const modeQuizBtn = document.getElementById("modeQuizBtn");
const modeExampleBtn = document.getElementById("modeExampleBtn");
const newChatBtn = document.getElementById("newChatBtn");
const toggleThemeBtn = document.getElementById("toggleThemeBtn");
const themeIconSun = document.getElementById("themeIconSun");
const themeIconMoon = document.getElementById("themeIconMoon");
const toggleSettingsBtn = document.getElementById("toggleSettingsBtn");
const closeSettingsBtn = document.getElementById("closeSettingsBtn");
const settingsBackdrop = document.getElementById("settingsBackdrop");
const settingsPanel = document.getElementById("settingsPanel");
const videoContextPill = document.getElementById("videoContextPill");
const videoContextTitle = document.getElementById("videoContextTitle");
const quotaChip = document.getElementById("quotaChip");
const quickDock = document.getElementById("quickDock");
const apiKeyInput = document.getElementById("apiKeyInput");
const explainLangSelect = document.getElementById("explainLangSelect");
const studyLevelSelect = document.getElementById("studyLevelSelect");
const usageInfo = document.getElementById("usageInfo");
const useOwnKeyToggle = document.getElementById("useOwnKeyToggle");
const ownKeySection = document.getElementById("ownKeySection");
const accountAvatar = document.getElementById("accountAvatar");
const accountName = document.getElementById("accountName");
const accountEmail = document.getElementById("accountEmail");
const accountPlanPill = document.getElementById("accountPlanPill");
const googleSignInBtn = document.getElementById("googleSignInBtn");
const signOutBtn = document.getElementById("signOutBtn");
const upgradeProBtn = document.getElementById("upgradeProBtn");
const accountFeedback = document.getElementById("accountFeedback");
const toggleKeyVisibilityBtn = document.getElementById("toggleKeyVisibilityBtn");
const saveKeyBtn = document.getElementById("saveKeyBtn");
const saveStatus = document.getElementById("saveStatus");

// عناصر التبويبات والسجل الجانبي والملاحظات
const tabChatBtn = document.getElementById("tabChatBtn");
const tabNotesBtn = document.getElementById("tabNotesBtn");
const chatView = document.getElementById("chatView");
const notesView = document.getElementById("notesView");
const toggleHistoryBtn = document.getElementById("toggleHistoryBtn");
const closeHistoryBtn = document.getElementById("closeHistoryBtn");
const historyBackdrop = document.getElementById("historyBackdrop");
const historyDrawer = document.getElementById("historyDrawer");
const historyDrawerCount = document.getElementById("historyDrawerCount");
const historySummaryText = document.getElementById("historySummaryText");
const historyNewChatBtn = document.getElementById("historyNewChatBtn");
const historyList = document.getElementById("historyList");
const notesCountBadge = document.getElementById("notesCountBadge");
const customNoteInput = document.getElementById("customNoteInput");
const addCustomNoteBtn = document.getElementById("addCustomNoteBtn");
const exportMdBtn = document.getElementById("exportMdBtn");
const exportPdfBtn = document.getElementById("exportPdfBtn");
const notesList = document.getElementById("notesList");

const MAX_SESSION_MESSAGES = 30;
const MAX_STORED_CHATS = 50;
const CONTENT_SCRIPT_VERSION = 4;

// حالة الجلسة الحالية
let currentVideoId = null;
let currentVideoTitle = "";
let currentVideoUrl = "";
let activeChatId = null;
let allChats = []; // Array<{ id, videoId, videoTitle, videoUrl, title, messages, createdAt, updatedAt }>
let sessionMessages = []; // Array<{ id, role, type, text, quizData, timestampSec, metaText }>
let currentNotes = []; // Array<{ id, timestampSec, label, text, createdAt }>
let currentSettings = {
  geminiApiKey: "",
  explainLang: "ar",
  studyLevel: "university",
  useOwnKey: false,
  theme: "dark",
};
let isBusy = false;

// =========================================================================
// أدوات مساعدة عامة
// =========================================================================
function makeId(prefix = "id") {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function extractVideoIdFromUrl(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.includes("youtube.com")) return null;

    const v = parsed.searchParams.get("v");
    if (v) return v;

    const shortsMatch = parsed.pathname.match(/\/shorts\/([a-zA-Z0-9_-]+)/);
    return shortsMatch ? shortsMatch[1] : null;
  } catch {
    return null;
  }
}

function buildWatchUrlWithTime(videoId, seconds = 0) {
  if (!videoId) return "";
  const sec = Math.max(0, Math.floor(Number(seconds) || 0));
  return sec > 0
    ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${sec}s`
    : `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}

function setBusyState(busy) {
  isBusy = busy;
  sendBtn.disabled = busy;
  explainRecentBtn.disabled = busy;
  modeMapBtn.disabled = busy;
  modeQuizBtn.disabled = busy;
  modeExampleBtn.disabled = busy;
  chatBox.querySelectorAll(".hero-primary-card, .hero-card").forEach((btn) => {
    btn.disabled = busy;
  });
}

function updateVideoContextBar() {
  if (currentVideoId) {
    const label = currentVideoTitle || tr("defaultVideoTitle");
    videoContextPill.classList.add("connected");
    videoContextPill.title = label;
    videoContextTitle.textContent = label;
  } else {
    videoContextPill.classList.remove("connected");
    videoContextPill.title = "";
    videoContextTitle.textContent = tr("noVideoConnected");
  }
}

function openSettingsSheet() {
  closeHistoryDrawer();
  settingsBackdrop.classList.remove("hidden");
  settingsPanel.classList.remove("hidden");
}

function closeSettingsSheet() {
  settingsBackdrop.classList.add("hidden");
  settingsPanel.classList.add("hidden");
}

function openHistoryDrawer() {
  closeSettingsSheet();
  renderHistoryList();
  historyBackdrop.classList.remove("hidden");
  historyDrawer.classList.remove("hidden");
}

function closeHistoryDrawer() {
  historyBackdrop.classList.add("hidden");
  historyDrawer.classList.add("hidden");
}

let latestUsage = null;
let currentAccount = null;
const tr = (key, vars) => t(currentSettings.explainLang, key, vars);

function formatChatDate(ts) {
  if (!ts) return "";
  try {
    const loc = resolveUiLocale(currentSettings.explainLang);
    return new Date(ts).toLocaleString(loc === "ar" ? "ar-SA" : loc, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

// =========================================================================
// المظهر (غامق / فاتح)
// =========================================================================
function applyTheme(theme) {
  const isLight = theme === "light";
  document.documentElement.setAttribute("data-theme", isLight ? "light" : "dark");
  themeIconSun.classList.toggle("hidden", !isLight);
  themeIconMoon.classList.toggle("hidden", isLight);
}

async function toggleTheme() {
  const nextTheme = currentSettings.theme === "light" ? "dark" : "light";
  currentSettings.theme = nextTheme;
  applyTheme(nextTheme);
  await chrome.storage.local.set({ theme: nextTheme });
}

// =========================================================================
// الإعدادات (اللغة + مستوى الشرح + وضع المفتاح الخاص الاختياري)
// =========================================================================
function updateAccountUI() {
  const acc = currentAccount;
  const isPro = acc?.plan === "pro";
  const isAuth = Boolean(acc?.isAuthenticated && acc?.email);

  accountAvatar.textContent = "";
  if (isAuth && acc.picture) {
    const img = document.createElement("img");
    img.src = acc.picture;
    img.alt = acc.name || "User";
    accountAvatar.appendChild(img);
  } else {
    const initial = isAuth ? (acc.name || acc.email || "U")[0].toUpperCase() : "G";
    accountAvatar.textContent = initial;
  }

  accountName.textContent = isAuth ? acc.name || acc.email : tr("accountGuest");
  if (isAuth) {
    accountEmail.textContent = acc.email;
    accountEmail.classList.remove("hidden");
  } else {
    accountEmail.textContent = "";
    accountEmail.classList.add("hidden");
  }

  accountPlanPill.textContent = isPro ? tr("planPro") : tr("planFree");
  accountPlanPill.classList.toggle("pro", isPro);

  googleSignInBtn.classList.toggle("hidden", isAuth);
  signOutBtn.classList.toggle("hidden", !isAuth);
  upgradeProBtn.classList.toggle("hidden", isPro);
}

function updateUsageDisplay(usage) {
  if (usage !== undefined) latestUsage = usage;
  if (currentSettings.useOwnKey) {
    usageInfo.textContent = tr("usageOwnKeyActive");
    quotaChip.textContent = "BYOK";
    return;
  }
  if (latestUsage?.unlimited || currentAccount?.plan === "pro") {
    usageInfo.textContent = tr("usageUnlimited");
    quotaChip.textContent = "✨ Pro";
    return;
  }
  if (latestUsage && Number.isFinite(latestUsage.remaining) && Number.isFinite(latestUsage.limit)) {
    usageInfo.textContent = tr("usageRemaining", {
      remaining: latestUsage.remaining,
      limit: latestUsage.limit,
    });
    quotaChip.textContent = `${latestUsage.remaining}/${latestUsage.limit}`;
    return;
  }
  usageInfo.textContent = tr("usageFreeActive");
  quotaChip.textContent = "Free";
}

function syncOwnKeyVisibility() {
  const enabled = useOwnKeyToggle.checked;
  ownKeySection.classList.toggle("hidden", !enabled);
}

async function refreshUsageInfo() {
  if (currentSettings.useOwnKey) {
    updateAccountUI();
    updateUsageDisplay(null);
    return;
  }
  try {
    const status = await fetchAccountStatus();
    if (status) {
      currentAccount = status;
      updateAccountUI();
      updateUsageDisplay(status.usage || null);
      return;
    }
  } catch {
    // Fallback to default free label
  }
  updateAccountUI();
  updateUsageDisplay(null);
}

async function loadSettings() {
  const stored = await chrome.storage.local.get([
    "geminiApiKey",
    "explainLang",
    "studyLevel",
    "useOwnKey",
    "theme",
  ]);

  currentSettings = {
    geminiApiKey: stored.geminiApiKey || "",
    explainLang: stored.explainLang || detectDefaultExplainLang(),
    studyLevel: stored.studyLevel || "university",
    useOwnKey: Boolean(stored.useOwnKey),
    theme: stored.theme === "light" ? "light" : "dark",
  };

  apiKeyInput.value = currentSettings.geminiApiKey;
  explainLangSelect.value = currentSettings.explainLang;
  studyLevelSelect.value = currentSettings.studyLevel;
  useOwnKeyToggle.checked = currentSettings.useOwnKey;
  syncOwnKeyVisibility();
  applyTheme(currentSettings.theme);
  applyDocumentLocale(currentSettings.explainLang);
}

async function saveSettings() {
  currentSettings = {
    ...currentSettings,
    geminiApiKey: apiKeyInput.value.trim(),
    explainLang: explainLangSelect.value || "ar",
    studyLevel: studyLevelSelect.value || "university",
    useOwnKey: useOwnKeyToggle.checked,
  };

  await chrome.storage.local.set(currentSettings);
  applyDocumentLocale(currentSettings.explainLang);
  updateVideoContextBar();
  updateHistoryBadge();
  renderHistoryList();
  renderChatMessages();
  renderNotesList();
  await refreshUsageInfo();
  saveStatus.textContent = tr("savedOk");
  setTimeout(() => {
    saveStatus.textContent = "";
    closeSettingsSheet();
  }, 900);
}

// =========================================================================
// إدارة سجل المحادثات المتعددة (History) والملاحظات
// =========================================================================
async function loadAllChats() {
  const stored = await chrome.storage.local.get(null);
  if (Array.isArray(stored.chatHistoryList)) {
    allChats = stored.chatHistoryList;
  } else {
    // ترحيل الجلسات القديمة (session_<videoId>) تلقائياً لعدم فقدان أي محادثة سابقة
    const migrated = [];
    for (const [key, val] of Object.entries(stored)) {
      if (!key.startsWith("session_")) continue;
      const vid = key.slice("session_".length);
      const msgs = Array.isArray(val?.messages) ? val.messages : Array.isArray(val) ? val : [];
      if (msgs.length === 0) continue;
      const meta = stored[`meta_${vid}`] || {};
      const firstUserMsg = msgs.find((m) => m.role === "user")?.text || "محادثة سابقة";
      migrated.push({
        id: makeId("chat"),
        videoId: vid,
        videoTitle: meta.title || "محاضرة يوتيوب",
        videoUrl: meta.url || buildWatchUrlWithTime(vid, 0),
        title: firstUserMsg.slice(0, 60),
        messages: msgs.slice(-MAX_SESSION_MESSAGES),
        createdAt: val?.updatedAt || Date.now(),
        updatedAt: val?.updatedAt || Date.now(),
      });
    }
    migrated.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    allChats = migrated.slice(0, MAX_STORED_CHATS);
    if (allChats.length > 0) {
      await chrome.storage.local.set({ chatHistoryList: allChats });
    }
  }

  updateHistoryBadge();
  renderHistoryList();
}

async function persistAllChats() {
  allChats.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  allChats = allChats.slice(0, MAX_STORED_CHATS);
  await chrome.storage.local.set({ chatHistoryList: allChats });
  updateHistoryBadge();
  renderHistoryList();
}

async function saveActiveChat(firstQuestionTitle = "") {
  const trimmed = sessionMessages.slice(-MAX_SESSION_MESSAGES);
  sessionMessages = trimmed;

  const now = Date.now();
  let existing = activeChatId ? allChats.find((c) => c.id === activeChatId) : null;

  if (!existing) {
    activeChatId = makeId("chat");
    const derivedTitle =
      firstQuestionTitle ||
      trimmed.find((m) => m.role === "user")?.text ||
      "محادثة جديدة";
    existing = {
      id: activeChatId,
      videoId: currentVideoId || "",
      videoTitle: currentVideoTitle || "محاضرة يوتيوب",
      videoUrl: currentVideoUrl || buildWatchUrlWithTime(currentVideoId, 0),
      title: derivedTitle.slice(0, 65),
      messages: trimmed,
      createdAt: now,
      updatedAt: now,
    };
    allChats.unshift(existing);
  } else {
    existing.messages = trimmed;
    existing.updatedAt = now;
    if (currentVideoId && !existing.videoId) existing.videoId = currentVideoId;
    if (currentVideoTitle && existing.videoTitle === "محاضرة يوتيوب") {
      existing.videoTitle = currentVideoTitle;
    }
  }

  if (currentVideoId) {
    await chrome.storage.local.set({
      [`meta_${currentVideoId}`]: {
        videoId: currentVideoId,
        title: currentVideoTitle || "محاضرة يوتيوب",
        url: currentVideoUrl || buildWatchUrlWithTime(currentVideoId, 0),
        updatedAt: now,
      },
    });
  }

  await persistAllChats();
}

function startNewChat() {
  activeChatId = null;
  sessionMessages = [];
  closeHistoryDrawer();
  switchTab("chat");
  renderChatMessages();
  renderHistoryList();
  questionInput.focus();
}

function openChatFromHistory(chatId) {
  const found = allChats.find((c) => c.id === chatId);
  if (!found) return;
  activeChatId = found.id;
  sessionMessages = Array.isArray(found.messages) ? [...found.messages] : [];
  closeHistoryDrawer();
  switchTab("chat");
  renderChatMessages();
  renderHistoryList();
}

function updateHistoryBadge() {
  const count = allChats.length;
  historyDrawerCount.textContent = String(count);
  historySummaryText.textContent = tr("totalChats", { count });
}

function renderHistoryList() {
  historyList.textContent = "";

  if (allChats.length === 0) {
    const empty = document.createElement("div");
    empty.className = "notes-empty";
    const icon = document.createElement("span");
    icon.className = "notes-empty-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "💬";
    const p = document.createElement("p");
    p.textContent = tr("historyEmptyTitle");
    const small = document.createElement("small");
    small.textContent = tr("historyEmptySub");
    empty.append(icon, p, small);
    historyList.appendChild(empty);
    return;
  }

  for (const chat of allChats) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `history-card${chat.id === activeChatId ? " active" : ""}`;

    const top = document.createElement("div");
    top.className = "history-card-top";

    const title = document.createElement("span");
    title.className = "history-title";
    title.textContent = chat.title || tr("defaultChatTitle");
    top.appendChild(title);

    if (chat.id === activeChatId) {
      const pill = document.createElement("span");
      pill.className = "history-active-pill";
      pill.textContent = tr("activeChatPill");
      top.appendChild(pill);
    }

    const videoLine = document.createElement("div");
    videoLine.className = "history-video";
    videoLine.textContent = `🎬 ${chat.videoTitle || tr("defaultVideoTitle")}`;

    const meta = document.createElement("div");
    meta.className = "history-meta";

    const msgCount = document.createElement("span");
    const turns = Math.max(1, Math.ceil((chat.messages?.length || 0) / 2));
    msgCount.textContent = `${turns} ${turns === 1 ? tr("questionsOne") : tr("questionsMany")}`;

    const dateSpan = document.createElement("span");
    dateSpan.textContent = formatChatDate(chat.updatedAt || chat.createdAt);

    meta.append(msgCount, dateSpan);
    card.append(top, videoLine, meta);

    card.addEventListener("click", () => {
      openChatFromHistory(chat.id);
    });

    historyList.appendChild(card);
  }
}

async function saveCurrentNotes() {
  if (!currentVideoId) return;
  await chrome.storage.local.set({
    [`notes_${currentVideoId}`]: currentNotes,
    [`meta_${currentVideoId}`]: {
      videoId: currentVideoId,
      title: currentVideoTitle || "محاضرة يوتيوب",
      url: currentVideoUrl || buildWatchUrlWithTime(currentVideoId, 0),
      updatedAt: Date.now(),
    },
  });
  updateNotesBadge();
}

async function loadVideoState(videoId, tabTitle = "", tabUrl = "") {
  if (!videoId) {
    currentVideoId = null;
    currentVideoTitle = "";
    currentVideoUrl = "";
    currentNotes = [];
    updateVideoContextBar();
    renderNotesList();
    updateNotesBadge();
    return;
  }

  currentVideoId = videoId;
  currentVideoTitle = (tabTitle || "").replace(/^\(\d+\)\s*/, "").replace(/\s*-\s*YouTube$/i, "").trim();
  currentVideoUrl = tabUrl || buildWatchUrlWithTime(videoId, 0);

  const stored = await chrome.storage.local.get([`notes_${videoId}`, `meta_${videoId}`]);
  currentNotes = Array.isArray(stored[`notes_${videoId}`]) ? stored[`notes_${videoId}`] : [];

  if (!currentVideoTitle && stored[`meta_${videoId}`]?.title) {
    currentVideoTitle = stored[`meta_${videoId}`].title;
  }

  updateVideoContextBar();

  // فتح أحدث محادثة مرتبطة بهذا الفيديو إن وجدت، وإلا بدء محادثة جديدة نظيفة
  const latestForVideo = allChats.find((c) => c.videoId === videoId);
  if (latestForVideo) {
    activeChatId = latestForVideo.id;
    sessionMessages = Array.isArray(latestForVideo.messages) ? [...latestForVideo.messages] : [];
  } else {
    activeChatId = null;
    sessionMessages = [];
  }

  renderChatMessages();
  renderHistoryList();
  renderNotesList();
  updateNotesBadge();
}

async function syncActiveTab(force = false) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const nextVideoId = extractVideoIdFromUrl(tab?.url || "");
    if (!force && nextVideoId === currentVideoId) {
      if (tab?.title && !currentVideoTitle) {
        currentVideoTitle = tab.title.replace(/^\(\d+\)\s*/, "").replace(/\s*-\s*YouTube$/i, "").trim();
      }
      return;
    }
    await loadVideoState(nextVideoId, tab?.title || "", tab?.url || "");
  } catch {
    // تجاهل في حال عدم توفر صلاحية التبويب مؤقتاً
  }
}

// =========================================================================
// التواصل مع content.js في سياق الصفحة الرئيسي (MAIN)
// =========================================================================
async function ensureContentScriptReady(tabId) {
  const [check] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: (expectedVer) =>
      window.__ytAiCompanionVersion === expectedVer &&
      typeof window.__ytAiGetVideoContext === "function",
    args: [CONTENT_SCRIPT_VERSION],
  });

  if (!check?.result) {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      files: ["content.js"],
    });
  }
}

async function fetchActiveVideoContext({
  pauseVideo = false,
  secondsBack = 60,
  secondsForward = 8,
  mode = "moment",
} = {}) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const videoId = extractVideoIdFromUrl(tab?.url || "");

  if (!tab || !videoId) {
    throw new Error(tr("openYoutubeFirst"));
  }

  let response = null;
  try {
    await ensureContentScriptReady(tab.id);
    const [execRes] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: (opts) => window.__ytAiGetVideoContext(opts),
      args: [{ pauseVideo, secondsBack, secondsForward, mode }],
    });
    response = execRes?.result;
  } catch {
    throw new Error(tr("youtubeConnectError"));
  }

  if (!response) {
    throw new Error(tr("youtubeNoResponse"));
  }
  if (response.error) {
    throw new Error(response.error);
  }

  if (response.videoId && response.videoId !== currentVideoId) {
    currentVideoId = response.videoId;
    currentVideoTitle = response.videoTitle || currentVideoTitle;
    currentVideoUrl = tab.url || buildWatchUrlWithTime(currentVideoId, 0);
    const stored = await chrome.storage.local.get([`notes_${currentVideoId}`]);
    currentNotes = Array.isArray(stored[`notes_${currentVideoId}`])
      ? stored[`notes_${currentVideoId}`]
      : [];
    renderNotesList();
    updateNotesBadge();
  } else if (response.videoTitle) {
    currentVideoTitle = response.videoTitle;
    currentVideoUrl = tab.url || buildWatchUrlWithTime(currentVideoId, 0);
  }
  updateVideoContextBar();

  return response;
}

async function fetchActiveVideoMetaFast() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const videoId = extractVideoIdFromUrl(tab?.url || "");
  if (!tab || !videoId) return null;

  try {
    await ensureContentScriptReady(tab.id);
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: () =>
        typeof window.__ytAiGetActiveVideoMeta === "function"
          ? window.__ytAiGetActiveVideoMeta()
          : null,
    });
    return res?.result || { videoId, videoTitle: currentVideoTitle, currentTime: 0 };
  } catch {
    return { videoId, videoTitle: currentVideoTitle, currentTime: 0 };
  }
}

async function seekVideoTo(seconds) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const videoId = extractVideoIdFromUrl(tab?.url || "");
  if (!tab || !videoId) return;

  try {
    await ensureContentScriptReady(tab.id);
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: (sec) => {
        if (typeof window.__ytAiSeekTo === "function") {
          return window.__ytAiSeekTo(sec);
        }
        const video = document.querySelector("video");
        if (video) video.currentTime = Math.max(0, sec);
        return { ok: Boolean(video) };
      },
      args: [seconds],
    });
  } catch {
    // تجاهل في حال إغلاق تبويب يوتيوب
  }
}

// =========================================================================
// عرض Markdown الغني + التوقيتات التفاعلية القابلة للنقر (بدون innerHTML غير آمن)
// =========================================================================
function appendInlineFormatted(target, text) {
  const tokenPattern =
    /(\*\*[^*]+\*\*|`[^`]+`|\[?\b\d{1,2}:\d{2}(?::\d{2})?\b\]?)/g;
  let lastIndex = 0;

  for (const match of text.matchAll(tokenPattern)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      target.appendChild(document.createTextNode(text.slice(lastIndex, idx)));
    }

    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      const strong = document.createElement("strong");
      appendInlineFormatted(strong, token.slice(2, -2));
      target.appendChild(strong);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      const code = document.createElement("code");
      code.textContent = token.slice(1, -1);
      target.appendChild(code);
    } else {
      const cleanTs = token.replace(/[\[\]]/g, "");
      const seconds = parseTimestamp(cleanTs);
      if (seconds !== null) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "ts-chip";
        chip.dataset.seconds = String(seconds);
        chip.title = tr("jumpTo", { time: formatTime(seconds) });
        chip.textContent = `▶ ${cleanTs}`;
        target.appendChild(chip);
      } else {
        target.appendChild(document.createTextNode(token));
      }
    }

    lastIndex = idx + token.length;
  }

  if (lastIndex < text.length) {
    target.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

function renderTextBlockLines(container, blockText) {
  const lines = blockText.split("\n");
  let paraBuffer = [];

  const flushPara = () => {
    if (paraBuffer.length === 0) return;
    const p = document.createElement("p");
    p.className = "msg-para";
    appendInlineFormatted(p, paraBuffer.join("\n"));
    container.appendChild(p);
    paraBuffer = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushPara();
      continue;
    }

    const headingMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      flushPara();
      const h = document.createElement("h4");
      h.className = "msg-heading";
      appendInlineFormatted(h, headingMatch[1]);
      container.appendChild(h);
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      flushPara();
      const row = document.createElement("div");
      row.className = "msg-list-item";
      const marker = document.createElement("span");
      marker.className = "msg-list-marker";
      marker.textContent = "•";
      const content = document.createElement("span");
      content.className = "msg-list-text";
      appendInlineFormatted(content, bulletMatch[1]);
      row.append(marker, content);
      container.appendChild(row);
      continue;
    }

    const numMatch = trimmed.match(/^(\d+)[.)]\s+(.+)$/);
    if (numMatch) {
      flushPara();
      const row = document.createElement("div");
      row.className = "msg-list-item";
      const marker = document.createElement("span");
      marker.className = "msg-list-marker";
      marker.textContent = `${numMatch[1]}.`;
      const content = document.createElement("span");
      content.className = "msg-list-text";
      appendInlineFormatted(content, numMatch[2]);
      row.append(marker, content);
      container.appendChild(row);
      continue;
    }

    paraBuffer.push(rawLine);
  }

  flushPara();
}

function renderRichContent(container, text) {
  container.textContent = "";
  const safeText = String(text || "");
  const codeBlockPattern = /```(?:[a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g;
  let lastIndex = 0;

  for (const match of safeText.matchAll(codeBlockPattern)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      renderTextBlockLines(container, safeText.slice(lastIndex, idx));
    }

    const pre = document.createElement("pre");
    pre.className = "code-block";
    const code = document.createElement("code");
    code.textContent = (match[1] || "").replace(/\n$/, "");
    pre.appendChild(code);
    container.appendChild(pre);

    lastIndex = idx + match[0].length;
  }

  if (lastIndex < safeText.length) {
    renderTextBlockLines(container, safeText.slice(lastIndex));
  }
}

// =========================================================================
// عرض بطاقة الاختبار التفاعلي (Quiz Widget)
// =========================================================================
function renderQuizWidget(container, quizObj) {
  container.textContent = "";

  const card = document.createElement("div");
  card.className = "quiz-card";

  const header = document.createElement("div");
  header.className = "quiz-header";

  const title = document.createElement("h4");
  title.className = "quiz-title";
  title.textContent = quizObj.title || "اختبار سريع";

  const scoreBadge = document.createElement("span");
  scoreBadge.className = "quiz-score";

  let correctCount = 0;
  const totalCount = quizObj.questions.length;
  scoreBadge.textContent = `0 / ${totalCount}`;

  header.append(title, scoreBadge);
  card.appendChild(header);

  quizObj.questions.forEach((q, qIndex) => {
    const qBox = document.createElement("div");
    qBox.className = "quiz-q";

    const qText = document.createElement("div");
    qText.className = "quiz-q-text";
    qText.textContent = `${qIndex + 1}. ${q.question}`;
    qBox.appendChild(qText);

    const optsWrap = document.createElement("div");
    optsWrap.className = "quiz-options";

    const expBox = document.createElement("div");
    expBox.className = "quiz-exp hidden";

    const optionButtons = q.options.map((optText, optIndex) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "quiz-opt";
      btn.textContent = optText;

      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        optionButtons.forEach((b) => (b.disabled = true));

        const isCorrect = optIndex === q.correctIndex;
        if (isCorrect) {
          correctCount++;
          btn.classList.add("correct");
        } else {
          btn.classList.add("wrong");
          optionButtons[q.correctIndex]?.classList.add("correct");
        }

        scoreBadge.textContent = tr("quizScore", { correct: correctCount, total: totalCount });

        expBox.textContent = "";
        if (q.explanation) {
          appendInlineFormatted(expBox, q.explanation);
        }
        if (q.timestamp) {
          const sec = parseTimestamp(q.timestamp);
          if (sec !== null) {
            expBox.appendChild(document.createTextNode(" "));
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = "ts-chip";
            chip.dataset.seconds = String(sec);
            chip.textContent = `▶ ${q.timestamp}`;
            expBox.appendChild(chip);
          }
        }
        if (expBox.childNodes.length > 0) {
          expBox.classList.remove("hidden");
        }
      });

      optsWrap.appendChild(btn);
      return btn;
    });

    qBox.append(optsWrap, expBox);
    card.appendChild(qBox);
  });

  container.appendChild(card);
}

function quizObjectToText(quizObj) {
  if (!quizObj?.questions?.length) return "";
  const lines = [`### ${quizObj.title || "اختبار سريع"}`];
  quizObj.questions.forEach((q, idx) => {
    lines.push(`${idx + 1}. **${q.question}**`);
    q.options.forEach((opt, oIdx) => {
      const mark = oIdx === q.correctIndex ? "✅" : "-";
      lines.push(`   ${mark} ${opt}`);
    });
    if (q.explanation) {
      const ts = q.timestamp ? ` [${q.timestamp}]` : "";
      lines.push(`   التوضيح: ${q.explanation}${ts}`);
    }
  });
  return lines.join("\n");
}

// =========================================================================
// إنشاء وعرض رسائل المحادثة
// =========================================================================
function appendMessageActions(msgEl, { getText, timestampSec = 0 }) {
  const existing = msgEl.querySelector(".msg-actions");
  if (existing) existing.remove();

  const bar = document.createElement("div");
  bar.className = "msg-actions";

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "msg-action-btn";

  const isAlreadySaved = (content) =>
    Boolean(content) && currentNotes.some((n) => (n.text || "").trim() === content);

  const syncSaveBtnState = () => {
    const content = (getText() || "").trim();
    if (isAlreadySaved(content)) {
      saveBtn.textContent = tr("savedToNotes");
      saveBtn.classList.add("saved");
      saveBtn.disabled = true;
    } else {
      saveBtn.textContent = tr("saveToNotes");
      saveBtn.classList.remove("saved");
      saveBtn.disabled = false;
    }
  };

  syncSaveBtnState();

  let isSaving = false;
  saveBtn.addEventListener("click", async () => {
    if (isSaving) return;
    const content = (getText() || "").trim();
    if (!content) return;

    if (isAlreadySaved(content)) {
      syncSaveBtnState();
      return;
    }

    isSaving = true;
    saveBtn.disabled = true;
    try {
      if (!currentVideoId) {
        await syncActiveTab(true);
      }
      if (!currentVideoId || isAlreadySaved(content)) {
        syncSaveBtnState();
        return;
      }

      currentNotes.push({
        id: makeId("note"),
        timestampSec: Math.max(0, Math.floor(Number(timestampSec) || 0)),
        label: "من الشرح الذكي",
        text: content,
        createdAt: Date.now(),
      });
      await saveCurrentNotes();
      renderNotesList();
      syncSaveBtnState();
    } finally {
      isSaving = false;
    }
  });

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "msg-action-btn";
  copyBtn.textContent = tr("copy");

  copyBtn.addEventListener("click", async () => {
    const content = (getText() || "").trim();
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      copyBtn.textContent = tr("copied");
      setTimeout(() => {
        copyBtn.textContent = tr("copy");
      }, 1500);
    } catch {
      copyBtn.textContent = tr("copyFailed");
    }
  });

  bar.append(saveBtn, copyBtn);
  msgEl.appendChild(bar);
}

function createWelcomeMessage() {
  const wrap = document.createElement("div");
  wrap.className = "hero-empty";

  const top = document.createElement("div");
  top.className = "hero-top";

  const logo = document.createElement("img");
  logo.src = "icons/icon48.png";
  logo.alt = "CueTutor";
  logo.className = "hero-logo";

  const title = document.createElement("h2");
  title.className = "hero-title";
  title.textContent = tr("heroTitle");

  const sub = document.createElement("p");
  sub.className = "hero-sub";
  sub.textContent = tr("heroSub");

  top.append(logo, title, sub);

  const primaryBtn = document.createElement("button");
  primaryBtn.type = "button";
  primaryBtn.className = "hero-primary-card";
  primaryBtn.disabled = isBusy;
  primaryBtn.addEventListener("click", () => explainRecentBtn.click());

  const iconBox = document.createElement("span");
  iconBox.className = "action-icon";
  iconBox.setAttribute("aria-hidden", "true");
  iconBox.textContent = "⏸";

  const labelBox = document.createElement("span");
  labelBox.className = "action-label";
  const strong = document.createElement("strong");
  strong.textContent = tr("explainRecentTitle");
  const small = document.createElement("small");
  small.textContent = tr("explainRecentSub");
  labelBox.append(strong, small);

  const kbd = document.createElement("kbd");
  kbd.className = "kbd-hint";
  kbd.dir = "ltr";
  kbd.textContent = "Alt+Q";

  primaryBtn.append(iconBox, labelBox, kbd);

  const grid = document.createElement("div");
  grid.className = "hero-grid";

  const quickCards = [
    { emoji: "🗺️", label: tr("modeMap"), onClick: () => modeMapBtn.click() },
    { emoji: "🧠", label: tr("modeQuiz"), onClick: () => modeQuizBtn.click() },
    { emoji: "💡", label: tr("modeExample"), onClick: () => modeExampleBtn.click() },
  ];

  for (const item of quickCards) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "hero-card";
    card.disabled = isBusy;
    const em = document.createElement("span");
    em.className = "hero-card-emoji";
    em.setAttribute("aria-hidden", "true");
    em.textContent = item.emoji;
    const txt = document.createElement("span");
    txt.textContent = item.label;
    card.append(em, txt);
    card.addEventListener("click", item.onClick);
    grid.appendChild(card);
  }

  wrap.append(top, primaryBtn, grid);
  return wrap;
}

function createMessageElement(msgObj) {
  const div = document.createElement("div");
  div.className = `msg ${msgObj.type || "ai"}`;

  if (msgObj.type === "meta") {
    div.textContent = msgObj.text || "";
    return div;
  }

  const body = document.createElement("div");
  body.className = "msg-body";

  if (msgObj.quizData) {
    renderQuizWidget(body, msgObj.quizData);
    div.appendChild(body);
    appendMessageActions(div, {
      getText: () => quizObjectToText(msgObj.quizData),
      timestampSec: msgObj.timestampSec || 0,
    });
    return div;
  }

  renderRichContent(body, msgObj.text || "");
  div.appendChild(body);

  if (msgObj.type === "ai") {
    appendMessageActions(div, {
      getText: () => msgObj.text || "",
      timestampSec: msgObj.timestampSec || 0,
    });
  }

  return div;
}

function renderChatMessages() {
  chatBox.textContent = "";
  const isEmpty = sessionMessages.length === 0;
  quickDock.classList.toggle("hidden", isEmpty);

  if (isEmpty) {
    chatBox.appendChild(createWelcomeMessage());
    return;
  }

  for (const msg of sessionMessages) {
    if (msg.metaText) {
      const metaEl = createMessageElement({ type: "meta", text: msg.metaText });
      chatBox.appendChild(metaEl);
    }
    chatBox.appendChild(createMessageElement(msg));
  }
  chatBox.scrollTop = chatBox.scrollHeight;
}

function createLoadingMessage(labelText = "") {
  const div = document.createElement("div");
  div.className = "msg ai";

  const body = document.createElement("div");
  body.className = "msg-body";

  const wrap = document.createElement("div");
  wrap.className = "loading-wrap";

  const dots = document.createElement("div");
  dots.className = "loading-dots";
  dots.setAttribute("aria-label", "جاري التحليل");
  dots.append(
    document.createElement("span"),
    document.createElement("span"),
    document.createElement("span")
  );

  wrap.appendChild(dots);
  if (labelText) {
    const label = document.createElement("span");
    label.textContent = labelText;
    wrap.appendChild(label);
  }

  body.appendChild(wrap);
  div.appendChild(body);
  chatBox.appendChild(div);
  chatBox.scrollTop = chatBox.scrollHeight;
  return div;
}

// =========================================================================
// تنفيذ الطلب مع البث اللحظي (Streaming) وحفظ السجل
// =========================================================================
function buildChatHistoryForAI() {
  return sessionMessages
    .filter((m) => (m.role === "user" || m.role === "model") && (m.text || m.quizData))
    .slice(-6)
    .map((m) => ({
      role: m.role,
      text: m.quizData ? quizObjectToText(m.quizData) : m.text,
    }));
}

async function handleQuery({
  userQuestion = "",
  displayQuestion = "",
  mode = "chat",
  pauseVideo = false,
  secondsBack = 60,
}) {
  if (isBusy) return;

  const useOwnKey = Boolean(currentSettings.useOwnKey);
  const apiKey = apiKeyInput.value.trim() || currentSettings.geminiApiKey;
  if (useOwnKey && !apiKey) {
    openSettingsSheet();
    ownKeySection.classList.remove("hidden");
    const errEl = createMessageElement({
      type: "error",
      text: tr("ownKeyRequired"),
    });
    chatBox.appendChild(errEl);
    chatBox.scrollTop = chatBox.scrollHeight;
    return;
  }

  switchTab("chat");
  setBusyState(true);
  quickDock.classList.remove("hidden");

  const visibleQuestion = displayQuestion || userQuestion;
  const userMsgObj = {
    id: makeId("u"),
    role: "user",
    type: "user",
    text: visibleQuestion,
  };

  if (sessionMessages.length === 0) {
    chatBox.textContent = "";
  }

  chatBox.appendChild(createMessageElement(userMsgObj));

  const loadingText =
    mode === "quiz"
      ? tr("quizLoading")
      : mode === "map"
        ? tr("mapLoading")
        : "";
  const aiMsgEl = createLoadingMessage(loadingText);
  const aiBody = aiMsgEl.querySelector(".msg-body");

  let rafPending = false;
  let latestStreamText = "";
  const scheduleStreamPaint = (fullText) => {
    latestStreamText = fullText;
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      renderRichContent(aiBody, latestStreamText);
      chatBox.scrollTop = chatBox.scrollHeight;
    });
  };

  try {
    const context = await fetchActiveVideoContext({
      pauseVideo,
      secondsBack,
      secondsForward: 8,
      mode: mode === "map" ? "full" : "moment",
    });

    if (!context.contextText) {
      aiMsgEl.className = "msg error";
      renderRichContent(aiBody, tr("noTranscriptAtTime"));
      return;
    }

    const metaLabel =
      mode === "map"
        ? tr("metaFullMap", {
            time: context.duration ? formatTime(context.duration) : formatTime(context.currentTime),
          })
        : tr("metaMoment", { time: formatTime(context.currentTime) });

    const metaEl = createMessageElement({ type: "meta", text: metaLabel });
    chatBox.insertBefore(metaEl, aiMsgEl);

    const chatHistory = buildChatHistoryForAI();
    const streamCallback =
      mode === "quiz"
        ? undefined
        : (fullText) => scheduleStreamPaint(fullText);

    let answer;
    if (useOwnKey) {
      answer = await streamAskAI({
        apiKey,
        videoTitle: context.videoTitle,
        currentTime: context.currentTime,
        contextText: context.contextText,
        userQuestion,
        mode,
        chatHistory,
        explainLang: currentSettings.explainLang,
        studyLevel: currentSettings.studyLevel,
        onChunk: streamCallback,
      });
    } else {
      const proxyResult = await streamViaProxy({
        mode,
        videoId: context.videoId,
        videoTitle: context.videoTitle,
        currentTime: context.currentTime,
        contextText: context.contextText,
        userQuestion,
        chatHistory,
        explainLang: currentSettings.explainLang,
        studyLevel: currentSettings.studyLevel,
        onChunk: streamCallback,
      });
      answer = proxyResult.text;
      if (proxyResult.usage) {
        updateUsageDisplay(proxyResult.usage);
      }
    }

    let aiRecord;
    if (mode === "quiz") {
      const quizObj = tryParseQuizJson(answer);
      if (quizObj) {
        renderQuizWidget(aiBody, quizObj);
        aiRecord = {
          id: makeId("ai"),
          role: "model",
          type: "ai",
          text: "",
          quizData: quizObj,
          timestampSec: context.currentTime,
          metaText: metaLabel,
        };
        appendMessageActions(aiMsgEl, {
          getText: () => quizObjectToText(quizObj),
          timestampSec: context.currentTime,
        });
      } else {
        renderRichContent(aiBody, answer);
        aiRecord = {
          id: makeId("ai"),
          role: "model",
          type: "ai",
          text: answer,
          timestampSec: context.currentTime,
          metaText: metaLabel,
        };
        appendMessageActions(aiMsgEl, {
          getText: () => answer,
          timestampSec: context.currentTime,
        });
      }
    } else {
      latestStreamText = answer;
      renderRichContent(aiBody, answer);
      aiRecord = {
        id: makeId("ai"),
        role: "model",
        type: "ai",
        text: answer,
        timestampSec: context.currentTime,
        metaText: metaLabel,
      };
      appendMessageActions(aiMsgEl, {
        getText: () => answer,
        timestampSec: context.currentTime,
      });
    }

    sessionMessages.push(userMsgObj, aiRecord);
    await saveActiveChat(visibleQuestion);
    chatBox.scrollTop = chatBox.scrollHeight;
  } catch (err) {
    aiMsgEl.className = "msg error";
    renderRichContent(aiBody, err?.message || "حدث خطأ غير متوقع.");
    chatBox.scrollTop = chatBox.scrollHeight;
  } finally {
    setBusyState(false);
  }
}

// =========================================================================
// دفتر الملاحظات والتصدير (Markdown + PDF)
// =========================================================================
function updateNotesBadge() {
  notesCountBadge.textContent = String(currentNotes.length);
  const hasNotes = currentNotes.length > 0;
  exportMdBtn.disabled = !hasNotes;
  exportPdfBtn.disabled = !hasNotes;
}

function renderNotesList() {
  notesList.textContent = "";

  if (currentNotes.length === 0) {
    const empty = document.createElement("div");
    empty.className = "notes-empty";
    const icon = document.createElement("span");
    icon.className = "notes-empty-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "📝";
    const p = document.createElement("p");
    p.textContent = tr("notesEmptyTitle");
    const small = document.createElement("small");
    small.textContent = tr("notesEmptySub");
    empty.append(icon, p, small);
    notesList.appendChild(empty);
    return;
  }

  for (const note of currentNotes) {
    const card = document.createElement("article");
    card.className = "note-card";

    const header = document.createElement("div");
    header.className = "note-card-header";

    const tsBtn = document.createElement("button");
    tsBtn.type = "button";
    tsBtn.className = "ts-chip";
    tsBtn.dataset.seconds = String(note.timestampSec || 0);
    tsBtn.textContent = `▶ ${formatTime(note.timestampSec || 0)}`;

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "note-delete-btn";
    delBtn.title = "حذف الملاحظة";
    delBtn.textContent = "✕";
    delBtn.addEventListener("click", async () => {
      currentNotes = currentNotes.filter((n) => n.id !== note.id);
      await saveCurrentNotes();
      renderNotesList();
      renderChatMessages();
    });

    header.append(tsBtn, delBtn);

    const body = document.createElement("div");
    body.className = "note-body msg-body";
    renderRichContent(body, note.text || "");

    card.append(header, body);
    notesList.appendChild(card);
  }
}

async function handleAddCustomNote() {
  const text = customNoteInput.value.trim();
  if (!text) return;

  const meta = await fetchActiveVideoMetaFast();
  if (!currentVideoId && meta?.videoId) {
    await loadVideoState(meta.videoId, meta.videoTitle || "", buildWatchUrlWithTime(meta.videoId, 0));
  }
  if (!currentVideoId) return;

  const ts = Math.max(0, Math.floor(Number(meta?.currentTime) || 0));
  currentNotes.push({
    id: makeId("note"),
    timestampSec: ts,
    label: "ملاحظة شخصية",
    text,
    createdAt: Date.now(),
  });
  customNoteInput.value = "";
  await saveCurrentNotes();
  renderNotesList();
}

function exportNotesAsMarkdown() {
  if (!currentVideoId || currentNotes.length === 0) return;

  const safeTitle = currentVideoTitle || "ملخص محاضرة يوتيوب";
  const baseUrl = buildWatchUrlWithTime(currentVideoId, 0);
  const lines = [
    `# ${safeTitle}`,
    "",
    `- رابط الفيديو: ${baseUrl}`,
    `- عدد الملاحظات: ${currentNotes.length}`,
    "",
    "---",
    "",
  ];

  for (const note of currentNotes) {
    const tsLabel = formatTime(note.timestampSec || 0);
    const tsUrl = buildWatchUrlWithTime(currentVideoId, note.timestampSec || 0);
    lines.push(`## [${tsLabel}](${tsUrl})`);
    lines.push("");
    lines.push(note.text || "");
    lines.push("");
    lines.push("---");
    lines.push("");
  }

  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const fileSlug = safeTitle
    .replace(/[\\/:*?"<>|]+/g, "")
    .trim()
    .slice(0, 60) || "cuetutor-notes";

  link.href = blobUrl;
  link.download = `${fileSlug}.md`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
}

async function exportNotesAsPdf() {
  if (!currentVideoId || currentNotes.length === 0) return;
  await saveCurrentNotes();
  const exportUrl = chrome.runtime.getURL(
    `export.html?v=${encodeURIComponent(currentVideoId)}`
  );
  await chrome.tabs.create({ url: exportUrl });
}

// =========================================================================
// التبديل بين التبويبات وربط الأحداث
// =========================================================================
function switchTab(tabName) {
  const isChat = tabName === "chat";
  tabChatBtn.classList.toggle("active", isChat);
  tabNotesBtn.classList.toggle("active", !isChat);
  chatView.classList.toggle("hidden", !isChat);
  notesView.classList.toggle("hidden", isChat);
}

function autoResizeInput() {
  questionInput.style.height = "auto";
  questionInput.style.height = `${Math.min(questionInput.scrollHeight, 110)}px`;
}

function handleTimestampClick(event) {
  const chip = event.target.closest(".ts-chip");
  if (!chip) return;
  const seconds = Number(chip.dataset.seconds);
  if (Number.isFinite(seconds)) {
    seekVideoTo(seconds);
  }
}

chatBox.addEventListener("click", handleTimestampClick);
notesList.addEventListener("click", handleTimestampClick);

tabChatBtn.addEventListener("click", () => switchTab("chat"));
tabNotesBtn.addEventListener("click", () => switchTab("notes"));

toggleHistoryBtn.addEventListener("click", () => {
  if (historyDrawer.classList.contains("hidden")) {
    openHistoryDrawer();
  } else {
    closeHistoryDrawer();
  }
});
closeHistoryBtn.addEventListener("click", closeHistoryDrawer);
historyBackdrop.addEventListener("click", closeHistoryDrawer);

newChatBtn.addEventListener("click", startNewChat);
historyNewChatBtn.addEventListener("click", startNewChat);
toggleThemeBtn.addEventListener("click", toggleTheme);

toggleSettingsBtn.addEventListener("click", () => {
  if (settingsPanel.classList.contains("hidden")) {
    openSettingsSheet();
  } else {
    closeSettingsSheet();
  }
});

closeSettingsBtn.addEventListener("click", closeSettingsSheet);
settingsBackdrop.addEventListener("click", closeSettingsSheet);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!settingsPanel.classList.contains("hidden")) closeSettingsSheet();
    if (!historyDrawer.classList.contains("hidden")) closeHistoryDrawer();
  }
});

toggleKeyVisibilityBtn.addEventListener("click", () => {
  apiKeyInput.type = apiKeyInput.type === "password" ? "text" : "password";
});

useOwnKeyToggle.addEventListener("change", () => {
  syncOwnKeyVisibility();
  currentSettings.useOwnKey = useOwnKeyToggle.checked;
  chrome.storage.local.set({ useOwnKey: currentSettings.useOwnKey }).catch(() => {});
  if (useOwnKeyToggle.checked) {
    updateUsageDisplay(null);
  } else {
    refreshUsageInfo();
  }
});

explainLangSelect.addEventListener("change", () => {
  currentSettings.explainLang = explainLangSelect.value || "ar";
  chrome.storage.local.set({ explainLang: currentSettings.explainLang }).catch(() => {});
  applyDocumentLocale(currentSettings.explainLang);
  updateVideoContextBar();
  updateAccountUI();
  updateUsageDisplay();
  updateHistoryBadge();
  renderHistoryList();
  renderChatMessages();
  renderNotesList();
});

googleSignInBtn.addEventListener("click", async () => {
  accountFeedback.classList.add("hidden");
  googleSignInBtn.disabled = true;
  try {
    const res = await signInWithGoogle(currentSettings.explainLang);
    currentAccount = {
      userId: res.user.id,
      email: res.user.email,
      name: res.user.name,
      picture: res.user.picture,
      isAuthenticated: true,
      plan: res.user.plan,
      subscriptionStatus: res.user.subscriptionStatus,
    };
    updateAccountUI();
    updateUsageDisplay(res.usage || null);
  } catch (err) {
    accountFeedback.textContent = err?.message || tr("signInFailed");
    accountFeedback.classList.remove("hidden");
  } finally {
    googleSignInBtn.disabled = false;
  }
});

signOutBtn.addEventListener("click", async () => {
  accountFeedback.classList.add("hidden");
  await signOutAccount();
  currentAccount = null;
  latestUsage = null;
  await refreshUsageInfo();
});

upgradeProBtn.addEventListener("click", async () => {
  accountFeedback.classList.add("hidden");
  const url = buildProCheckoutUrl(currentAccount);
  if (!url) {
    accountFeedback.textContent = tr("checkoutNotConfigured");
    accountFeedback.classList.remove("hidden");
    return;
  }
  await chrome.tabs.create({ url });
});

studyLevelSelect.addEventListener("change", () => {
  currentSettings.studyLevel = studyLevelSelect.value || "university";
  chrome.storage.local.set({ studyLevel: currentSettings.studyLevel }).catch(() => {});
});

saveKeyBtn.addEventListener("click", saveSettings);

explainRecentBtn.addEventListener("click", () => {
  handleQuery({
    mode: "explain",
    userQuestion: tr("promptExplain"),
    displayQuestion: tr("displayExplain"),
    pauseVideo: true,
    secondsBack: 60,
  });
});

modeMapBtn.addEventListener("click", () => {
  handleQuery({
    mode: "map",
    userQuestion: tr("promptMap"),
    displayQuestion: tr("displayMap"),
    pauseVideo: false,
    secondsBack: 60,
  });
});

modeQuizBtn.addEventListener("click", () => {
  handleQuery({
    mode: "quiz",
    userQuestion: tr("promptQuiz"),
    displayQuestion: tr("displayQuiz"),
    pauseVideo: true,
    secondsBack: 300,
  });
});

modeExampleBtn.addEventListener("click", () => {
  handleQuery({
    mode: "example",
    userQuestion: tr("promptExample"),
    displayQuestion: tr("displayExample"),
    pauseVideo: false,
    secondsBack: 90,
  });
});

sendBtn.addEventListener("click", () => {
  const question = questionInput.value.trim();
  if (!question) return;
  questionInput.value = "";
  autoResizeInput();
  handleQuery({
    mode: "chat",
    userQuestion: question,
    displayQuestion: question,
    pauseVideo: false,
    secondsBack: 90,
  });
});

questionInput.addEventListener("input", autoResizeInput);
questionInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendBtn.click();
  }
});

addCustomNoteBtn.addEventListener("click", handleAddCustomNote);
exportMdBtn.addEventListener("click", exportNotesAsMarkdown);
exportPdfBtn.addEventListener("click", exportNotesAsPdf);

// مراقبة تغيير التبويب أو الرابط لتحميل حالة الفيديو تلقائياً
chrome.tabs.onActivated.addListener(() => {
  syncActiveTab(false);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.url || changeInfo.status === "complete")) {
    syncActiveTab(false);
  }
});

// الاستماع لاختصار Alt+Q عندما تكون اللوحة مفتوحة بالفعل
chrome.runtime.onMessage.addListener((message) => {
  if (message?.action === "TRIGGER_EXPLAIN_RECENT") {
    chrome.storage.local.remove("pendingQuickExplainAt").catch(() => {});
    explainRecentBtn.click();
  }
});

// التهيئة عند فتح اللوحة الجانبية
async function init() {
  await loadSettings();
  await loadAllChats();
  await syncActiveTab(true);
  refreshUsageInfo().catch(() => {});

  const { pendingQuickExplainAt } = await chrome.storage.local.get("pendingQuickExplainAt");
  if (pendingQuickExplainAt && Date.now() - pendingQuickExplainAt < 4000) {
    await chrome.storage.local.remove("pendingQuickExplainAt");
    explainRecentBtn.click();
  }
}

init();
