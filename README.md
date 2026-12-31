# CueTutor — Real-Time AI Study Companion for YouTube

**CueTutor** is a lightweight, Manifest V3 Chrome Extension that transforms YouTube lectures and technical videos into an interactive, multilingual, moment-by-moment learning experience inside Chrome's native Side Panel.

Instead of generating generic summaries detached from what you are watching, CueTutor focuses on active comprehension: press **`Alt+Q`** at any moment to pause playback and receive a clear, structured explanation of the preceding minute — preserving essential English technical terms and linking directly to clickable timestamps.

---

## Key Features (v1.1.0)

- **Instant Segment Explanation (`Alt+Q` / اشرح آخر دقيقة)**: Opens the Side Panel, pauses playback, captures the previous 60 seconds of transcript, and streams a concise, level-appropriate explanation in real time.
- **Chronological Lecture Map**: Reads the full video transcript (including virtual-scrolled panels) and builds a structured outline with clickable **`▶ MM:SS`** video-seek chips.
- **Interactive Comprehension Quiz (`اختبرني`)**: Generates 3 multiple-choice questions from the last 5 minutes with instant grading, score tracking, explanations, and timestamp jump links.
- **Practical & Code Examples**: Clarifies the active concept with a real-world analogy or concise technical/code snippet.
- **Persistent Multi-Turn Memory**: Maintains conversation context per `videoId` in `chrome.storage.local` (with automatic session pruning) and restores history when switching YouTube tabs.
- **Integrated Study Notebook & Export**:
  - Save any AI explanation or write personal timestamped notes.
  - Export to **Markdown** with clickable YouTube `&t=` deep links (compatible with Notion and Obsidian).
  - Export to a clean, print-ready **PDF Study Sheet** (`export.html`).
- **Multilingual Explanations & Academic Depth**:
  - **8 Output Languages**: Arabic (MSA), Arabic (Gulf), English, Spanish, French, Turkish, Urdu, and Hindi.
  - **3 Study Levels**: Beginner, University, and Advanced / Interview Prep.

---

## Technical Highlights

| Component | Implementation |
| :--- | :--- |
| **4-Tier Transcript Engine (`content.js`)** | Runs in the `MAIN` world with zero fragile external scraping: passive `fetch`/`XHR` response capture, InnerTube `get_transcript`, virtual-scroll DOM transcript panel reader, and `pot`-signed player cache + live caption buffer. Designed to stay resilient against YouTube `429` rate limits and `poToken` restrictions. |
| **9-Model Streaming Router (`aiService.js`)** | Word-by-word **SSE streaming** (`streamGenerateContent?alt=sse`) with automatic failover across 9 Gemini and Gemma models to handle quota limits and `503` high-demand spikes smoothly. |
| **Zero-Dependency Manifest V3** | Pure Vanilla JavaScript and ES Modules with no build step, strict CSP compliance, and pure DOM Markdown rendering (no unsafe `innerHTML` for dynamic text). |
| **Local-First Privacy** | API keys, video chat sessions, and notes remain exclusively in `chrome.storage.local` on the user's browser. |

---

## Architecture

```mermaid
flowchart LR
    U[YouTube Learner] -->|Alt+Q / Side Panel| E[CueTutor Extension MV3]
    E -->|MAIN world 4-tier engine| YT[YouTube Transcript Pipeline]
    YT -->|1. Passive fetch/XHR hook| C[Local Session Cache]
    YT -->|2. InnerTube get_transcript| C
    YT -->|3. Virtual-scroll DOM panel| C
    YT -->|4. pot-signed cache & live CC| C
    E -->|SSE streaming request| AI[9-Model Gemini/Gemma Router]
    AI -->|Formatted response + timestamps| E
    E -->|Save & export| N[Local Notebook / Markdown / PDF]
```

---

## Project Structure

```text
yt-ai-companion/
├── manifest.json     # Manifest V3 config, Alt+Q command, MAIN-world script
├── background.js     # Service worker for Side Panel toggle & keyboard shortcut
├── content.js        # 4-tier transcript engine, video seek & metadata API (v4)
├── aiService.js      # SSE streaming router (9 models), modes, languages, quiz JSON parser
├── sidepanel.html    # RTL-ready modern Side Panel layout (Chat, Modes, Notebook, Settings)
├── sidepanel.css     # Dark emerald UI theme & responsive quiz/note components
├── sidepanel.js      # Session persistence, safe DOM Markdown renderer & export controllers
├── export.html       # Print-optimized academic PDF study sheet
└── export.js         # CSP-safe renderer & YouTube deep-link generator for export.html
```

