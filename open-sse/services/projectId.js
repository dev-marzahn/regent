/**
 * Project ID Service - Fetch and cache real Project IDs from Google Cloud Code API
 *
 *
 * Instead of generating random project IDs (e.g. "useful-spark-a1b2c"),
 * this service fetches the real Project ID bound to the authenticated user's account.
 * This significantly reduces the risk of being flagged by Google's anti-abuse systems.
 */

import {
    CLOUD_CODE_API,
    LOAD_CODE_ASSIST_HEADERS,
    ANTIGRAVITY_LOAD_CODE_ASSIST_HEADERS,
    LOAD_CODE_ASSIST_METADATA,
    ANTIGRAVITY_ONBOARD_ATTEMPTS,
    ANTIGRAVITY_ONBOARD_POLL_MS,
    ANTIGRAVITY_ONBOARD_TIMEOUT_MS,
} from "../config/appConstants.js";
import { isTransientOnboardStatus } from "./onboardRetry.js";

// ─── Cache ────────────────────────────────────────────────────────────────────
// connectionId -> { projectId: string, fetchedAt: number }
const projectIdCache = new Map();

/** How long a cached project ID is considered fresh (1 hour). */
const CACHE_TTL_MS = 60 * 60 * 1000;
const discoveryBackoff = new Map();
const DISCOVERY_BACKOFF_MS = 5 * 60 * 1000;

// ─── Pending-fetch deduplication ─────────────────────────────────────────────
const pendingFetches = new Map();

/** Abort and evict a pending fetch that has been running longer than this (2 min). */
const PENDING_TTL_MS = 2 * 60 * 1000;

function removeExpiredEntries() {
    const now = Date.now();
    for (const [id, entry] of projectIdCache) {
        if (now - entry.fetchedAt >= CACHE_TTL_MS) projectIdCache.delete(id);
    }
    for (const [id, until] of discoveryBackoff) {
        if (until <= now) discoveryBackoff.delete(id);
    }
}

function forgetPendingFetch(connectionId, controller) {
    if (pendingFetches.get(connectionId)?.controller === controller) pendingFetches.delete(connectionId);
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Get the Project ID for a connection, with caching.
 * Returns null on failure (callers should fall back to random generation).
 *
 * @param {string} connectionId - The connection identifier for cache keying
 * @param {string} accessToken  - Valid OAuth access token
 * @returns {Promise<string|null>} Real project ID or null
 */
export async function getProjectIdForConnection(connectionId, accessToken, provider = "gemini-cli") {
    if (!connectionId || !accessToken) return null;

    // Return cached value if still fresh
    const cached = projectIdCache.get(connectionId);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
        return cached.projectId;
    }
    if ((discoveryBackoff.get(connectionId) || 0) > Date.now()) return null;

    // Deduplicate concurrent fetches for the same connection
    if (pendingFetches.has(connectionId)) {
        return pendingFetches.get(connectionId).promise;
    }

    // Each fetch gets its own AbortController so it can be canceled via removeConnection()
    const controller = new AbortController();
    removeExpiredEntries();
    const stuckFetchTimer = setTimeout(() => {
        controller.abort();
        forgetPendingFetch(connectionId, controller);
    }, PENDING_TTL_MS);
    stuckFetchTimer.unref();

    const promise = (async () => {
        try {
            const projectId = await fetchProjectId(accessToken, controller.signal, provider);
            if (projectId) {
                projectIdCache.set(connectionId, {projectId, fetchedAt: Date.now()});
                discoveryBackoff.delete(connectionId);
                return projectId;
            }
            discoveryBackoff.set(connectionId, Date.now() + DISCOVERY_BACKOFF_MS);
            console.warn("[ProjectId] could not fetch projectId for connection", connectionId.slice(0, 8));
            return null;
        } catch (error) {
            console.warn(`[ProjectId] Error fetching project ID: ${error.message}`);
            return null;
        } finally {
            clearTimeout(stuckFetchTimer);
            forgetPendingFetch(connectionId, controller);
        }
    })();

    pendingFetches.set(connectionId, {promise, controller});
    return promise;
}

