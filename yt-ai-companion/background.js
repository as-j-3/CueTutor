// تفعيل فتح اللوحة الجانبية مباشرة عند الضغط على أيقونة الإضافة
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => {});
