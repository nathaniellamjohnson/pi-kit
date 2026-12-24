/**
 * Free-tier discovery, health tracking, capability-tiered routing, and fast switching.
 *
 * Strictly additive on top of Pi's default flow:
 * - Never overwrites defaultProvider/defaultModel or hides paid models from /model.
 * - /probe [provider | --all | --sync-scope] tests available models and caches health.
 * - /switch (and Alt+M) opens a health- & quality-sorted model switcher across all models.
 * - Registers an opt-in virtual model `router/free` that routes by capability tier
 *   (high -> strongest, medium -> strong/mid, low/off -> fast non-tiny), filters by
 *   session context fit, and automatically fails over on 429 / 402 / billing / quota errors.
 * - /pool [reset] inspects or clears cached health (e.g. after upgrading to a paid plan).
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ModelRoute, ModelRouteRequest } from "@earendil-works/pi-coding-agent";

type HealthStatus = "ok" | "rate_limited" | "timeout" | "not_allowed" | "billing" | "error";
type QualityTier = "strong" | "mid" | "fast" | "tiny";
type RouteMode = "quality" | "balanced" | "fast";

interface ModelHealth {
	status: HealthStatus;
	latencyMs?: number;
	checkedAt: number;
	cooldownUntil?: number;
	lastError?: string;
}

interface PoolCache {
	version: 1;
	updatedAt: number;
	models: Record<string, ModelHealth>;
}

interface ModelQuality {
	score: number;
	tier: QualityTier;
	icon: "★" | "◆" | "⚡" | "·";
}

const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
const CACHE_PATH = path.join(AGENT_DIR, "free-pool.json");
const SETTINGS_PATH = path.join(AGENT_DIR, "settings.json");

const RATE_LIMIT_COOLDOWN_MS = 90_000;
const ERROR_COOLDOWN_MS = 30_000;
const PROBE_TIMEOUT_MS = 12_000;
const PROBE_CONCURRENCY = 4;

function modelKey(provider: string, id: string): string {
	return `${provider}/${id}`;
}

function formatContext(ctxWindow: number | undefined): string {
	if (!ctxWindow || ctxWindow <= 0) return "-";
	if (ctxWindow >= 1_000_000) {
		const m = ctxWindow / 1_000_000;
		return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1)}M`;
	}
	return `${Math.round(ctxWindow / 1000)}K`;
}

function getModelQuality(model: Model<Api>): ModelQuality {
	const id = `${model.provider}/${model.id}`.toLowerCase();
	let score = 50;
	let tier: QualityTier = "fast";

	// 1. Explicitly demote specialty, safety-classifier, and tiny models so they
	//    never outrank real coding models.
	if (
		id.includes("safeguard") ||
		id.includes("robotics") ||
		id.includes("moderation") ||
		id.includes("toolcall") ||
		/\bguard\b/.test(id)
	) {
		return { score: 12, tier: "tiny", icon: "·" };
	}
	if (/(?:^|[-/_])(1\.7b|3b|7b|8b|9b|12b|14b|20b)(?:$|[-/:])/.test(id)) {
		return { score: 22, tier: "tiny", icon: "·" };
	}

	// 2. Frontier / Strong models
	if (id.includes("claude-opus") || id.includes("gpt-5.6-sol") || id.includes("gpt-5.4") || id.includes("gpt-5.3")) {
		score = 98;
		tier = "strong";
	} else if (id.includes("gemini-4-hydrogen")) {
		score = 96;
		tier = "strong";
	} else if (
		id.includes("gemini-4-neon") ||
		id.includes("gemini-4-carbon") ||
		id.includes("gemini-helium") ||
		id.includes("gemini-pro-latest") ||
		id.includes("gemini-3.1-pro") ||
		id.includes("claude-sonnet") ||
		id.includes("gpt-5") ||
		/\bo[34](?:$|[-/:])/.test(id)
	) {
		score = 93;
		tier = "strong";
	} else if (
		id.includes("deepseek-v4-pro") ||
		id.includes("deepseek-r1") ||
		id.includes("qwen3-coder-480b") ||
		id.includes("qwen3.8-2.4t") ||
		id.includes("nemotron-3-ultra") ||
		id.includes("glm-5.4") ||
		id.includes("glm-5.3") ||
		id.includes("intellect-4") ||
		id.includes("kimi-k3") ||
		id.includes("mistral-large")
	) {
		score = 86;
		tier = "strong";
	} else if (id.includes("openrouter/auto-code")) {
		score = 84;
		tier = "strong";
	} else if (id.includes("openrouter/auto")) {
		score = 80;
		tier = "strong";
	}
	// 3. Solid Mid-tier models
	else if (
		id.includes("gemini-3.8-flash") ||
		id.includes("gemini-3.7-flash") ||
		id.includes("gemini-3.6-flash") ||
		id.includes("gemini-3.5-flash") ||
		id.includes("gemini-3-flash") ||
		id.includes("gemini-flash-latest")
	) {
		score = 76;
		tier = "mid";
	} else if (id.includes("gpt-oss-120b")) {
		score = 74;
		tier = "mid";
	} else if (
		id.includes("nemotron-3.5-super") ||
		id.includes("deepseek-v4-flash") ||
		id.includes("deepseek-v3") ||
		id.includes("codestral") ||
		id.includes("claude-haiku") ||
		id.includes("mistral-medium")
	) {
		score = 72;
		tier = "mid";
	} else if (id.includes("flint")) {
		score = 68;
		tier = "mid";
	} else if (
		id.includes("qwen3.8-27b") ||
		id.includes("qwen3-32b") ||
		id.includes("gemma-4-31b") ||
		id.includes("gemma-4-26b")
	) {
		score = 64;
		tier = "mid";
	}
	// 4. Fast / Lite models
	else if (id.includes("flash-lite")) {
		score = 52;
		tier = "fast";
	} else if (id.includes("nemotron-3.5-lightning") || id.includes("nemotron-3-nano") || id.includes("openrouter/free")) {
		score = 46;
		tier = "fast";
	} else if (id.includes("mini") || id.includes("nano") || id.includes("lite") || id.includes("flash")) {
		score = 45;
		tier = "fast";
	}

	// Small tie-breaking bonuses for large context & reasoning support.
	if ((model.contextWindow ?? 0) >= 500_000) score += 3;
	if (model.reasoning) score += 2;

	const icon = tier === "strong" ? "★" : tier === "mid" ? "◆" : tier === "fast" ? "⚡" : "·";
	return { score, tier, icon };
}

function loadCache(): PoolCache {
	try {
		const raw = fs.readFileSync(CACHE_PATH, "utf8");
		const parsed = JSON.parse(raw) as PoolCache;
		if (parsed && parsed.version === 1 && typeof parsed.models === "object") {
			// Re-classify any legacy "error" entries when finer statuses are added.
			for (const entry of Object.values(parsed.models)) {
				if (entry.status === "error" && entry.lastError) {
					entry.status = classifyError(entry.lastError);
				}
			}
			return parsed;
		}
	} catch {
		// Cache doesn't exist yet or is invalid.
	}
	return { version: 1, updatedAt: 0, models: {} };
}

function saveCache(cache: PoolCache): void {
	cache.updatedAt = Date.now();
	fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
	fs.writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 2) + "\n", "utf8");
}

function classifyError(errorMessage: string | undefined): HealthStatus {
	const msg = (errorMessage ?? "").toLowerCase();
	if (
		msg.includes("probe timeout") ||
		msg.includes("aborted") ||
		msg.includes("timed out") ||
		msg.includes("timeout")
	) {
		return "timeout";
	}
	if (
		/\b402\b/.test(msg) ||
		msg.includes("billing") ||
		msg.includes("credit") ||
		msg.includes("insufficient") ||
		msg.includes("payment") ||
		msg.includes("spend limit") ||
		msg.includes("quota exceeded") ||
		msg.includes("exceeded your current quota") ||
		msg.includes("balance") ||
		msg.includes("upgrade") ||
		msg.includes("paid plan") ||
		msg.includes("subscription")
	) {
		return "billing";
	}
	if (
		/\b403\b/.test(msg) ||
		/\b404\b/.test(msg) ||
		msg.includes("not available in your") ||
		msg.includes("no longer available") ||
		msg.includes("not supported by any provider") ||
		msg.includes("not allowed") ||
		msg.includes("permission denied") ||
		msg.includes("access denied") ||
		msg.includes("unauthorized") ||
		msg.includes("forbidden")
	) {
		return "not_allowed";
	}
	if (
		/\b429\b/.test(msg) ||
		/\b503\b/.test(msg) ||
		/\b529\b/.test(msg) ||
		msg.includes("rate limit") ||
		msg.includes("rate_limit") ||
		msg.includes("too many requests") ||
		msg.includes("overloaded") ||
		msg.includes("high demand") ||
		msg.includes("temporarily unavailable") ||
		msg.includes("requests per minute") ||
		msg.includes("tokens per minute")
	) {
		return "rate_limited";
	}
	return "error";
}

function isLikelyFree(model: Model<Api>): boolean {
	if (model.id.includes(":free") || model.id.toLowerCase().includes("-free")) return true;
	const cost = (model as { cost?: { input?: number; output?: number } }).cost;
	if (cost && cost.input === 0 && cost.output === 0) return true;
	return false;
}

function isKnownPaid(model: Model<Api>): boolean {
	if (isLikelyFree(model)) return false;
	const cost = (model as { cost?: { input?: number; output?: number } }).cost;
	return Boolean(cost && ((cost.input ?? 0) > 0 || (cost.output ?? 0) > 0));
}

function isCoolingDown(health: ModelHealth | undefined, now: number): boolean {
	return Boolean(health?.cooldownUntil && health.cooldownUntil > now);
}

function remainingCooldownSec(health: ModelHealth | undefined, now: number): number {
	if (!health?.cooldownUntil || health.cooldownUntil <= now) return 0;
	return Math.ceil((health.cooldownUntil - now) / 1000);
}

function getPhysicalModels(ctx: ExtensionContext): Model<Api>[] {
	return ctx.modelRegistry.getAvailable().filter((m) => m.provider !== "router");
}

function healthBucket(model: Model<Api>, cache: PoolCache, now: number): number {
	const h = cache.models[modelKey(model.provider, model.id)];
	if (!h) return isKnownPaid(model) ? 4 : 3;
	if (h.status === "ok" && !isCoolingDown(h, now)) return 0;
	if (h.status === "rate_limited" && !isCoolingDown(h, now)) return 1;
	if (h.status === "timeout") return 2;
	if (isCoolingDown(h, now)) return 5;
	if (h.status === "error") return 6;
	if (h.status === "not_allowed") return 7;
	return 8; // billing
}

function rankModels(models: Model<Api>[], cache: PoolCache, mode: RouteMode = "quality"): Model<Api>[] {
	const now = Date.now();
	return [...models].sort((a, b) => {
		const ha = healthBucket(a, cache, now);
		const hb = healthBucket(b, cache, now);
		if (ha !== hb) return ha - hb;

		const qa = getModelQuality(a);
		const qb = getModelQuality(b);
		const la = cache.models[modelKey(a.provider, a.id)]?.latencyMs ?? 99_999;
		const lb = cache.models[modelKey(b.provider, b.id)]?.latencyMs ?? 99_999;

		if (mode === "fast") {
			// Avoid tiny/specialty models unless nothing else is available; among non-tiny, fastest first.
			const aTiny = qa.tier === "tiny" ? 1 : 0;
			const bTiny = qb.tier === "tiny" ? 1 : 0;
			if (aTiny !== bTiny) return aTiny - bTiny;
			if (la !== lb) return la - lb;
			if (qa.score !== qb.score) return qb.score - qa.score;
		} else if (mode === "balanced") {
			// Prefer strong & mid models first, ordered by quality then latency; avoid tiny models.
			const band = (t: QualityTier) => (t === "strong" ? 0 : t === "mid" ? 1 : t === "fast" ? 2 : 3);
			const ba = band(qa.tier);
			const bb = band(qb.tier);
			if (ba !== bb) return ba - bb;
			if (qa.score !== qb.score) return qb.score - qa.score;
			if (la !== lb) return la - lb;
		} else {
			// Quality-first (strongest models like gemini-4-hydrogen at the top, latency breaks ties).
			if (qa.score !== qb.score) return qb.score - qa.score;
			if (la !== lb) return la - lb;
		}

		return modelKey(a.provider, a.id).localeCompare(modelKey(b.provider, b.id));
	});
}

function routeModeForThinking(level: string | undefined, reason: string): RouteMode {
	if (reason === "direct") return "fast";
	if (level === "high" || level === "xhigh" || level === "max") return "quality";
	if (level === "low" || level === "off" || level === "minimal") return "fast";
	return "balanced";
}

function fitsContext(model: Model<Api>, requiredTokens: number): boolean {
	if (requiredTokens <= 0) return true;
	return (model.contextWindow ?? 0) >= requiredTokens;
}

async function probeModel(model: Model<Api>, ctx: ExtensionContext): Promise<ModelHealth> {
	const started = Date.now();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(new Error("Probe timeout")), PROBE_TIMEOUT_MS);
	try {
		const stream = ctx.modelRegistry.streamSimple(
			model,
			{
				messages: [{ role: "user", content: "Reply with ok", timestamp: started }],
			},
			{ maxTokens: 16, signal: controller.signal },
		);
		const result = await stream.result();
		const latencyMs = Date.now() - started;
		if (result.stopReason === "error" || result.stopReason === "aborted") {
			const errMsg = result.errorMessage || result.stopReason;
			const status = classifyError(errMsg);
			return {
				status,
				checkedAt: Date.now(),
				cooldownUntil:
					status === "rate_limited"
						? Date.now() + RATE_LIMIT_COOLDOWN_MS
						: status === "error" || status === "timeout"
							? Date.now() + ERROR_COOLDOWN_MS
							: undefined,
				lastError: errMsg.slice(0, 160),
			};
		}
		return {
			status: "ok",
			latencyMs,
			checkedAt: Date.now(),
		};
	} catch (err) {
		const errMsg = err instanceof Error ? err.message : String(err);
		const status = classifyError(errMsg);
		return {
			status,
			checkedAt: Date.now(),
			cooldownUntil:
				status === "rate_limited"
					? Date.now() + RATE_LIMIT_COOLDOWN_MS
					: status === "error" || status === "timeout"
						? Date.now() + ERROR_COOLDOWN_MS
						: undefined,
			lastError: errMsg.slice(0, 160),
		};
	} finally {
		clearTimeout(timer);
	}
}

function syncEnabledModelsToSettings(workingKeys: string[]): void {
	let settings: Record<string, unknown> = {};
	try {
		settings = JSON.parse(fs.readFileSync(SETTINGS_PATH, "utf8")) as Record<string, unknown>;
	} catch {
		// Start fresh if unreadable.
	}
	settings.enabledModels = ["router/free", ...workingKeys];
	fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2) + "\n", "utf8");
}

export default function (pi: ExtensionAPI) {
	const cache = loadCache();

	// Passive health learning from normal Pi turns (never interferes with default flow).
	pi.on("message_end", async (event) => {
		const msg = event.message as {
			role?: string;
			provider?: string;
			model?: string;
			stopReason?: string;
			errorMessage?: string;
		};
		if (msg?.role !== "assistant" || !msg.provider || !msg.model || msg.provider === "router") return;
		const key = modelKey(msg.provider, msg.model);
		const now = Date.now();
		if (msg.stopReason === "stop" || msg.stopReason === "toolUse" || msg.stopReason === "length") {
			const prev = cache.models[key];
			cache.models[key] = {
				status: "ok",
				latencyMs: prev?.latencyMs,
				checkedAt: now,
			};
			saveCache(cache);
		} else if (msg.stopReason === "error" && msg.errorMessage) {
			const status = classifyError(msg.errorMessage);
			cache.models[key] = {
				status,
				checkedAt: now,
				cooldownUntil:
					status === "rate_limited"
						? now + RATE_LIMIT_COOLDOWN_MS
						: status === "error" || status === "timeout"
							? now + ERROR_COOLDOWN_MS
							: undefined,
				lastError: msg.errorMessage.slice(0, 160),
			};
			saveCache(cache);
		}
	});

	// Opt-in virtual model: select `router/free` whenever you want capability-tiered auto-failover.
	pi.registerVirtualModel({
		provider: "router",
		id: "free",
		name: "Free Pool (Tiered Auto-Failover)",
		thinkingLevels: ["off", "low", "medium", "high"],
		route(request: ModelRouteRequest, ctx: ExtensionContext): ModelRoute {
			const available = getPhysicalModels(ctx);
			if (available.length === 0) {
				throw new Error("No authenticated models available. Run /login first.");
			}

			const now = Date.now();
			const mode = routeModeForThinking(request.thinkingLevel, request.reason);
			const usedTokens = ctx.getContextUsage()?.tokens ?? 0;
			const requiredCtx = usedTokens > 0 ? Math.ceil(usedTokens * 1.15) : 0;

			// Record failure on retry and route around the failed model.
			let excludeKey: string | undefined;
			if (request.reason === "retry" && request.failed) {
				const failedModel = request.failed.model;
				excludeKey = modelKey(failedModel.provider, failedModel.id);
				const status = classifyError(request.failed.message.errorMessage);
				cache.models[excludeKey] = {
					status,
					checkedAt: now,
					cooldownUntil:
						status === "rate_limited"
							? now + RATE_LIMIT_COOLDOWN_MS
							: status === "error" || status === "timeout"
								? now + ERROR_COOLDOWN_MS
								: undefined,
					lastError: (request.failed.message.errorMessage ?? "request failed").slice(0, 160),
				};
				saveCache(cache);
			}

			// Stay sticky on tool continuations to preserve prompt cache.
			if (request.reason === "continuation" && request.previous) {
				return {
					model: request.previous.model,
					thinkingLevel: request.previous.thinkingLevel ?? request.thinkingLevel,
				};
			}

			// Stay sticky on previous model if it's healthy, fits context, and isn't mismatched with requested tier.
			if (request.reason === "user" && request.previous) {
				const prev = request.previous.model;
				const prevKey = modelKey(prev.provider, prev.id);
				const prevHealth = cache.models[prevKey];
				const prevQuality = getModelQuality(prev);
				const stillAvailable = available.some((m) => modelKey(m.provider, m.id) === prevKey);
				const tierMatches =
					mode === "quality"
						? prevQuality.tier === "strong"
						: mode === "balanced"
							? prevQuality.tier === "strong" || prevQuality.tier === "mid"
							: prevQuality.tier !== "tiny";

				if (
					stillAvailable &&
					prevKey !== excludeKey &&
					prevHealth?.status === "ok" &&
					!isCoolingDown(prevHealth, now) &&
					fitsContext(prev, requiredCtx) &&
					tierMatches
				) {
					return {
						model: prev,
						thinkingLevel: request.thinkingLevel,
					};
				}
			}

			const pool = available.filter((m) => modelKey(m.provider, m.id) !== excludeKey);
			// Prefer models that fit current session context without forcing compaction.
			const contextFitting = requiredCtx > 0 ? pool.filter((m) => fitsContext(m, requiredCtx)) : pool;
			const hasHealthyFit = contextFitting.some((m) => healthBucket(m, cache, now) <= 1);
			const candidates = hasHealthyFit ? contextFitting : pool;

			const ranked = rankModels(candidates, cache, mode);
			const chosen = ranked[0] ?? available[0];
			return { model: chosen, thinkingLevel: request.thinkingLevel };
		},
	});

	// Fast health- & quality-sorted model switcher (works with all models: free, paid, or router/free).
	async function openSwitcher(ctx: ExtensionContext): Promise<void> {
		Object.assign(cache, loadCache());
		const now = Date.now();
		const physical = rankModels(getPhysicalModels(ctx), cache, "quality");
		const routerModel = ctx.modelRegistry.find("router", "free");

		const entries: Array<{ label: string; model: Model<Api> }> = [];
		if (routerModel) {
			const okCount = physical.filter((m) => cache.models[modelKey(m.provider, m.id)]?.status === "ok").length;
			entries.push({
				label: `⚡ router/free  (tiered auto-failover · ${okCount} verified · high=★ med=★/◆ low=⚡)`,
				model: routerModel,
			});
		}

		for (const m of physical) {
			const key = modelKey(m.provider, m.id);
			const h = cache.models[key];
			const q = getModelQuality(m);
			const ctxStr = formatContext(m.contextWindow).padStart(4);
			const active = ctx.model && ctx.model.provider === m.provider && ctx.model.id === m.id ? " *" : "";
			let badge = isKnownPaid(m) ? "$ paid (unprobed)" : "○ unprobed";
			if (h?.status === "ok") {
				badge = h.latencyMs != null ? `✓ ${q.icon} ${h.latencyMs}ms` : `✓ ${q.icon} ok`;
			} else if (h?.status === "rate_limited") {
				const left = remainingCooldownSec(h, now);
				badge = left > 0 ? `⏳ ${q.icon} 429 (${left}s)` : `⏳ ${q.icon} 429 (ready)`;
			} else if (h?.status === "timeout") {
				badge = `⏱ ${q.icon} timeout`;
			} else if (h?.status === "not_allowed") {
				badge = "⊘ not allowed";
			} else if (h?.status === "billing") {
				badge = "$ billing/quota";
			} else if (h?.status === "error") {
				badge = "✗ error";
			}
			entries.push({
				label: `${badge.padEnd(19)} ${ctxStr}  ${key}${active}`,
				model: m,
			});
		}

		if (entries.length === 0) {
			ctx.ui.notify("No available models. Run /login first.", "warning");
			return;
		}

		const picked = await ctx.ui.select(
			"Switch model (verified strongest first · ★ strong  ◆ mid  ⚡ fast  · tiny)",
			entries.map((e) => e.label),
		);
		if (!picked) return;

		const match = entries.find((e) => e.label === picked);
		if (!match) return;

		const ok = await pi.setModel(match.model);
		if (ok) {
			ctx.ui.notify(`Switched to ${modelKey(match.model.provider, match.model.id)}`, "info");
		} else {
			ctx.ui.notify(`Could not switch to ${modelKey(match.model.provider, match.model.id)}`, "error");
		}
	}

	pi.registerCommand("switch", {
		description: "Fast health- & quality-sorted model switcher (Alt+M)",
		handler: async (_args, ctx) => {
			await openSwitcher(ctx);
		},
	});

	pi.registerShortcut("alt+m", {
		description: "Open health- & quality-sorted model switcher",
		handler: async (ctx) => {
			await openSwitcher(ctx);
		},
	});

	// /probe [provider] [--all] [--sync-scope]
	pi.registerCommand("probe", {
		description: "Probe logged-in models to discover which ones work (usage: /probe [provider] [--all] [--sync-scope])",
		handler: async (args, ctx) => {
			const tokens = (args ?? "").trim().split(/\s+/).filter(Boolean);
			const probeAll = tokens.includes("--all");
			const syncScope = tokens.includes("--sync-scope");
			const providerFilter = tokens.find((t) => !t.startsWith("--"));

			let candidates = getPhysicalModels(ctx);
			if (providerFilter) {
				candidates = candidates.filter((m) => m.provider === providerFilter);
			}

			// Avoid probing hundreds of paid OpenRouter models unless --all is passed.
			if (!probeAll) {
				candidates = candidates.filter((m) => {
					if (m.provider === "openrouter") return isLikelyFree(m);
					return true;
				});
			}

			if (candidates.length === 0) {
				ctx.ui.notify(
					providerFilter
						? `No candidate models found for provider "${providerFilter}". Try /probe ${providerFilter} --all.`
						: "No candidate models found. Run /login first.",
					"warning",
				);
				return;
			}

			ctx.ui.notify(`Probing ${candidates.length} models (concurrency ${PROBE_CONCURRENCY})...`, "info");

			let completed = 0;
			let okCount = 0;
			let billingCount = 0;
			let notAllowedCount = 0;
			let rateLimitedCount = 0;
			let timeoutCount = 0;
			let errorCount = 0;

			let cursor = 0;
			const workers = Array.from({ length: Math.min(PROBE_CONCURRENCY, candidates.length) }, async () => {
				while (cursor < candidates.length) {
					const idx = cursor++;
					const model = candidates[idx];
					const health = await probeModel(model, ctx);
					cache.models[modelKey(model.provider, model.id)] = health;
					completed++;
					if (health.status === "ok") okCount++;
					else if (health.status === "billing") billingCount++;
					else if (health.status === "not_allowed") notAllowedCount++;
					else if (health.status === "rate_limited") rateLimitedCount++;
					else if (health.status === "timeout") timeoutCount++;
					else errorCount++;

					ctx.ui.setStatus("free-pool", `probe ${completed}/${candidates.length} (✓${okCount})`);
				}
			});

			await Promise.all(workers);
			saveCache(cache);
			ctx.ui.setStatus("free-pool", undefined);

			const workingKeys = rankModels(getPhysicalModels(ctx), cache, "quality")
				.filter((m) => cache.models[modelKey(m.provider, m.id)]?.status === "ok")
				.map((m) => modelKey(m.provider, m.id));

			const summary = `✓${okCount} ok · ⏳${rateLimitedCount} 429 · ⏱${timeoutCount} timeout · ⊘${notAllowedCount} not allowed · $${billingCount} billing · ✗${errorCount} err`;
			if (syncScope && workingKeys.length > 0) {
				syncEnabledModelsToSettings(workingKeys);
				ctx.ui.notify(
					`Probe done: ${summary}. Synced ${workingKeys.length} models to enabledModels (run /reload).`,
					"info",
				);
			} else {
				const top = workingKeys.slice(0, 3).join(", ") || "none";
				ctx.ui.notify(
					`Probe done: ${summary}. Top ranked: ${top}. Use /switch (Alt+M) or router/free.`,
					okCount > 0 ? "info" : "warning",
				);
			}
		},
	});

	// /pool [reset]
	pi.registerCommand("pool", {
		description: "Show cached model health summary, or '/pool reset' to clear cache",
		handler: async (args, ctx) => {
			if ((args ?? "").trim() === "reset") {
				cache.models = {};
				saveCache(cache);
				ctx.ui.notify("Cleared free-pool health cache.", "info");
				return;
			}
			Object.assign(cache, loadCache());
			const all = getPhysicalModels(ctx);
			const entries = Object.entries(cache.models);
			if (entries.length === 0) {
				ctx.ui.notify("No probed models yet. Run /probe to discover what works.", "info");
				return;
			}
			const counts: Record<HealthStatus, number> = {
				ok: 0,
				rate_limited: 0,
				timeout: 0,
				not_allowed: 0,
				billing: 0,
				error: 0,
			};
			for (const [, h] of entries) counts[h.status]++;
			const unprobed = all.filter((m) => !cache.models[modelKey(m.provider, m.id)]).length;
			ctx.ui.notify(
				`Pool (${entries.length} probed, ${unprobed} unprobed): ✓${counts.ok} ok · ⏳${counts.rate_limited} 429 · ⏱${counts.timeout} timeout · ⊘${counts.not_allowed} not allowed · $${counts.billing} billing · ✗${counts.error} err`,
				"info",
			);
		},
	});
}
