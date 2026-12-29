import { formatTime, parseTimestamp } from "./aiService.js";
import { applyDocumentLocale, resolveUiLocale, t } from "./i18n.js";

const videoTitleEl = document.getElementById("videoTitle");
const videoMetaEl = document.getElementById("videoMeta");
const notesContainerEl = document.getElementById("notesContainer");
const printBtn = document.getElementById("printBtn");

function buildWatchUrl(videoId, seconds = 0) {
  if (!videoId) return "";
  const sec = Math.max(0, Math.floor(Number(seconds) || 0));
  return sec > 0
    ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${sec}s`
    : `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}

function appendInline(target, text, videoId) {
  const tokenPattern = /(\*\*[^*]+\*\*|`[^`]+`|\[?\b\d{1,2}:\d{2}(?::\d{2})?\b\]?)/g;
  let lastIndex = 0;

  for (const match of text.matchAll(tokenPattern)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      target.appendChild(document.createTextNode(text.slice(lastIndex, idx)));
    }

    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      const strong = document.createElement("strong");
      appendInline(strong, token.slice(2, -2), videoId);
      target.appendChild(strong);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      const code = document.createElement("code");
      code.textContent = token.slice(1, -1);
      target.appendChild(code);
    } else {
      const cleanTs = token.replace(/[\[\]]/g, "");
      const sec = parseTimestamp(cleanTs);
      if (sec !== null && videoId) {
        const a = document.createElement("a");
        a.href = buildWatchUrl(videoId, sec);
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.className = "note-ts";
        a.style.marginBottom = "0";
        a.style.padding = "0 6px";
        a.textContent = `▶ ${cleanTs}`;
        target.appendChild(a);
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

function renderRichNoteBody(container, text, videoId) {
  const safeText = String(text || "");
  const codeBlockPattern = /```(?:[a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g;
  let lastIndex = 0;

  const renderLines = (chunk) => {
    let listEl = null;
    for (const rawLine of chunk.split("\n")) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        listEl = null;
        continue;
      }

      const heading = trimmed.match(/^#{1,4}\s+(.+)$/);
      if (heading) {
        listEl = null;
        const h4 = document.createElement("h4");
        appendInline(h4, heading[1], videoId);
        container.appendChild(h4);
        continue;
      }

      const bullet = trimmed.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
      if (bullet) {
        if (!listEl) {
          listEl = document.createElement("ul");
          container.appendChild(listEl);
        }
        const li = document.createElement("li");
        appendInline(li, bullet[1], videoId);
        listEl.appendChild(li);
        continue;
      }

      listEl = null;
      const p = document.createElement("p");
      appendInline(p, rawLine, videoId);
      container.appendChild(p);
    }
  };

  for (const match of safeText.matchAll(codeBlockPattern)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) renderLines(safeText.slice(lastIndex, idx));

    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = (match[1] || "").replace(/\n$/, "");
    pre.appendChild(code);
    container.appendChild(pre);

    lastIndex = idx + match[0].length;
  }

  if (lastIndex < safeText.length) renderLines(safeText.slice(lastIndex));
}

printBtn.addEventListener("click", () => {
  window.print();
});

async function init() {
  const { explainLang } = await chrome.storage.local.get("explainLang");
  const lang = explainLang || "ar";
  const locale = applyDocumentLocale(lang);

  const params = new URLSearchParams(window.location.search);
  const videoId = params.get("v") || "";

  if (!videoId) {
    notesContainerEl.textContent = t(locale, "exportNoVideo");
    notesContainerEl.className = "empty";
    return;
  }

  const stored = await chrome.storage.local.get([
    `notes_${videoId}`,
    `meta_${videoId}`,
  ]);

  const notes = Array.isArray(stored[`notes_${videoId}`]) ? stored[`notes_${videoId}`] : [];
  const meta = stored[`meta_${videoId}`] || {};
  const title = meta.title || t(locale, "defaultVideoTitle");
  const url = meta.url || buildWatchUrl(videoId, 0);

  document.title = `${title} — CueTutor`;
  videoTitleEl.textContent = title;

  const linkEl = document.createElement("a");
  linkEl.href = url;
  linkEl.target = "_blank";
  linkEl.rel = "noopener noreferrer";
  linkEl.textContent = url;

  const countSpan = document.createElement("span");
  countSpan.textContent = t(locale, "exportNotesCount", { count: notes.length });

  const dateSpan = document.createElement("span");
  dateSpan.textContent = t(locale, "exportDate", {
    date: new Date().toLocaleDateString(resolveUiLocale(lang) === "ar" ? "ar-SA" : locale),
  });

  videoMetaEl.append(countSpan, dateSpan, linkEl);

  if (notes.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = t(locale, "notesEmptyTitle");
    notesContainerEl.appendChild(empty);
    return;
  }

  for (const note of notes) {
    const card = document.createElement("div");
    card.className = "note-item";

    const tsLink = document.createElement("a");
    tsLink.className = "note-ts";
    tsLink.href = buildWatchUrl(videoId, note.timestampSec || 0);
    tsLink.target = "_blank";
    tsLink.rel = "noopener noreferrer";
    tsLink.textContent = `▶ ${formatTime(note.timestampSec || 0)}`;

    const body = document.createElement("div");
    body.className = "note-content";
    renderRichNoteBody(body, note.text || "", videoId);

    card.append(tsLink, body);
    notesContainerEl.appendChild(card);
  }

  // فتح نافذة الطباعة تلقائياً بعد اكتمال الرسم
  setTimeout(() => {
    window.print();
  }, 250);
}

init();
