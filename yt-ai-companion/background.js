// تفعيل فتح اللوحة الجانبية مباشرة عند الضغط على أيقونة الإضافة
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => {});

// الاستماع لاختصار لوحة المفاتيح (Alt+Q) لإيقاف الفيديو وشرح آخر دقيقة
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "explain-recent") return;

  if (tab?.id) {
    try {
      await chrome.sidePanel.open({ tabId: tab.id });
    } catch {
      // تجاهل في حال عدم دعم فتح اللوحة في التبويب الحالي
    }
  }

  try {
    await chrome.storage.local.set({ pendingQuickExplainAt: Date.now() });
  } catch {
    // تجاهل أخطاء التخزين المؤقت
  }

  chrome.runtime.sendMessage({ action: "TRIGGER_EXPLAIN_RECENT" }).catch(() => {});
});