---

## Backend (`cuetutor-api`)

CueTutor includes a Cloudflare Worker proxy (`cuetutor-api/`) so end users can start studying immediately without entering a Gemini API key:

- **Architecture**: `Chrome Extension → Cloudflare Worker (cuetutor-api) → Gemini / Gemma SSE Streaming API`
- **Authentication**: Supports zero-friction anonymous installation tokens (`POST /v1/auth/register`) and **Google Sign-In** (`POST /v1/auth/google`), signed with HMAC-SHA256 (`TOKEN_SECRET`).
- **Permanent D1 Database (`DB`)**: Stores persistent user profiles, Google links, subscription status (`free` / `pro`), and `usage_events`, with an admin analytics endpoint (`GET /v1/admin/stats` protected by `X-Admin-Key`).
- **Subscriptions & Webhooks**: Built-in Lemon Squeezy webhook handler (`POST /v1/billing/webhook`) with constant-time HMAC-SHA256 verification (`X-Signature`) that activates unlimited Pro access automatically on purchase and downgrades on expiry.
- **KV Storage (`CUETUTOR_KV`)**: Tracks per-user and per-IP daily quotas (default: 20 free requests/day) and caches full lecture maps (`mode: "map"`) for 7 days so repeated requests return instantly without consuming quota or upstream tokens.
- **Optional BYOK**: Users who prefer using their own Gemini API key can toggle **«استخدام مفتاحي الخاص (متقدم)»** in the extension settings at any time.

### Local Development

```bash
cd cuetutor-api
npm install
cp .dev.vars.example .dev.vars
# Put your GEMINI_API_KEY and a random 64-hex TOKEN_SECRET in .dev.vars
npm run dev
```

### Deploy to Cloudflare

```bash
cd cuetutor-api
npx cf auth login
npx cf deploy --secrets-file .dev.vars
```

After deployment, update `DEFAULT_API_BASE_URL` in `yt-ai-companion/config.js` with your deployed `https://cuetutor-api.<subdomain>.workers.dev` URL and reload the extension in `chrome://extensions`.

---

## Quick Start

1. Clone this repository:
   ```bash
   git clone https://github.com/as-j-3/CueTutor.git
   ```
2. Open Chrome and navigate to `chrome://extensions`.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the **`yt-ai-companion/`** folder.
5. Open any YouTube video, click the **CueTutor** icon (or press **`Alt+Q`**), add your Gemini API key in Settings, and start studying.

> **Security Note**: No API keys or secrets are included in this repository. All credentials are stored locally in `chrome.storage.local` on the user's device.

---

## نبذة عن المشروع

**CueTutor** إضافة متصفح كروم (`Manifest V3`) تحوّل فيديوهات ومحاضرات يوتيوب إلى تجربة تعلم تفاعلية لحظية داخل اللوحة الجانبية. بالضغط على **`Alt+Q`** أو زر **«اشرح آخر دقيقة»**، يتوقف الفيديو مؤقتاً ليقدّم لك المساعد شرحاً واضحاً ومباشراً للمقطع الحالي باللغة والمستوى الدراسي الذي تختاره، مع الحفاظ على المصطلحات التقنية الإنجليزية وإضافة توقيتات تفاعلية قابلة للنقر (`▶ MM:SS`).

**أبرز المميزات:**
- **محرك استخراج نصوص من 4 طبقات** يتجاوز قيود يوتيوب الحديثة (`429` و`poToken`) بثبات عالٍ.
- **بث لحظي واستقرار** عبر تدفق الإجابات كلمة بكلمة (SSE Streaming) مع تبديل تلقائي بين **9 نماذج Gemini وGemma**.
- **أدوات مذاكرة متكاملة**: خريطة المحاضرة الكاملة، اختبارات تفاعلية (Quiz) بتصحيح فوري، أمثلة عملية وكود، ذاكرة محادثة محفوظة لكل فيديو، ودفتر ملاحظات قابل للتصدير بصيغة **Markdown** و**PDF**.
- **دعم متعدد اللغات**: 8 لغات شرح × 3 مستويات أكاديمية، ببنية Vanilla JS نظيفة بدون تبعيات خارجية.
