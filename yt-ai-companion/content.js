if (window.__ytAiCompanionVersion !== 4) {
  window.__ytAiCompanionVersion = 4;

  if (window.__ytAiCaptionTimer) {
    clearInterval(window.__ytAiCaptionTimer);
  }

  let fullTranscriptCache = { videoId: null, items: [] };
  const liveCaptionBuffer = new Map(); // videoId -> Array<{ startSec, text }>
  const interceptedTranscripts = new Map(); // videoId -> Array<{ startSec, text }>

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // تنسيق الثواني إلى MM:SS أو HH:MM:SS لإدراجها داخل النص
  function formatTimestampInline(totalSeconds) {
    const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    if (hrs > 0) {
      return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    }
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }

  // استخراج معرف الفيديو الحالي من الرابط (يدعم watch و shorts)
  function getCurrentVideoId() {
    const params = new URLSearchParams(window.location.search);
    const v = params.get("v");
    if (v) return v;

    const shortsMatch = window.location.pathname.match(/\/shorts\/([a-zA-Z0-9_-]+)/);
    return shortsMatch ? shortsMatch[1] : null;
  }

  // تحويل نص التوقيت (مثل 01:25 أو ١:٠٢:١٥) إلى ثوانٍ
  function parseTimestampToSeconds(raw) {
    if (raw == null) return null;
    const normalized = String(raw)
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[^\d:]/g, "");
    if (!normalized || !normalized.includes(":")) return null;

    const parts = normalized.split(":").map(Number);
    if (parts.some((n) => Number.isNaN(n))) return null;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return null;
  }

  // ترتيب مقاطع النص وإزالة التكرار
  function dedupeAndSortSegments(items) {
    const seen = new Set();
    const cleaned = [];

    for (const item of items) {
      if (!item || typeof item.startSec !== "number" || Number.isNaN(item.startSec)) continue;
      const text = String(item.text || "").replace(/\s+/g, " ").trim();
      if (!text) continue;

      const key = `${Math.round(item.startSec * 2)}|${text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      cleaned.push({ startSec: item.startSec, text });
    }

    cleaned.sort((a, b) => a.startSec - b.startSec);
    return cleaned;
  }

  // مراقب خفيف يلتقط الترجمة الظاهرة على الشاشة أولاً بأول كطبقة احتياطية إضافية
  let lastObservedCaption = "";
  window.__ytAiCaptionTimer = setInterval(() => {
    const video = document.querySelector("video");
    const videoId = getCurrentVideoId();
    if (!video || !videoId) return;

    const segEls = document.querySelectorAll(".ytp-caption-segment");
    if (!segEls.length) return;

    const currentText = Array.from(segEls)
      .map((el) => el.textContent || "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    if (!currentText || currentText === lastObservedCaption) return;
    lastObservedCaption = currentText;

    if (!liveCaptionBuffer.has(videoId)) {
      liveCaptionBuffer.set(videoId, []);
    }
    const buf = liveCaptionBuffer.get(videoId);
    buf.push({ startSec: video.currentTime, text: currentText });
    if (buf.length > 600) buf.shift();
  }, 900);

  // قراءة وحفظ الترجمة الكاملة في sessionStorage لتجنب إعادة الطلبات نهائياً
  function loadCachedFullTranscript(videoId) {
    if (fullTranscriptCache.videoId === videoId && fullTranscriptCache.items.length > 0) {
      return fullTranscriptCache.items;
    }
    try {
      const raw = sessionStorage.getItem(`yt_ai_tx_v2_${videoId}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          fullTranscriptCache = { videoId, items: parsed };
          return parsed;
        }
      }
    } catch {
      // تجاهل أخطاء sessionStorage
    }
    return null;
  }

  function saveCachedFullTranscript(videoId, items) {
    fullTranscriptCache = { videoId, items };
    try {
      sessionStorage.setItem(`yt_ai_tx_v2_${videoId}`, JSON.stringify(items));
    } catch {
      // تجاهل امتلاء الذاكرة المؤقتة
    }
  }

  // اعتراض استجابات يوتيوب الأصلية (timedtext و get_transcript) بدون أي طلبات إضافية
  function recordInterceptedResponse(url, text) {
    if (!url || !text) return;
    try {
      if (url.includes("/api/timedtext")) {
        const u = new URL(url, window.location.origin);
        const vid = u.searchParams.get("v") || getCurrentVideoId();
        if (!vid) return;
        const items = parseTimedTextPayload(text);
        if (items.length > 0) {
          interceptedTranscripts.set(vid, items);
          saveCachedFullTranscript(vid, items);
        }
      } else if (url.includes("/youtubei/v1/get_transcript")) {
        const vid = getCurrentVideoId();
        if (!vid) return;
        const data = JSON.parse(text);
        const items = extractSegmentsFromTranscriptJson(data);
        if (items.length > 0) {
          interceptedTranscripts.set(vid, items);
          saveCachedFullTranscript(vid, items);
        }
      }
    } catch {
      // تجاهل أخطاء التحليل غير المتوقعة
    }
  }

  if (!window.__ytAiNetworkHooked) {
    window.__ytAiNetworkHooked = true;

    const origFetch = window.fetch;
    window.fetch = async function (...args) {
      const response = await origFetch.apply(this, args);
      try {
        const url = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
        if (url.includes("/api/timedtext") || url.includes("/youtubei/v1/get_transcript")) {
          if (response.ok) {
            response
              .clone()
              .text()
              .then((txt) => recordInterceptedResponse(url, txt))
              .catch(() => {});
          }
        }
      } catch {
        // تجاهل
      }
      return response;
    };

    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__ytAiUrl = typeof url === "string" ? url : String(url || "");
      return origOpen.apply(this, [method, url, ...rest]);
    };

    XMLHttpRequest.prototype.send = function (...args) {
      const url = this.__ytAiUrl || "";
      if (url.includes("/api/timedtext") || url.includes("/youtubei/v1/get_transcript")) {
        this.addEventListener("load", function () {
          if (this.status >= 200 && this.status < 300 && typeof this.responseText === "string") {
            recordInterceptedResponse(url, this.responseText);
          }
        });
      }
      return origSend.apply(this, args);
    };
  }

  // =========================================================================
  // الطبقة 1: جلب النص عبر واجهة get_transcript الداخلية (لا تمر عبر timedtext)
  // =========================================================================
  function findWatchDataForVideo(videoId) {
    const candidates = [
      document.querySelector("ytd-watch-flexy")?.data,
      document.querySelector("ytd-watch-grid")?.data,
      window.ytInitialData,
    ].filter(Boolean);

    for (const data of candidates) {
      const vid = data?.currentVideoEndpoint?.watchEndpoint?.videoId;
      if (!vid || vid === videoId) return data;
    }
    return null;
  }

  function findTranscriptParams(root) {
    if (!root || typeof root !== "object") return null;
    const seen = new WeakSet();
    const stack = [root];
    let steps = 0;

    while (stack.length > 0 && steps < 25000) {
      steps++;
      const curr = stack.pop();
      if (!curr || typeof curr !== "object" || seen.has(curr)) continue;
      seen.add(curr);

      if (typeof curr.getTranscriptEndpoint?.params === "string") {
        return curr.getTranscriptEndpoint.params;
      }

      if (Array.isArray(curr)) {
        for (let i = 0; i < curr.length; i++) stack.push(curr[i]);
      } else {
        for (const key of Object.keys(curr)) {
          if (key.startsWith("__") || key === "polymerController") continue;
          stack.push(curr[key]);
        }
      }
    }
    return null;
  }

  function extractSegmentsFromTranscriptJson(root) {
    const results = [];
    const seen = new WeakSet();
    const stack = [root];

    while (stack.length > 0) {
      const curr = stack.pop();
      if (!curr || typeof curr !== "object" || seen.has(curr)) continue;
      seen.add(curr);

      if (curr.transcriptSegmentRenderer) {
        const r = curr.transcriptSegmentRenderer;
        const startSec =
          r.startMs !== undefined
            ? parseInt(r.startMs, 10) / 1000
            : parseTimestampToSeconds(r.startTimeText?.simpleText);
        const text =
          r.snippet?.runs?.map((x) => x.text || "").join("") ||
          r.snippet?.simpleText ||
          "";
        if (startSec !== null && !Number.isNaN(startSec) && text.trim()) {
          results.push({ startSec, text });
        }
        continue;
      }

      if (curr.transcriptSegmentViewModel) {
        const vm = curr.transcriptSegmentViewModel;
        const tsRaw =
          vm.timestamp?.content ||
          vm.timestamp ||
          vm.startTimeText?.content ||
          vm.startTimeText;
        const startSec =
          vm.startMs !== undefined
            ? parseInt(vm.startMs, 10) / 1000
            : parseTimestampToSeconds(tsRaw);
        const text =
          (typeof vm.subtitle === "string" ? vm.subtitle : vm.subtitle?.content) ||
          vm.text?.content ||
          "";
        if (startSec !== null && !Number.isNaN(startSec) && text.trim()) {
          results.push({ startSec, text });
        }
        continue;
      }

      if (Array.isArray(curr)) {
        for (let i = curr.length - 1; i >= 0; i--) stack.push(curr[i]);
      } else {
        for (const val of Object.values(curr)) {
          if (val && typeof val === "object") stack.push(val);
        }
      }
    }

    return dedupeAndSortSegments(results);
  }

  async function tryInnerTubeGetTranscript(videoId) {
    const watchData = findWatchDataForVideo(videoId);
    const params = findTranscriptParams(watchData);
    if (!params) return null;

    const ytcfgObj = window.ytcfg;
    const apiKey =
      ytcfgObj?.get?.("INNERTUBE_API_KEY") || ytcfgObj?.data_?.INNERTUBE_API_KEY || "";
    const liveContext =
      ytcfgObj?.get?.("INNERTUBE_CONTEXT") || ytcfgObj?.data_?.INNERTUBE_CONTEXT;
    const clientVersion = liveContext?.client?.clientVersion || "2.20250523.01.00";
    const clientNameId = String(
      ytcfgObj?.get?.("INNERTUBE_CONTEXT_CLIENT_NAME") ||
        ytcfgObj?.data_?.INNERTUBE_CONTEXT_CLIENT_NAME ||
        1
    );

    const url = `https://www.youtube.com/youtubei/v1/get_transcript?prettyPrint=false${
      apiKey ? `&key=${encodeURIComponent(apiKey)}` : ""
    }`;

    const contextPayload = liveContext
      ? {
          ...liveContext,
          client: {
            ...liveContext.client,
            clientName: liveContext.client?.clientName || "WEB",
            clientVersion,
          },
        }
      : {
          client: {
            clientName: "WEB",
            clientVersion,
            hl: "en",
            gl: "US",
          },
        };

    const body = JSON.stringify({
      context: contextPayload,
      params,
    });

    for (const credentialsMode of ["omit", "same-origin"]) {
      try {
        const res = await fetch(url, {
          method: "POST",
          credentials: credentialsMode,
          headers: {
            "Content-Type": "application/json",
            "X-YouTube-Client-Name": clientNameId,
            "X-YouTube-Client-Version": clientVersion,
          },
          body,
        });
        if (!res.ok) continue;

        const data = await res.json();
        const segments = extractSegmentsFromTranscriptJson(data);
        if (segments.length > 0) return segments;
      } catch {
        // ننتقل للمحاولة التالية
      }
    }

    return null;
  }

  // =========================================================================
  // الطبقة 2: قراءة لوحة النص الأصلية في صفحة يوتيوب (DOM Transcript Panel)
  // =========================================================================
  function getTranscriptPanel() {
    return document.querySelector(
      'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-searchable-transcript"], ' +
        'ytd-engagement-panel-section-list-renderer[target-id*="transcript"]'
    );
  }

  function readDomTranscriptRows(scopeEl) {
    const root = scopeEl || document;
    const rows = [];

    // البنية الحديثة: transcript-segment-view-model
    const viewModelRows = root.querySelectorAll("transcript-segment-view-model");
    for (const row of viewModelRows) {
      let tsText =
        row.querySelector(
          ".ytwTranscriptSegmentViewModelTimestamp, [class*='Timestamp'], [class*='timestamp']"
        )?.textContent || "";
      let bodyText =
        row.querySelector("span[role='text'], .yt-core-attributed-string")?.textContent || "";

      if (!tsText || !bodyText) {
        const leafTexts = [];
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = walker.nextNode())) {
          const val = (n.nodeValue || "").trim();
          if (val) leafTexts.push(val);
        }
        const tsIdx = leafTexts.findIndex((t) =>
          /^[\d٠-٩]{1,2}:[\d٠-٩]{2}(?::[\d٠-٩]{2})?$/.test(t.replace(/[^\d٠-٩:]/g, ""))
        );
        if (tsIdx !== -1) {
          tsText = tsText || leafTexts[tsIdx];
          bodyText =
            bodyText ||
            leafTexts
              .filter((_, i) => i !== tsIdx)
              .join(" ")
              .trim();
        }
      }

      const startSec = parseTimestampToSeconds(tsText);
      if (startSec !== null && bodyText.trim()) {
        rows.push({ startSec, text: bodyText.trim() });
      }
    }

    // البنية الكلاسيكية: ytd-transcript-segment-renderer
    const legacyRows = root.querySelectorAll("ytd-transcript-segment-renderer");
    for (const row of legacyRows) {
      const tsText = row.querySelector(".segment-timestamp")?.textContent || "";
      const bodyText = row.querySelector(".segment-text")?.textContent || "";
      const startSec = parseTimestampToSeconds(tsText);
      if (startSec !== null && bodyText.trim()) {
        rows.push({ startSec, text: bodyText.trim() });
      }
    }

    return dedupeAndSortSegments(rows);
  }

  function findShowTranscriptButton() {
    const direct = document.querySelector(
      "ytd-video-description-transcript-section-renderer button, " +
        "ytd-video-description-transcript-section-renderer yt-button-shape button"
    );
    if (direct) return direct;

    const metaButtons = document.querySelectorAll("ytd-watch-metadata button");
    for (const btn of metaButtons) {
      const label = `${btn.getAttribute("aria-label") || ""} ${btn.textContent || ""}`.toLowerCase();
      if (
        label.includes("show transcript") ||
        label.includes("إظهار النص") ||
        label.includes("عرض النص")
      ) {
        return btn;
      }
    }
    return null;
  }

  function findScrollableChild(panel) {
    if (!panel) return null;
    const candidates = panel.querySelectorAll("*");
    let best = null;
    let maxDiff = 20;
    for (const el of candidates) {
      const diff = el.scrollHeight - el.clientHeight;
      if (diff > maxDiff) {
        const overflowY = getComputedStyle(el).overflowY;
        if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
          best = el;
          maxDiff = diff;
        }
      }
    }
    return best;
  }

  async function tryDomTranscriptPanel(
    currentTime,
    secondsBack,
    secondsForward,
    videoDuration,
    mode = "moment"
  ) {
    let panel = getTranscriptPanel();
    const wasAlreadyExpanded =
      panel?.getAttribute("visibility") === "ENGAGEMENT_PANEL_VISIBILITY_EXPANDED";

    let openedByUs = false;
    let expandedDescByUs = false;

    if (!wasAlreadyExpanded) {
      let showBtn = findShowTranscriptButton();

      if (!showBtn) {
        const expandDescBtn = document.querySelector(
          "#description-inline-expander #expand, tp-yt-paper-button#expand"
        );
        if (expandDescBtn && expandDescBtn.offsetParent !== null) {
          expandDescBtn.click();
          expandedDescByUs = true;
          for (let i = 0; i < 15; i++) {
            await sleep(120);
            showBtn = findShowTranscriptButton();
            if (showBtn) break;
          }
        }
      }

      if (showBtn) {
        showBtn.click();
        openedByUs = true;
      }

      if (expandedDescByUs) {
        const collapseBtn = document.querySelector(
          "#description-inline-expander #collapse, tp-yt-paper-button#collapse"
        );
        collapseBtn?.click();
      }

      if (!showBtn) return null;
    }

    // انتظار ظهور عناصر النص داخل اللوحة
    let collected = [];
    for (let attempt = 0; attempt < 24; attempt++) {
      panel = getTranscriptPanel();
      collected = readDomTranscriptRows(panel);
      if (collected.length > 0) break;
      await sleep(150);
    }

    if (collected.length === 0) {
      return null;
    }

    // التعامل مع التمرير الافتراضي (Virtual Scrolling)
    const fromSec = Math.max(0, currentTime - secondsBack);
    const toSec = currentTime + secondsForward;
    panel = getTranscriptPanel();
    const scroller = findScrollableChild(panel);
    let sweptFull = false;

    if (scroller) {
      const maxScroll = Math.max(1, scroller.scrollHeight - scroller.clientHeight);

      if (mode === "full") {
        // مسح كامل اللوحة على 6 مواضع متساوية لجمع خط زمني يغطي الفيديو بأكمله
        const positions = [0, 0.2, 0.4, 0.6, 0.8, 1];
        for (const ratio of positions) {
          scroller.scrollTop = Math.floor(ratio * maxScroll);
          scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
          await sleep(220);
          const moreRows = readDomTranscriptRows(panel);
          collected = dedupeAndSortSegments([...collected, ...moreRows]);
        }
        scroller.scrollTop = 0;
        sweptFull = true;
      } else {
        for (let step = 0; step < 5; step++) {
          const minSec = collected[0].startSec;
          const maxSec = collected[collected.length - 1].startSec;
          const coversTarget = minSec <= currentTime && maxSec >= fromSec;
          if (coversTarget) break;

          if (step === 0 && videoDuration > 0) {
            const ratio = Math.min(1, Math.max(0, (currentTime - secondsBack / 2) / videoDuration));
            scroller.scrollTop = Math.floor(ratio * maxScroll);
          } else if (maxSec < fromSec) {
            scroller.scrollTop = Math.min(maxScroll, scroller.scrollTop + scroller.clientHeight * 1.5);
          } else if (minSec > toSec) {
            scroller.scrollTop = Math.max(0, scroller.scrollTop - scroller.clientHeight * 1.5);
          } else {
            break;
          }

          scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
          await sleep(280);
          const moreRows = readDomTranscriptRows(panel);
          collected = dedupeAndSortSegments([...collected, ...moreRows]);
        }
      }
    }

    // إغلاق اللوحة إذا فتحناها نحن حتى لا نربك واجهة المستخدم
    if (openedByUs && panel) {
      const closeBtn = panel.querySelector(
        '#visibility-button button, button[aria-label*="Close" i], button[aria-label*="إغلاق"]'
      );
      closeBtn?.click();
    }

    const isLikelyFull =
      sweptFull || !scroller || scroller.scrollHeight <= scroller.clientHeight * 2.5;
    return { items: collected, isFull: isLikelyFull };
  }

  // =========================================================================
  // الطبقة 3: قراءة ملف timedtext الموقع بـ pot من ذاكرة المتصفح / مشغل يوتيوب
  // =========================================================================
  function parseTimedTextPayload(bodyText) {
    const trimmed = (bodyText || "").trim();
    if (!trimmed) return [];

    // صيغة JSON3
    if (trimmed.startsWith("{")) {
      try {
        const data = JSON.parse(trimmed);
        const items = (data.events || [])
          .filter((ev) => ev.segs && ev.tStartMs !== undefined)
          .map((ev) => ({
            startSec: ev.tStartMs / 1000,
            text: ev.segs
              .map((s) => s.utf8 || "")
              .join("")
              .replace(/\s+/g, " ")
              .trim(),
          }));
        return dedupeAndSortSegments(items);
      } catch {
        // متابعة لمحاولة XML
      }
    }

    // صيغة XML بنوعيها srv3 (<p t="ms">) و srv1 (<text start="sec">)
    if (trimmed.startsWith("<")) {
      const doc = new DOMParser().parseFromString(trimmed, "text/xml");
      const pNodes = Array.from(doc.querySelectorAll("p[t]"));
      if (pNodes.length > 0) {
        return dedupeAndSortSegments(
          pNodes.map((p) => ({
            startSec: parseFloat(p.getAttribute("t") || "0") / 1000,
            text: (p.textContent || "").replace(/\s+/g, " ").trim(),
          }))
        );
      }

      const textNodes = Array.from(doc.querySelectorAll("text[start]"));
      if (textNodes.length > 0) {
        return dedupeAndSortSegments(
          textNodes.map((node) => ({
            startSec: parseFloat(node.getAttribute("start") || "0"),
            text: (node.textContent || "").replace(/\s+/g, " ").trim(),
          }))
        );
      }
    }

    return [];
  }

  function findTimedTextUrlsInResources(videoId) {
    const entries = performance.getEntriesByType("resource") || [];
    const matches = entries
      .map((e) => e.name)
      .filter(
        (url) =>
          url.includes("/api/timedtext") &&
          (url.includes(`v=${videoId}`) || url.includes(`v%3D${videoId}`))
      );

    // تفضيل الروابط الموقعة بـ pot والأحدث أولاً
    return matches.reverse().sort((a, b) => {
      const aPot = a.includes("pot=") ? 1 : 0;
      const bPot = b.includes("pot=") ? 1 : 0;
      return bPot - aPot;
    });
  }

  async function tryPlayerCachedTimedText(videoId) {
    let urls = findTimedTextUrlsInResources(videoId);

    // إذا لم يُحمّل المشغل ملف الترجمة بعد، نفعّل زر الترجمة لحظياً ليولّد المشغل رابط pot الأصلي
    if (urls.length === 0) {
      const subBtn = document.querySelector(".ytp-subtitles-button");
      const canToggle =
        subBtn &&
        subBtn.offsetParent !== null &&
        subBtn.getAttribute("aria-disabled") !== "true";

      if (canToggle) {
        const wasPressed = subBtn.getAttribute("aria-pressed") === "true";
        if (!wasPressed) {
          subBtn.click();
          for (let i = 0; i < 15; i++) {
            await sleep(120);
            urls = findTimedTextUrlsInResources(videoId);
            if (urls.length > 0) break;
          }
          subBtn.click();
        }
      }
    }

    for (const url of urls) {
      for (const cacheMode of ["force-cache", "default"]) {
        try {
          const res = await fetch(url, { cache: cacheMode });
          if (!res.ok) continue;
          const text = await res.text();
          const items = parseTimedTextPayload(text);
          if (items.length > 0) return items;
        } catch {
          // الانتقال للخيار التالي
        }
      }
    }

    return null;
  }

  // =========================================================================
  // المنسق الرئيسي لجلب السياق من أفضل طبقة متاحة
  // =========================================================================
  function getContextSlice(transcript, currentTime, secondsBack = 60, secondsForward = 8) {
    const from = Math.max(0, currentTime - secondsBack);
    const to = currentTime + secondsForward;

    let slice = transcript.filter((item) => item.startSec >= from && item.startSec <= to);

    // إذا كانت الفجوة بين الجمل أطول من النافذة، نأخذ أقرب الجمل السابقة للتوقيت الحالي
    if (slice.length === 0 && transcript.length > 0) {
      const earlier = transcript.filter((item) => item.startSec <= to);
      slice = earlier.slice(-6);
    }

    const parts = [];
    let lastMarkerSec = -Infinity;

    for (const item of slice) {
      if (item.startSec - lastMarkerSec >= 15) {
        parts.push(`[${formatTimestampInline(item.startSec)}]`);
        lastMarkerSec = item.startSec;
      }
      parts.push(item.text);
    }

    return parts.join(" ");
  }

  // تجميع نص الفيديو الكامل في كتل زمنية (~25 ثانية) مع حد أقصى مناسب لجميع النماذج
  function getFullVideoContext(transcript, maxChars = 18000) {
    if (!Array.isArray(transcript) || transcript.length === 0) return "";

    const blocks = [];
    let currentBlock = null;

    for (const item of transcript) {
      if (!currentBlock || item.startSec - currentBlock.startSec >= 25) {
        currentBlock = { startSec: item.startSec, texts: [item.text] };
        blocks.push(currentBlock);
      } else {
        currentBlock.texts.push(item.text);
      }
    }

    let formatted = blocks.map(
      (b) => `[${formatTimestampInline(b.startSec)}] ${b.texts.join(" ")}`
    );
    let joined = formatted.join("\n");

    if (joined.length <= maxChars) {
      return joined;
    }

    // تقليص متوازن على طول المحاضرة بالكامل لضمان تمثيل البداية والوسط والنهاية
    const avgBlockLen = joined.length / formatted.length;
    const targetCount = Math.max(12, Math.floor(maxChars / Math.min(avgBlockLen, 260)));
    const sampled = [];

    if (formatted.length > targetCount) {
      const step = (formatted.length - 1) / (targetCount - 1);
      for (let i = 0; i < targetCount; i++) {
        const idx = Math.min(formatted.length - 1, Math.round(i * step));
        sampled.push(formatted[idx]);
      }
    } else {
      sampled.push(...formatted);
    }

    const perBlockLimit = Math.max(80, Math.floor((maxChars - sampled.length * 2) / sampled.length));
    const trimmed = sampled.map((line) =>
      line.length > perBlockLimit ? `${line.slice(0, perBlockLimit - 1).trim()}…` : line
    );

    return trimmed.join("\n").slice(0, maxChars);
  }

  async function resolveTranscriptForMoment(
    videoId,
    currentTime,
    secondsBack,
    secondsForward,
    duration,
    mode = "moment"
  ) {
    // 0. فحص الذاكرة المؤقتة والاستجابات المعترضة
    const intercepted = interceptedTranscripts.get(videoId);
    if (intercepted && intercepted.length > 0) return intercepted;

    const cached = loadCachedFullTranscript(videoId);
    if (cached) return cached;

    // 1. محاولة واجهة get_transcript المباشرة (سريعة ولا تمر عبر timedtext)
    const innerTubeItems = await tryInnerTubeGetTranscript(videoId);
    if (innerTubeItems && innerTubeItems.length > 0) {
      saveCachedFullTranscript(videoId, innerTubeItems);
      return innerTubeItems;
    }

    // 2. محاولة لوحة النص الأصلية في صفحة يوتيوب (لا تتأثر إطلاقاً بخطأ 429 على timedtext)
    const domResult = await tryDomTranscriptPanel(
      currentTime,
      secondsBack,
      secondsForward,
      duration,
      mode
    );
    if (domResult && domResult.items.length > 0) {
      if (domResult.isFull) {
        saveCachedFullTranscript(videoId, domResult.items);
      }
      return domResult.items;
    }

    // 3. محاولة قراءة ملف الترجمة الأصلي للمشغل من ذاكرة المتصفح (pot-signed)
    const playerItems = await tryPlayerCachedTimedText(videoId);
    if (playerItems && playerItems.length > 0) {
      saveCachedFullTranscript(videoId, playerItems);
      return playerItems;
    }

    // فحص جديد للمعترض بعد محاولة تفعيل الترجمة في الطبقة 3
    const interceptedAfterToggle = interceptedTranscripts.get(videoId);
    if (interceptedAfterToggle && interceptedAfterToggle.length > 0) {
      return interceptedAfterToggle;
    }

    // 4. فحص المخزن اللحظي للترجمة المعروضة على الشاشة
    const liveBuf = liveCaptionBuffer.get(videoId);
    if (liveBuf && liveBuf.length > 0) {
      return dedupeAndSortSegments(liveBuf);
    }

    // التحقق إن كان الفيديو أصلاً بلا ترجمة
    const playerResp = document.getElementById("movie_player")?.getPlayerResponse?.();
    const tracks = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    if (playerResp && (!tracks || tracks.length === 0)) {
      throw new Error("لا توجد ترجمة (CC) متاحة لهذا الفيديو من صانع المحتوى.");
    }

    throw new Error(
      "تعذر استخراج نص الفيديو تلقائياً. افتحي «إظهار النص» أسفل وصف الفيديو ثم اضغطي الزر مرة أخرى."
    );
  }

  function getCleanVideoTitle() {
    return document.title.replace(/^\(\d+\)\s*/, "").replace(/\s*-\s*YouTube$/i, "").trim();
  }

  // الدالة العامة المستدعاة من اللوحة الجانبية لجلب سياق الفيديو
  window.__ytAiGetVideoContext = async function ({
    pauseVideo = false,
    secondsBack = 60,
    secondsForward = 8,
    mode = "moment",
  } = {}) {
    try {
      const video = document.querySelector("video");
      const videoId = getCurrentVideoId();

      if (!video || !videoId) {
        return { error: "افتحي فيديو يوتيوب أولاً." };
      }

      if (pauseVideo && !video.paused) {
        video.pause();
      }

      const currentTime = Math.floor(video.currentTime);
      const duration = Number.isFinite(video.duration) ? video.duration : 0;

      const transcript = await resolveTranscriptForMoment(
        videoId,
        currentTime,
        secondsBack,
        secondsForward,
        duration,
        mode
      );

      const contextText =
        mode === "full"
          ? getFullVideoContext(transcript)
          : getContextSlice(transcript, currentTime, secondsBack, secondsForward);

      return {
        videoId,
        currentTime,
        duration: Math.floor(duration),
        videoTitle: getCleanVideoTitle(),
        contextText,
      };
    } catch (err) {
      return { error: err?.message || "حدث خطأ غير متوقع أثناء قراءة الفيديو." };
    }
  };

  // نقل مشغل الفيديو إلى توقيت محدد بالثواني
  window.__ytAiSeekTo = function (seconds) {
    const video = document.querySelector("video");
    if (!video) return { ok: false, error: "لم يتم العثور على مشغل الفيديو." };

    const rawTarget = Number(seconds);
    if (!Number.isFinite(rawTarget)) {
      return { ok: false, error: "توقيت غير صالح." };
    }

    const maxDuration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : rawTarget;
    const target = Math.max(0, Math.min(rawTarget, maxDuration));
    video.currentTime = target;
    return { ok: true, currentTime: Math.floor(video.currentTime) };
  };

  // جلب بيانات الفيديو الحالي بسرعة دون انتظار استخراج النص
  window.__ytAiGetActiveVideoMeta = function () {
    const video = document.querySelector("video");
    return {
      videoId: getCurrentVideoId(),
      videoTitle: getCleanVideoTitle(),
      currentTime: Math.floor(video?.currentTime || 0),
    };
  };
}
