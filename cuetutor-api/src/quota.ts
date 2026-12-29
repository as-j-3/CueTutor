const COUNTER_TTL_SECONDS = 172800; // 48 hours

export function getUtcDateKey(now: Date = new Date()): string {
	return now.toISOString().slice(0, 10);
}

export function getNextUtcMidnightIso(now: Date = new Date()): string {
	const next = new Date(
		Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0),
	);
	return next.toISOString();
}

async function readCounter(kv: KVNamespace, key: string): Promise<number> {
	const raw = await kv.get(key);
	if (raw === null) return 0;
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

async function writeCounter(kv: KVNamespace, key: string, nextValue: number): Promise<number> {
	await kv.put(key, String(nextValue), { expirationTtl: COUNTER_TTL_SECONDS });
	return nextValue;
}

export async function getUsage(
	kv: KVNamespace,
	userId: string,
	dateKey: string = getUtcDateKey(),
): Promise<number> {
	return readCounter(kv, `usage:${userId}:${dateKey}`);
}

export async function incrementUsage(
	kv: KVNamespace,
	userId: string,
	currentUsed: number,
	dateKey: string = getUtcDateKey(),
): Promise<number> {
	return writeCounter(kv, `usage:${userId}:${dateKey}`, currentUsed + 1);
}

export async function getIpUsage(
	kv: KVNamespace,
	ip: string,
	dateKey: string = getUtcDateKey(),
): Promise<number> {
	return readCounter(kv, `ipuse:${ip}:${dateKey}`);
}

export async function incrementIpUsage(
	kv: KVNamespace,
	ip: string,
	currentUsed: number,
	dateKey: string = getUtcDateKey(),
): Promise<number> {
	return writeCounter(kv, `ipuse:${ip}:${dateKey}`, currentUsed + 1);
}

export async function getRegisterCount(
	kv: KVNamespace,
	ip: string,
	dateKey: string = getUtcDateKey(),
): Promise<number> {
	return readCounter(kv, `reg:${ip}:${dateKey}`);
}

export async function incrementRegisterCount(
	kv: KVNamespace,
	ip: string,
	currentCount: number,
	dateKey: string = getUtcDateKey(),
): Promise<number> {
	return writeCounter(kv, `reg:${ip}:${dateKey}`, currentCount + 1);
}