/**
 * Invalidate the cached project ID for a connection.
 * Call this when a connection's credentials are fully revoked or refreshed.
 */
export function invalidateProjectId(connectionId) {
    projectIdCache.delete(connectionId);
    discoveryBackoff.delete(connectionId);
}

/**
 * Fully remove a connection: abort any in-flight fetch and delete its cached project ID.
 * Wire this into your connection close / disconnect lifecycle events to prevent memory leaks.
 *
 * @param {string} connectionId
 */
export function removeConnection(connectionId) {
    if (!connectionId) return;
    projectIdCache.delete(connectionId);
    discoveryBackoff.delete(connectionId);
    const pending = pendingFetches.get(connectionId);
    if (pending) {
        try { pending.controller.abort(); } catch (_) { /* ignore */ }
        pendingFetches.delete(connectionId);
    }
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Fetch project ID via loadCodeAssist endpoint.
 * Falls back to onboardUser when loadCodeAssist returns no project.
 *
 * @param {string}      accessToken
 * @param {AbortSignal} signal
 * @returns {Promise<string|null>}
 */
async function fetchProjectId(accessToken, signal, provider) {
    const endpoints = CLOUD_CODE_API[provider] || CLOUD_CODE_API["gemini-cli"];
    const headers = provider === "antigravity" ? ANTIGRAVITY_LOAD_CODE_ASSIST_HEADERS : LOAD_CODE_ASSIST_HEADERS;

    // Determine the tier to use for onboarding
    let tierID = "legacy-tier";
    try {
        const response = await fetch(endpoints.loadCodeAssist, {
            method: "POST",
            headers: { ...headers, "Authorization": `Bearer ${accessToken}` },
            body: JSON.stringify({ metadata: LOAD_CODE_ASSIST_METADATA }),
            signal
        });

        if (!response.ok) {
            const errorText = await response.text().catch(() => "");
            console.warn(`[ProjectId] loadCodeAssist HTTP ${response.status} ${errorText.slice(0, 200)} — trying onboarding`);
        } else {
            const data = await response.json();
            const projectId = extractProjectId(data);
            if (projectId) return projectId;

            if (Array.isArray(data.allowedTiers)) {
                for (const tier of data.allowedTiers) {
                    if (tier && typeof tier === "object" && tier.isDefault === true) {
                        if (tier.id && typeof tier.id === "string" && tier.id.trim()) {
                            tierID = tier.id.trim();
                            break;
                        }
                    }
                }
            }
        }
    } catch (error) {
        if (signal?.aborted) throw error;
        console.warn(`[ProjectId] loadCodeAssist failed: ${error.message} — trying onboarding`);
    }

    return onboardUser(accessToken, tierID, signal, endpoints, provider);
}

/**
 * Fetch project ID via onboardUser endpoint (polls until done).
 *
 * @param {string}      accessToken
 * @param {string}      tierID
 * @param {AbortSignal} externalSignal  – propagated from the connection's AbortController
 * @returns {Promise<string|null>}
 */
async function onboardUser(accessToken, tierID, externalSignal, endpoints, provider) {
    console.log(`[ProjectId] Onboarding user with tier: ${tierID}`);

    const reqBody = { tier_id: tierID, metadata: LOAD_CODE_ASSIST_METADATA };
    const headers = provider === "antigravity" ? ANTIGRAVITY_LOAD_CODE_ASSIST_HEADERS : LOAD_CODE_ASSIST_HEADERS;
    const MAX_ATTEMPTS = Number(process.env.ONBOARD_MAX_ATTEMPTS) || ANTIGRAVITY_ONBOARD_ATTEMPTS;
    const BASE_RETRY_DELAY_MS = Number(process.env.ONBOARD_RETRY_DELAY_MS) || ANTIGRAVITY_ONBOARD_POLL_MS;
    const ATTEMPT_TIMEOUT_MS = Number(process.env.ONBOARD_TIMEOUT_MS) || ANTIGRAVITY_ONBOARD_TIMEOUT_MS;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        // Bail out immediately if the connection was removed
        if (externalSignal?.aborted) return null;

        // Per-attempt timeout controller; forwards external abort as well
        const localCtrl = new AbortController();
        const timeoutId = setTimeout(() => localCtrl.abort(), ATTEMPT_TIMEOUT_MS);
        const forwardAbort = () => localCtrl.abort();
        externalSignal?.addEventListener("abort", forwardAbort);

        try {
            const response = await fetch(endpoints.onboardUser, {
                method: "POST",
                headers: { ...headers, "Authorization": `Bearer ${accessToken}` },
                body: JSON.stringify(reqBody),
                signal: localCtrl.signal
            });

            clearTimeout(timeoutId);

            if (!response.ok) {
                const errorText = await response.text().catch(() => "");
                if (!isTransientOnboardStatus(response.status)) {
                    console.warn(`[ProjectId] onboardUser HTTP ${response.status}: ${errorText.slice(0, 200)} — not retrying`);
                    return null;
                }
                throw new Error(`onboardUser HTTP ${response.status}: ${errorText.slice(0, 200)}`);
            }

            const data = await response.json();

            if (data.done === true) {
                const projectId = extractProjectIdFromOnboard(data);
                if (projectId) {
                    console.log(`[ProjectId] Successfully onboarded, project ID: ${projectId}`);
                    return projectId;
                }
                throw new Error("onboardUser done but no project_id in response");
            }

            // Server not done yet – wait and retry with jitter
            const jitter = Math.floor(Math.random() * 5000);
            console.log(`[ProjectId] Onboard attempt ${attempt}/${MAX_ATTEMPTS}: not done yet, waiting...`);
            await new Promise(resolve => setTimeout(resolve, BASE_RETRY_DELAY_MS + jitter));

        } catch (error) {
            clearTimeout(timeoutId);
            if (error.name === "AbortError") {
                console.warn(`[ProjectId] onboardUser attempt ${attempt} aborted (timeout or connection removed)`);
                if (externalSignal?.aborted) return null;   // connection gone – stop retrying
                if (attempt < MAX_ATTEMPTS) {
                    await new Promise(resolve => setTimeout(resolve, BASE_RETRY_DELAY_MS));
                }
                continue;
            }
            if (attempt === MAX_ATTEMPTS) {
                console.warn(`[ProjectId] onboardUser failed after ${MAX_ATTEMPTS} attempts: ${error.message}`);
                return null;
            }
            // Wait with jitter before retrying
            const jitter = Math.floor(Math.random() * 5000);
            console.warn(`[ProjectId] onboardUser attempt ${attempt} failed: ${error.message}, retrying...`);
            await new Promise(resolve => setTimeout(resolve, BASE_RETRY_DELAY_MS + jitter));
        } finally {
            clearTimeout(timeoutId);
            externalSignal?.removeEventListener("abort", forwardAbort);
        }
    }

    return null;
}

/**
 * Extract project ID from loadCodeAssist response.
 */
function extractProjectId(data) {
    if (!data) return null;

    if (typeof data.cloudaicompanionProject === "string") {
        const id = data.cloudaicompanionProject.trim();
        if (id) return id;
    }

    if (data.cloudaicompanionProject && typeof data.cloudaicompanionProject === "object") {
        const id = data.cloudaicompanionProject.id;
        if (typeof id === "string" && id.trim()) return id.trim();
    }

    return null;
}

/**
 * Extract project ID from onboardUser response.
 */
function extractProjectIdFromOnboard(data) {
    if (!data?.response) return null;

    const project = data.response.cloudaicompanionProject;

    if (typeof project === "string") {
        const id = project.trim();
        if (id) return id;
    }

    if (project && typeof project === "object") {
        const id = project.id;
        if (typeof id === "string" && id.trim()) return id.trim();
    }

    return null;
}
