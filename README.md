# CueTutor — Real-Time AI Study Companion for YouTube

> **Stop rewinding. Start understanding.**
> A lightweight, Manifest V3 Chrome Extension that turns YouTube lectures into an interactive, multilingual, moment-by-moment AI tutor right inside Chrome's native Side Panel.

---

## Why This Product Matters

Hundreds of generic Chrome extensions dump a wall of text summarizing an entire 2-hour YouTube video. **Learners don't actually study that way.**

When a student or software engineer gets lost mid-lecture, they need one specific thing: **hit `Alt+Q`, pause the video, and instantly ask *"Wait, what did they just say?"*** — explained clearly in their native language, preserving key English technical terms, and anchored directly to clickable timestamps.

**CueTutor owns that high-intent learning moment.**

---

## Why Acquire CueTutor? (Investment & Product Highlights)

| Pillar | Strategic Advantage |
| :--- | :--- |
| **Massive Underserved TAM** | Built for millions of non-native English STEM students, university learners, and developers watching English YouTube courses — ships with **8 explanation languages** (Arabic MSA, Gulf Arabic, English, Spanish, French, Turkish, Urdu, Hindi) × **3 academic depth levels** (Beginner, University, Advanced / Interview Prep). |
| **Defensible 4-Tier Transcript Engine** | Most hobby extensions broke when YouTube rolled out `429` rate limits and `poToken` (`&pot=`) checks on `/api/timedtext`. CueTutor runs a resilient **4-tier `MAIN`-world extraction pipeline** that captures captions seamlessly with zero fragile backend scraping. |
| **High-Availability Streaming AI Router** | Word-by-word **SSE streaming** (`streamGenerateContent?alt=sse`) with automatic, low-latency failover across **9 Gemini & Gemma models** to absorb quota exhaustion and `503` high-demand spikes. |
| **Zero-Bloat Manifest V3 Ready** | Pure Vanilla JavaScript + ES Modules with **zero build toolchain, zero external runtime dependencies, and strict CSP compliance** (pure DOM Markdown rendering — immune to XSS). |
| **Immediate SaaS Monetization Fit** | Ready to wrap with a lightweight serverless proxy (e.g., Cloudflare Workers + D1/KV) and Stripe / Lemon Squeezy for **Freemium + Student Pro** subscriptions or **BYOK Lifetime** licenses. |

---

## Built-In Features (v1.1.0)

- **Instant `Alt+Q` Pause & Explain**: Opens the Side Panel, pauses playback, grabs the previous 60 seconds of transcript, and streams a clear explanation in real time.
- **Chronological Lecture Map**: Sweeps the full video transcript (including virtual-scrolled panels) and builds a timestamped outline with clickable **`▶ MM:SS`** seek chips.
- **Interactive Quiz Widget (`اختبرني`)**: Generates 3 multiple-choice comprehension questions from the last 5 minutes with instant grading, score tracking, explanations, and timestamp jump links.
- **Practical & Code Example Mode**: Explains the current concept using a real-world analogy or concise technical/code snippet.
- **Persistent Multi-Turn Memory**: Remembers conversation history per `videoId` in `chrome.storage.local` (with automatic session pruning) and seamlessly restores context when switching YouTube tabs.
- **Integrated Study Notebook & 1-Click Export**:
  - Pin any AI explanation or write personal timestamped notes.
  - Export to **Markdown** with clickable YouTube `&t=` deep links (Notion / Obsidian ready).
  - Export to a clean, print-ready **PDF Study Sheet** (`export.html`).
- **8 Output Languages × 3 Explanation Levels**: Easily extensible to full UI i18n (`_locales`) for global Chrome Web Store launches.

---

## Architecture & Turnkey SaaS Monetization Path

```mermaid
flowchart LR
    U[YouTube Learner] -->|Alt+Q / Side Panel| E[CueTutor Extension MV3]
    E -->|MAIN world 4-tier engine| YT[YouTube Transcript Pipeline]
    YT -->|1. Passive fetch/XHR hook| C[Local Session Cache]
    YT -->|2. InnerTube get_transcript| C
    YT -->|3. Virtual-scroll DOM panel| C
    YT -->|4. pot-signed cache & live CC| C
    E -->|Current BYOK Mode| AI[9-Model Gemini/Gemma SSE Router]
    E -.->|Drop-in SaaS Upgrade| W[Cloudflare Workers Auth & Quota Proxy]
    W -.->|Shared videoId cache| KV[(KV / D1 Cache)]
    W -.->|Freemium / Student Pro / BYOK| PAY[Lemon Squeezy / Paddle]
    W -.-> AI
```

