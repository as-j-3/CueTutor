// رابط الخادم الوسيط المنشور على Cloudflare Workers
export const DEFAULT_API_BASE_URL = "https://cuetutor-api.asmagubran4.workers.dev";

// ضعي هنا Google OAuth 2.0 Client ID (نوع Web Application) بعد إضافته في Google Cloud Console
// مع إضافة رابط إعادة التوجيه المطبوع من chrome.identity.getRedirectURL()
export const GOOGLE_OAUTH_CLIENT_ID =
  "731336756413-5eialgc3u15hnoeq8h64jbd09tq6dr46.apps.googleusercontent.com";

// ضعي هنا رابط صفحة الدفع لباقة CueTutor Pro من Lemon Squeezy
// مثال: "https://yourstore.lemonsqueezy.com/buy/xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
export const LEMON_SQUEEZY_CHECKOUT_URL = "";
