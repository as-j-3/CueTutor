import { askAI, formatTime } from "./aiService.js";

const chatBox = document.getElementById("chatBox");
const questionInput = document.getElementById("questionInput");
const sendBtn = document.getElementById("sendBtn");
const explainRecentBtn = document.getElementById("explainRecentBtn");
const toggleSettingsBtn = document.getElementById("toggleSettingsBtn");
const settingsPanel = document.getElementById("settingsPanel");
const apiKeyInput = document.getElementById("apiKeyInput");
const toggleKeyVisibilityBtn = document.getElementById("toggleKeyVisibilityBtn");
const saveKeyBtn = document.getElementById("saveKeyBtn");
const saveStatus = document.getElementById("saveStatus");

// تحميل مفتاح الـ API المحفوظ عند فتح اللوحة
async function loadApiKey() {
  const { geminiApiKey } = await chrome.storage.local.get("geminiApiKey");
  if (geminiApiKey) {
    apiKeyInput.value = geminiApiKey;
  } else {
    settingsPanel.classList.remove("hidden");
  }
  return geminiApiKey;
}

// تحويل النص مع تنسيق آمن للـ Markdown البسيط (عريض وكود مضمن)
function renderFormattedText(container, text) {
  container.textContent = "";
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;

  for (const match of text.matchAll(pattern)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      container.appendChild(document.createTextNode(text.slice(lastIndex, idx)));
    }

    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      const strong = document.createElement("strong");
      strong.textContent = token.slice(2, -2);
      container.appendChild(strong);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      const code = document.createElement("code");
      code.textContent = token.slice(1, -1);
      container.appendChild(code);
    }

    lastIndex = idx + token.length;
  }

  if (lastIndex < text.length) {
    container.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

// إنشاء عنصر رسالة وإضافته إلى المحادثة
function createMessageElement(text, type) {
  const div = document.createElement("div");
  div.className = `msg ${type}`;

  if (type === "meta") {
    div.textContent = text;
    return div;
  }

  const body = document.createElement("div");
  body.className = "msg-body";
  renderFormattedText(body, text);
  div.appendChild(body);
  return div;
}

function appendMessage(text, type) {
  const div = createMessageElement(text, type);
  chatBox.appendChild(div);
  chatBox.scrollTop = chatBox.scrollHeight;
  return div;
}

function createLoadingMessage() {
  const div = document.createElement("div");
  div.className = "msg ai";

  const body = document.createElement("div");
  body.className = "msg-body";

  const dots = document.createElement("div");
  dots.className = "loading-dots";
  dots.setAttribute("aria-label", "جاري التحليل");
  dots.innerHTML = "<span></span><span></span><span></span>";

  body.appendChild(dots);
  div.appendChild(body);
  chatBox.appendChild(div);
  chatBox.scrollTop = chatBox.scrollHeight;
  return div;
}

function setMessageContent(msgEl, text, type = "ai") {
  msgEl.className = `msg ${type}`;
  const body = msgEl.querySelector(".msg-body") || msgEl;
  renderFormattedText(body, text);
  chatBox.scrollTop = chatBox.scrollHeight;
}

// إرسال رسالة إلى content script مع حقن تلقائي إذا لم يكن محقوناً بعد
function sendMessageToTab(tabId, payload) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, payload, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

// جلب سياق الفيديو من التبويب النشط في يوتيوب
async function fetchActiveVideoContext(pauseVideo = false, secondsBack = 60) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  const isYouTubeVideo =
    tab?.url &&
    (tab.url.includes("youtube.com/watch") || tab.url.includes("youtube.com/shorts/"));

  if (!tab || !isYouTubeVideo) {
    throw new Error("افتحي صفحة فيديو على يوتيوب أولاً.");
  }

  const payload = { action: "GET_VIDEO_CONTEXT", pauseVideo, secondsBack };
  let response;

  try {
    response = await sendMessageToTab(tab.id, payload);
  } catch {
    // إذا كانت الصفحة مفتوحة قبل تثبيت/تحديث الإضافة، نحقن content.js تلقائياً
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"],
      });
      response = await sendMessageToTab(tab.id, payload);
    } catch {
      throw new Error("تعذر الاتصال بصفحة اليوتيوب. تأكدي من فتح الفيديو ثم حاولي مرة أخرى.");
    }
  }

  if (response?.error) {
    throw new Error(response.error);
  }

  return response;
}

// تنفيذ طلب الشرح أو الإجابة مع ربطه بتوقيت الفيديو
async function handleQuery({ userQuestion, pauseVideo, secondsBack }) {
  const apiKey = apiKeyInput.value.trim();
  if (!apiKey) {
    settingsPanel.classList.remove("hidden");
    appendMessage("الرجاء إدخال مفتاح Gemini API أولاً.", "error");
    return;
  }

  sendBtn.disabled = true;
  explainRecentBtn.disabled = true;

  appendMessage(userQuestion, "user");
  const loadingMsg = createLoadingMessage();

  try {
    const context = await fetchActiveVideoContext(pauseVideo, secondsBack);

    if (!context.contextText) {
      setMessageContent(loadingMsg, "لا يوجد نص مسجّل في هذا التوقيت من الفيديو.", "error");
      return;
    }

    const metaEl = createMessageElement(
      `تم التقاط السياق عند الدقيقة ${formatTime(context.currentTime)}`,
      "meta"
    );
    chatBox.insertBefore(metaEl, loadingMsg);

    const answer = await askAI({
      apiKey,
      videoTitle: context.videoTitle,
      currentTime: context.currentTime,
      contextText: context.contextText,
      userQuestion,
    });

    setMessageContent(loadingMsg, answer, "ai");
  } catch (err) {
    setMessageContent(loadingMsg, err.message, "error");
  } finally {
    sendBtn.disabled = false;
    explainRecentBtn.disabled = false;
  }
}

function autoResizeInput() {
  questionInput.style.height = "auto";
  questionInput.style.height = `${Math.min(questionInput.scrollHeight, 110)}px`;
}

toggleSettingsBtn.addEventListener("click", () => {
  settingsPanel.classList.toggle("hidden");
});

toggleKeyVisibilityBtn.addEventListener("click", () => {
  const isPassword = apiKeyInput.type === "password";
  apiKeyInput.type = isPassword ? "text" : "password";
});

saveKeyBtn.addEventListener("click", async () => {
  await chrome.storage.local.set({ geminiApiKey: apiKeyInput.value.trim() });
  saveStatus.textContent = "تم الحفظ بنجاح";
  setTimeout(() => {
    saveStatus.textContent = "";
    settingsPanel.classList.add("hidden");
  }, 1200);
});

explainRecentBtn.addEventListener("click", () => {
  handleQuery({
    userQuestion: "اشرح لي بالعربي وببساطة إيش قال المتحدث في آخر دقيقة؟",
    pauseVideo: true,
    secondsBack: 60,
  });
});

sendBtn.addEventListener("click", () => {
  const question = questionInput.value.trim();
  if (!question) return;
  questionInput.value = "";
  autoResizeInput();
  handleQuery({
    userQuestion: question,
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

loadApiKey();
