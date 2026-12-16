import { askAI, formatTime } from "./aiService.js";

const chatBox = document.getElementById("chatBox");
const questionInput = document.getElementById("questionInput");
const sendBtn = document.getElementById("sendBtn");
const explainRecentBtn = document.getElementById("explainRecentBtn");
const toggleSettingsBtn = document.getElementById("toggleSettingsBtn");
const settingsPanel = document.getElementById("settingsPanel");
const apiKeyInput = document.getElementById("apiKeyInput");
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

// إضافة رسالة جديدة إلى نافذة المحادثة
function appendMessage(text, type) {
  const div = document.createElement("div");
  div.className = `msg ${type}`;
  div.textContent = text;
  chatBox.appendChild(div);
  chatBox.scrollTop = chatBox.scrollHeight;
  return div;
}

// جلب سياق الفيديو من التبويب النشط في يوتيوب
async function fetchActiveVideoContext(pauseVideo = false, secondsBack = 60) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab || !tab.url?.includes("youtube.com/watch")) {
    throw new Error("افتحي صفحة فيديو على يوتيوب أولاً.");
  }

  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(
      tab.id,
      { action: "GET_VIDEO_CONTEXT", pauseVideo, secondsBack },
      (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error("حدّثي صفحة اليوتيوب (F5) ثم حاولي مرة أخرى."));
          return;
        }
        if (response?.error) {
          reject(new Error(response.error));
          return;
        }
        resolve(response);
      }
    );
  });
}

// تنفيذ طلب الشرح أو الإجابة مع ربطه بتوقيت الفيديو
async function handleQuery({ userQuestion, pauseVideo, secondsBack }) {
  const apiKey = apiKeyInput.value.trim();
  if (!apiKey) {
    settingsPanel.classList.remove("hidden");
    appendMessage("الرجاء إدخال مفتاح Gemini API أولاً.", "ai");
    return;
  }

  sendBtn.disabled = true;
  explainRecentBtn.disabled = true;

  appendMessage(userQuestion, "user");
  const loadingMsg = appendMessage("جاري قراءة المقطع والتحليل...", "ai");

  try {
    const context = await fetchActiveVideoContext(pauseVideo, secondsBack);

    if (!context.contextText) {
      loadingMsg.textContent = "لا يوجد نص مسجّل في هذا التوقيت من الفيديو.";
      return;
    }

    appendMessage(`تم التقاط السياق عند الدقيقة ${formatTime(context.currentTime)}`, "meta");

    const answer = await askAI({
      apiKey,
      videoTitle: context.videoTitle,
      currentTime: context.currentTime,
      contextText: context.contextText,
      userQuestion,
    });

    loadingMsg.textContent = answer;
  } catch (err) {
    loadingMsg.textContent = `خطأ: ${err.message}`;
  } finally {
    sendBtn.disabled = false;
    explainRecentBtn.disabled = false;
  }
}

toggleSettingsBtn.addEventListener("click", () => {
  settingsPanel.classList.toggle("hidden");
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
  handleQuery({
    userQuestion: question,
    pauseVideo: false,
    secondsBack: 90,
  });
});

questionInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendBtn.click();
  }
});

loadApiKey();
