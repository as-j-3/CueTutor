export interface UserRecord {
	id: string;
	google_sub: string | null;
	email: string | null;
	name: string | null;
	picture: string | null;
	plan: "free" | "pro";
	subscription_status: string;
	ls_customer_id: string | null;
	ls_subscription_id: string | null;
	current_period_end: string | null;
	created_at: string;
	updated_at: string;
}

export interface AdminStats {
	totalUsers: number;
	googleUsers: number;
	proUsers: number;
	requestsToday: number;
	requestsTotal: number;
}

const SCHEMA_STATEMENTS = [
	`CREATE TABLE IF NOT EXISTS users (
		id TEXT PRIMARY KEY,
		google_sub TEXT UNIQUE,
		email TEXT,
		name TEXT,
		picture TEXT,
		plan TEXT NOT NULL DEFAULT 'free',
		subscription_status TEXT NOT NULL DEFAULT 'none',
		ls_customer_id TEXT,
		ls_subscription_id TEXT,
		current_period_end TEXT,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)`,
	`CREATE INDEX IF NOT EXISTS idx_users_ls_sub ON users(ls_subscription_id)`,
	`CREATE TABLE IF NOT EXISTS usage_events (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		user_id TEXT NOT NULL,
		mode TEXT NOT NULL,
		video_id TEXT,
		model TEXT,
		cached INTEGER NOT NULL DEFAULT 0,
		created_at TEXT NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS idx_usage_events_user_date ON usage_events(user_id, created_at)`,
];

export async function ensureSchema(db: D1Database): Promise<void> {
	await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
}

export function isProActive(user: UserRecord | null): boolean {
	if (!user) return false;
	if (user.plan !== "pro") return false;
	return user.subscription_status !== "expired";
}

export async function getUserById(db: D1Database, userId: string): Promise<UserRecord | null> {
	return db.prepare("SELECT * FROM users WHERE id = ? LIMIT 1").bind(userId).first<UserRecord>();
}

export async function upsertAnonymousUser(db: D1Database, userId: string): Promise<UserRecord> {
	const now = new Date().toISOString();
	await db
		.prepare(
			`INSERT INTO users (id, plan, subscription_status, created_at, updated_at)
			 VALUES (?, 'free', 'none', ?, ?)
			 ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at`,
		)
		.bind(userId, now, now)
		.run();

	const row = await getUserById(db, userId);
	if (!row) {
		throw new Error("Failed to persist user record.");
	}
	return row;
}

export async function upsertGoogleUser(
	db: D1Database,
	profile: {
		googleSub: string;
		email: string;
		name: string;
		picture: string;
	},
): Promise<UserRecord> {
	const now = new Date().toISOString();
	const normalizedEmail = profile.email.trim().toLowerCase();

	// 1. التحقق من وجود حساب مسبق بنفس google_sub
	const bySub = await db
		.prepare("SELECT * FROM users WHERE google_sub = ? LIMIT 1")
		.bind(profile.googleSub)
		.first<UserRecord>();

	if (bySub) {
		await db
			.prepare(
				`UPDATE users
				 SET email = ?, name = ?, picture = ?, updated_at = ?
				 WHERE id = ?`,
			)
			.bind(normalizedEmail, profile.name, profile.picture, now, bySub.id)
			.run();
		return (await getUserById(db, bySub.id)) ?? bySub;
	}

	// 2. التحقق إن كان هناك اشتراك مسبق مربوط بنفس البريد قبل تسجيل الدخول بـ Google
	const byEmail = await db
		.prepare("SELECT * FROM users WHERE lower(email) = ? LIMIT 1")
		.bind(normalizedEmail)
		.first<UserRecord>();

	if (byEmail) {
		await db
			.prepare(
				`UPDATE users
				 SET google_sub = ?, email = ?, name = ?, picture = ?, updated_at = ?
				 WHERE id = ?`,
			)
			.bind(profile.googleSub, normalizedEmail, profile.name, profile.picture, now, byEmail.id)
			.run();
		return (await getUserById(db, byEmail.id)) ?? byEmail;
	}

	// 3. إنشاء حساب جديد مربوط بـ Google
	const newId = `g_${profile.googleSub}`;
	await db
		.prepare(
			`INSERT INTO users (id, google_sub, email, name, picture, plan, subscription_status, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, 'free', 'none', ?, ?)`,
		)
		.bind(newId, profile.googleSub, normalizedEmail, profile.name, profile.picture, now, now)
		.run();

	const created = await getUserById(db, newId);
	if (!created) {
		throw new Error("Failed to create Google user.");
	}
	return created;
}