### Suggested Revenue Models for the Acquirer
1. **Student Pro Subscription (`$5.99/mo` or `$19/semester`)** — Unlimited instant explanations, full lecture maps, quizzes, and PDF/Notion export behind a cached serverless proxy (dramatically lowering per-user AI cost via shared `videoId` caching).
2. **BYOK Lifetime Deal (`$19` one-time)** — Zero marginal AI cost; power users and developers bring their own Gemini API key to unlock all study modes, notebooks, and exports forever.
3. **White-Label EdTech / Course Platform Licensing** — Bundle CueTutor as an AI tutor companion for coding bootcamps, university LMS portals, or language-learning platforms.

---

## Project Structure

```text
yt-ai-companion/
├── manifest.json     # Manifest V3 config, Alt+Q command, MAIN-world script
├── background.js     # Service worker for Side Panel toggle & keyboard shortcut
├── content.js        # 4-tier transcript engine, video seek & metadata API (v4)
├── aiService.js      # SSE streaming router (9 models), modes, languages, quiz JSON parser
├── sidepanel.html    # RTL-ready modern Side Panel layout (Chat, Modes, Notebook, Settings)
├── sidepanel.css     # Sleek dark emerald UI theme & responsive quiz/note components
├── sidepanel.js      # Session persistence, safe DOM Markdown renderer & export controllers
├── export.html       # Print-optimized academic PDF study sheet
└── export.js         # CSP-safe renderer & YouTube deep-link generator for export.html
```

---

## Quick Start (Test Locally in 60 Seconds)

1. Clone this repository:
   ```bash
   git clone https://github.com/as-j-3/CueTutor.git
   ```
2. Open Chrome and navigate to `chrome://extensions`.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the **`yt-ai-companion/`** folder.
5. Open any YouTube lecture, click the **CueTutor** icon (or press **`Alt+Q`**), enter a Gemini API key in Settings, and test the instant explanation, lecture map, quiz, and PDF export.

> **Security Note**: Zero API keys or secrets are bundled in this repository. All keys are stored locally in `chrome.storage.local` on the user's device.

---

## نبذة للمستثمرين والمشترين (Arabic Executive Summary)

**CueTutor** إضافة متصفح كروم (`Manifest V3`) تحوّل أي محاضرة على يوتيوب إلى **مُعلّم ذكي لحظي داخل اللوحة الجانبية**. على عكس أدوات التلخيص التقليدية المزدحمة، يركز **CueTutor** على لحظة التعلم الحاسمة أثناء المشاهدة: الضغط على **`Alt+Q`** لإيقاف الفيديو مؤقتاً وفهم *"إيش قال المتحدث توه؟"* بلغتك وبمستواك الدراسي مع الحفاظ على المصطلحات التقنية الإنجليزية وتوقيتات تفاعلية قابلة للنقر (`▶ MM:SS`).

**أبرز نقاط القوة الاستثمارية:**
- **ميزة تقنية حقيقية**: محرك استخراج نصوص من **4 طبقات** يتجاوز قيود يوتيوب الحديثة (`429` و`poToken`) التي تُعطّل معظم الإضافات المنافسة.
- **بث لحظي واستقرار عالٍ**: تدفق إجابات كلمة بكلمة (SSE Streaming) مع تبديل تلقائي بين **9 نماذج Gemini وGemma** لتفادي الضغط وتوقف الخدمة.
- **ميزات مذاكرة يدفع مقابلها الطلاب**: خريطة المحاضرة الكاملة، اختبارات تفاعلية (Quiz) بتصحيح فوري، أمثلة عملية وكود، ذاكرة محادثة محفوظة لكل فيديو، ودفتر ملاحظات قابل للتصدير بصيغة **Markdown** و**PDF**.
- **جاهزية للتحول إلى SaaS عالمي**: يدعم 8 لغات شرح و3 مستويات أكاديمية، ببنية Vanilla JS نظيفة بدون تبعيات ثقيلة، وجاهز لربطه بخادم وسيط (مثل Cloudflare Workers) وبوابة دفع (Lemon Squeezy / Paddle).

---

## Interested in Acquiring or Licensing CueTutor?

This project is open to **full acquisition, exclusive licensing, or strategic partnership** inquiries.

- **GitHub**: [@as-j-3](https://github.com/as-j-3)
- **Inquiry**: Open an issue titled `[Acquisition Inquiry]` on [github.com/as-j-3/CueTutor](https://github.com/as-j-3/CueTutor/issues) or reach out via GitHub.
