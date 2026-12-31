import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "cuetutor-api",
		compatibilityDate: "2026-12-29",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint,
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
		env: {
			CUETUTOR_KV: bindings.kv({ id: "ff4bc63048e14cac9c96b1c002e0e401" }),
			DB: bindings.d1({ name: "cuetutor-db" }),
			GEMINI_API_KEY: bindings.secret(),
			TOKEN_SECRET: bindings.secret(),
			LEMON_SQUEEZY_WEBHOOK_SECRET: bindings.secret(),
			ADMIN_API_KEY: bindings.secret(),
			FREE_DAILY_LIMIT: bindings.text<string>("20"),
			IP_DAILY_LIMIT: bindings.text<string>("200"),
			GEMINI_API_BASE: bindings.text<string>("https://generativelanguage.googleapis.com/v1beta"),
			GOOGLE_USERINFO_URL: bindings.text<string>("https://www.googleapis.com/oauth2/v3/userinfo"),
		},
	},
});