export async function updateSubscription(
	db: D1Database,
	params: {
		userId?: string;
		email?: string;
		plan: "free" | "pro";
		subscriptionStatus: string;
		customerId?: string;
		subscriptionId?: string;
		currentPeriodEnd?: string | null;
	},
): Promise<UserRecord | null> {
	const now = new Date().toISOString();
	const normalizedEmail = params.email ? params.email.trim().toLowerCase() : null;

	let existing: UserRecord | null = null;
	if (params.userId) {
		existing = await getUserById(db, params.userId);
	}
	if (!existing && params.subscriptionId) {
		existing = await db
			.prepare("SELECT * FROM users WHERE ls_subscription_id = ? LIMIT 1")
			.bind(params.subscriptionId)
			.first<UserRecord>();
	}
	if (!existing && normalizedEmail) {
		existing = await db
			.prepare("SELECT * FROM users WHERE lower(email) = ? LIMIT 1")
			.bind(normalizedEmail)
			.first<UserRecord>();
	}

	if (existing) {
		await db
			.prepare(
				`UPDATE users
				 SET plan = ?,
				     subscription_status = ?,
				     email = COALESCE(email, ?),
				     ls_customer_id = COALESCE(?, ls_customer_id),
				     ls_subscription_id = COALESCE(?, ls_subscription_id),
				     current_period_end = COALESCE(?, current_period_end),
				     updated_at = ?
				 WHERE id = ?`,
			)
			.bind(
				params.plan,
				params.subscriptionStatus,
				normalizedEmail,
				params.customerId ?? null,
				params.subscriptionId ?? null,
				params.currentPeriodEnd ?? null,
				now,
				existing.id,
			)
			.run();
		return getUserById(db, existing.id);
	}

	// إذا دفع المستخدم قبل فتح الإضافة، ننشئ سجلاً محفوظاً بالبريد ليرتبط تلقائياً عند دخوله بحساب Google
	if (normalizedEmail) {
		const id = `e_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
		await db
			.prepare(
				`INSERT INTO users (id, email, plan, subscription_status, ls_customer_id, ls_subscription_id, current_period_end, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				id,
				normalizedEmail,
				params.plan,
				params.subscriptionStatus,
				params.customerId ?? null,
				params.subscriptionId ?? null,
				params.currentPeriodEnd ?? null,
				now,
				now,
			)
			.run();
		return getUserById(db, id);
	}

	return null;
}

export async function recordUsageEvent(
	db: D1Database,
	event: {
		userId: string;
		mode: string;
		videoId?: string;
		model: string;
		cached: boolean;
	},
): Promise<void> {
	const now = new Date().toISOString();
	await db
		.prepare(
			`INSERT INTO usage_events (user_id, mode, video_id, model, cached, created_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			event.userId,
			event.mode,
			event.videoId ?? null,
			event.model,
			event.cached ? 1 : 0,
			now,
		)
		.run();
}

export async function getAdminStats(db: D1Database, utcDateKey: string): Promise<AdminStats> {
	const todayPrefix = `${utcDateKey}%`;
	const [totalRow, googleRow, proRow, reqTodayRow, reqTotalRow] = await Promise.all([
		db.prepare("SELECT COUNT(*) AS c FROM users").first<{ c: number }>(),
		db.prepare("SELECT COUNT(*) AS c FROM users WHERE google_sub IS NOT NULL").first<{ c: number }>(),
		db
			.prepare(
				"SELECT COUNT(*) AS c FROM users WHERE plan = 'pro' AND subscription_status != 'expired'",
			)
			.first<{ c: number }>(),
		db
			.prepare("SELECT COUNT(*) AS c FROM usage_events WHERE created_at LIKE ?")
			.bind(todayPrefix)
			.first<{ c: number }>(),
		db.prepare("SELECT COUNT(*) AS c FROM usage_events").first<{ c: number }>(),
	]);

	return {
		totalUsers: Number(totalRow?.c || 0),
		googleUsers: Number(googleRow?.c || 0),
		proUsers: Number(proRow?.c || 0),
		requestsToday: Number(reqTodayRow?.c || 0),
		requestsTotal: Number(reqTotalRow?.c || 0),
	};
}
