import "open-sse/index.js";

import {
  getProviderCredentials,
  markAccountUnavailable,
  clearAccountError,
  extractApiKey,
  isValidApiKey,
} from "../services/auth.js";
import { handleAntigravityQuotaError, clearAntigravityStrikes } from "../services/antigravityQuota.js";
import { deriveAffinityKey } from "../services/cacheAffinity.js";
import { getSettings } from "@/lib/localDb";
import { getModelInfo, getComboModels, stripComboPrefix } from "../services/model.js";
import { isStepReady } from "../services/stepReadiness.js";
import { resolveSmartChoice } from "../services/systemoneRouter.js";
import { comboStrategyOf } from "../services/comboStrategy.js";
import { mayCallEncryptedEndpoint } from "../services/encryptedCombo.js";
import { normalizeSmartConfig, scopeSessionToKey } from "open-sse/services/systemoneRouter.js";
import { handleChatCore } from "open-sse/handlers/chatCore.js";
import { StartupWait } from "open-sse/executors/startupWait.js";
import { DEFAULT_HEADROOM_URL } from "@/lib/headroom/detect";
import { getTransform as getPxpipeTransform, getUnavailableReason as getPxpipeUnavailableReason } from "@/lib/pxpipe/loader.js";
import { appendPxpipeEvent } from "@/lib/pxpipe/events.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { classifyClaudeError } from "open-sse/utils/claudeErrors.js";
import { upstreamResponseHeaders } from "open-sse/utils/upstreamHeaders.js";
import { handleComboChat, handleFusionChat, detectRequiredCapabilities } from "open-sse/services/combo.js";
import { rewriteResponseModel } from "open-sse/services/comboResponseModel.js";
import { augmentModelsWithCapacityAdapter, withCapacityAdapterStripping, getActiveAdapterStrategy } from "open-sse/services/capacityAdapter.js";
import { handleBypassRequest } from "open-sse/utils/bypassHandler.js";
import { contentNotSaved, errorToSave } from "open-sse/utils/sealedEndpoint.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { detectFormatByEndpoint } from "open-sse/translator/formats.js";
import * as log from "../utils/logger.js";
import { updateProviderCredentials, checkAndRefreshToken } from "../services/tokenRefresh.js";
import { getProjectIdForConnection } from "open-sse/services/projectId.js";
import { runWithProxyOptions, proxyOptionsFromCredentials } from "open-sse/utils/proxyScope.js";
import { stripModelContextMarker } from "open-sse/utils/modelMarkers.js";
import { pickRegentHeaders } from "open-sse/handlers/chatCore/requestDetail.js";
import { PIPELINE_HEADER, LEGACY_PIPELINE_HEADER, hasKeyAttachments, selectPipelines } from "@/lib/request-pipelines/config.js";
import { runPipelines } from "@/lib/request-pipelines/run.js";
import { getKeyAccessContext, enforceKeyAccess, stripRestrictedKeyFields, filterAdapterModels } from "../services/keyAccess.js";
import { resolveRequestApiKeyId } from "../services/requestKeyId.js";
import { startTrace, runWithTrace, setRequestedModel, traceCombo, beginAttempt, endAttempt, finishTrace } from "@/lib/requestTrace.js";
import { enforceBudget } from "@/sse/services/budget.js";
import { detectClientTool } from "open-sse/utils/clientDetector.js";
import { CLAUDE_COMPACT_HEADER, CLAUDE_COMPACT_TRIGGERS, isValidClaudeCompactModel } from "@/shared/constants/cliTools.js";

function getClaudeCompactModel({ headers, endpoint }, body) {
  const model = headers?.[CLAUDE_COMPACT_HEADER];
  if (!isValidClaudeCompactModel(model)) return null;
  if (!/^\/(?:api\/)?v1\/(?:v1\/)?messages\/?$/.test(endpoint)) return null;
  if (detectClientTool(headers, body) !== "claude") return null;
  if (!CLAUDE_COMPACT_TRIGGERS.includes(headers["x-claude-code-compaction"])) return null;
  const requestClass = headers["x-claude-code-request-class"];
  return requestClass && requestClass !== "compaction" ? null : model.trim();
}

/**
 * Handle chat completion request
 * Supports: OpenAI, Claude, Gemini, OpenAI Responses API formats
 * Format detection and translation handled by translator
 */
export async function handleChat(request, clientRawRequest = null) {
  // Routing trace for the Usage inspector: metadata only, bounded, fail-open.
  let endpoint = null;
  try { endpoint = new URL(request.url).pathname; } catch { /* no url */ }
  const trace = startTrace({ endpoint });
  const response = await runWithTrace(trace, () => handleChatTraced(request, clientRawRequest));
  finishTrace(trace, { status: response?.status, stream: isEventStream(response) });
  return response;
}

function isEventStream(response) {
  try { return (response?.headers?.get?.("content-type") || "").includes("text/event-stream"); } catch { return undefined; }
}

async function handleChatTraced(request, clientRawRequest) {
  let body;
  try {
    body = await request.json();
  } catch {
    log.warn("CHAT", "Invalid JSON body");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body");
  }

  // Build clientRawRequest for logging (if not provided)
  if (!clientRawRequest) {
    const url = new URL(request.url);
    clientRawRequest = {
      endpoint: url.pathname,
      body,
      headers: Object.fromEntries(request.headers.entries())
    };
  }
  const clientModel = body.model;
  // Claude Code marks a 1M-context request as `<model>[1m]`; the marker matches
  // no combo, alias or provider/model pair, so it must not reach resolution.
  // The capability travels in the anthropic-beta header, forwarded as-is.
  const original = stripModelContextMarker(body.model);
  const requested = stripComboPrefix(original.model);
  const compact = getClaudeCompactModel(clientRawRequest, body);
  if (clientRawRequest.headers?.[CLAUDE_COMPACT_HEADER] !== undefined) {
    const headers = { ...clientRawRequest.headers };
    delete headers[CLAUDE_COMPACT_HEADER];
    clientRawRequest = { ...clientRawRequest, headers };
  }
  const { model: rawModelStr, contextMarker } = compact ? stripModelContextMarker(compact) : original;
  const modelStr = stripComboPrefix(rawModelStr);
  body.model = modelStr;
  setRequestedModel(original.model);

  // Request summary is emitted as the unified "▶" line in chatCore (has fmt/thinking/account)

  // Log API key (masked)
  const apiKey = extractApiKey(request);
  if (apiKey) {
    const masked = log.maskKey(apiKey);
    log.debug("AUTH", `API Key: ${masked}`);
  } else {
    log.debug("AUTH", "No API key provided (local mode)");
  }

  // Enforce API key if enabled in settings
  const settings = await getSettings();
  if (settings.requireApiKey) {
    if (!apiKey) {
      log.warn("AUTH", "Missing API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    }
    const valid = await isValidApiKey(apiKey);
    if (!valid) {
      log.warn("AUTH", "Invalid API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
    }
  }

  const apiKeyId = await resolveRequestApiKeyId(apiKey);

  if (!requested || !modelStr) {
    log.warn("CHAT", "Missing model");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
  }

  const keyAccess = await getKeyAccessContext(request);
  for (const target of new Set([requested, modelStr])) {
    const denied = await enforceKeyAccess(keyAccess, target);
    if (denied) return denied;
  }
  body = stripRestrictedKeyFields(keyAccess, body);
  // Spend budget (hard stop): refused before any upstream call; fail-open.
  const overBudget = await enforceBudget(request);
  if (overBudget) return overBudget;

  try {
    // Pipelines attached to the key or the requested combo always run; the header adds one.
    const pipelines = settings.requestPipelines;
    const keyId = hasKeyAttachments(pipelines) ? apiKeyId : null;
    const selected = selectPipelines(pipelines, {
      header: request.headers.get(PIPELINE_HEADER) ?? request.headers.get(LEGACY_PIPELINE_HEADER),
      keyId,
      combo: (await getComboModels(modelStr)) ? modelStr : null,
    });
    body = (await runPipelines(body, selected, { track: true })).body;
  } catch (error) {
    return errorResponse(HTTP_STATUS.BAD_REQUEST, error.message);
  }
  // This is a router control header; keep it out of forwarded provider headers.
  if (clientRawRequest?.headers) {
    clientRawRequest = {
      ...clientRawRequest,
      // Captured before the strip so the request log still shows the pipeline header.
      regentHeaders: pickRegentHeaders(clientRawRequest.headers),
      headers: Object.fromEntries(
        Object.entries(clientRawRequest.headers).filter(([key]) => ![PIPELINE_HEADER, LEGACY_PIPELINE_HEADER].includes(key.toLowerCase()))
      ),
    };
  }

  // Bypass naming/warmup requests before combo rotation to avoid wasting rotation slots
  const userAgent = request?.headers?.get("user-agent") || "";
  const bypassResponse = handleBypassRequest(body, modelStr, userAgent, !!settings.ccFilterNaming);
  if (bypassResponse) return bypassResponse.response || bypassResponse;

  const requiredCapabilities = detectRequiredCapabilities(body);

  // Check if model is a combo (has multiple models with fallback)
  const comboModels = await getComboModels(modelStr);
  if (!comboModels && modelStr !== rawModelStr) {
    return errorResponse(HTTP_STATUS.NOT_FOUND, `No combo named "${modelStr}"`);
  }
  const inEncryptedCombo = await mayCallEncryptedEndpoint(modelStr, { settings, requiredCapabilities, keyAccess });
  const callOptions = { apiKeyId, retrySignal: request.signal, inEncryptedCombo };
  if (comboModels) {
    const comboStrategies = settings.comboStrategies || {};
    const comboStrategy = comboStrategyOf(settings, modelStr);
    const augmentedModels = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter(comboModels, requiredCapabilities, settings), comboModels);
    const adapterAdded = augmentedModels.filter((m) => !comboModels.includes(m));

    traceCombo({ name: modelStr, strategy: comboStrategy, models: comboStrategy === "fusion" ? comboModels : augmentedModels });
    if (comboStrategy === "fusion") {
      log.info("CHAT", `Combo "${modelStr}" with ${comboModels.length} models (strategy: fusion)`);
      const response = await handleFusionChat({
        body,
        signal: request?.signal,
        models: comboModels,
        handleSingleModel: fusionCallHandler(clientRawRequest, request, apiKey, callOptions),
        log,
        comboName: modelStr,
        judgeModel: comboStrategies[modelStr]?.judgeModel,
        tuning: comboStrategies[modelStr]?.fusionTuning,
      });
      return rewriteResponseModel(response, clientModel);
    }

    const comboStickyLimit = settings.comboStickyRoundRobinLimit;
    log.info("CHAT", `Combo "${modelStr}" with ${augmentedModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
    const response = await handleComboChat({
      body,
      signal: request?.signal,
      models: augmentedModels,
      handleSingleModel: withCapacityAdapterStripping(
        (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, callOptions),
        adapterAdded
      ),
      log,
      comboName: modelStr,
      comboStrategy,
      comboStickyLimit,
      ...comboAffinityOptions(comboStrategies[modelStr], comboStrategy, body, request),
      ...comboSmartOptions({ entry: comboStrategies[modelStr], strategy: comboStrategy, body, request, apiKey, comboName: modelStr, inEncryptedCombo }),
    });
    return rewriteResponseModel(response, clientModel);
  }

  // Single model request — may still switch to a capacity-adapter model if the
  // target lacks a capability the request needs (e.g. no vision, request has an image).
  const soloAugmented = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter([modelStr], requiredCapabilities, settings), [modelStr]);
  if (soloAugmented.length > 1) {
    const adapterAdded = soloAugmented.filter((m) => m !== modelStr);
    traceCombo({ name: modelStr, strategy: "capacity-adapter", models: soloAugmented });
    log.info("CHAT", `Capacity adapter for [${[...requiredCapabilities].join(",")}] on "${modelStr}" → trying ${soloAugmented.join(", ")}`);
    return handleComboChat({
      body,
      signal: request?.signal,
      models: soloAugmented,
      handleSingleModel: withCapacityAdapterStripping(
        (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, callOptions),
        adapterAdded
      ),
      log,
      comboName: modelStr,
      comboStrategy: getActiveAdapterStrategy(requiredCapabilities, settings)
    });
  }

  const requestedModel = contextMarker ? `${modelStr.slice(modelStr.indexOf("/") + 1)}[${contextMarker}]` : null;
  return handleSingleModelChat(body, modelStr, clientRawRequest, request, apiKey, { ...callOptions, requestedModel });
}

function fusionCallHandler(clientRawRequest, request, apiKey, callOptions) {
  const { tools, tool_choice, ...bodyWithoutTools } = clientRawRequest.body || {};
  const panelRawRequest = { ...clientRawRequest, body: bodyWithoutTools };
  return (body, modelStr, isPanel, clientSignal, panelRetrySignal) =>
    handleSingleModelChat(body, modelStr, isPanel ? panelRawRequest : clientRawRequest, request, apiKey, {
      ...callOptions,
      clientSignal,
      retrySignal: panelRetrySignal ?? callOptions.retrySignal,
    });
}

async function handleSingleModelChat(body, modelStr, clientRawRequest, request, apiKey, { requestedModel = null, clientSignal = null, ...callOptions }) {
  const { apiKeyId, retrySignal, inEncryptedCombo } = callOptions;
  const modelInfo = await getModelInfo(modelStr);

  // If provider is null, this might be a combo name - check and handle
  if (!modelInfo.provider) {
    const comboModels = await getComboModels(modelStr);
    if (comboModels) {
      const chatSettings = await getSettings();
      const comboStrategies = chatSettings.comboStrategies || {};
      const comboStrategy = comboStrategyOf(chatSettings, modelStr);
      const requiredCapabilities = detectRequiredCapabilities(body);
      // Nested combo (a combo member that is itself a combo): the access decision
      // was made on the outer target; only drop adapter models the key may not call.
      const keyAccess = await getKeyAccessContext(request);
      const augmentedModels = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter(comboModels, requiredCapabilities, chatSettings), comboModels);
      const adapterAdded = augmentedModels.filter((m) => !comboModels.includes(m));

      traceCombo({ name: modelStr, strategy: comboStrategy, models: comboStrategy === "fusion" ? comboModels : augmentedModels });
      if (comboStrategy === "fusion") {
        log.info("CHAT", `Combo "${modelStr}" with ${comboModels.length} models (strategy: fusion)`);
        return handleFusionChat({
          body,
          signal: retrySignal,
          models: comboModels,
          handleSingleModel: fusionCallHandler(clientRawRequest, request, apiKey, callOptions),
          log,
          comboName: modelStr,
          judgeModel: comboStrategies[modelStr]?.judgeModel,
          tuning: comboStrategies[modelStr]?.fusionTuning,
        });
      }

      const comboStickyLimit = chatSettings.comboStickyRoundRobinLimit;
      log.info("CHAT", `Combo "${modelStr}" with ${augmentedModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
      return handleComboChat({
        body,
        signal: retrySignal,
        models: augmentedModels,
        handleSingleModel: withCapacityAdapterStripping(
          (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, callOptions),
          adapterAdded
        ),
        log,
        comboName: modelStr,
        comboStrategy,
        comboStickyLimit,
        ...comboAffinityOptions(comboStrategies[modelStr], comboStrategy, body, request),
        ...comboSmartOptions({ entry: comboStrategies[modelStr], strategy: comboStrategy, body, request, apiKey, comboName: modelStr, inEncryptedCombo }),
      });
    }
    log.warn("CHAT", "Invalid model format", { model: modelStr });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");
  }

  const { provider, model } = modelInfo;

  // Routing shown in the unified "▶" line (client model → provider/model)

  // Extract userAgent from request
  const userAgent = request?.headers?.get("user-agent") || "";

  // Try with available accounts (fallback on errors)
  const excludeConnectionIds = new Set();
  // Opaque digest only; used by the "cache-affinity" account strategy.
  const affinityKey = deriveAffinityKey(body, request?.headers);
  let lastFailure = null;
  const startupWait = new StartupWait();

  while (true) {
    const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, { requestedModel: requestedModel || model, affinityKey });

    // All accounts unavailable
    if (!credentials || credentials.allRateLimited) {
      if (credentials?.allRateLimited) {
        const storedError = credentials.lastError || "Unavailable";
        const { message = storedError, messageToSave = storedError } = lastFailure ?? {};
        const status = HTTP_STATUS.SERVICE_UNAVAILABLE;
        // Every account is cooling down: record the skip so the trace explains the 503.
        endAttempt(beginAttempt({ provider, model }), { status, error: messageToSave, reason: "cooldown", skipped: true });
        log.warn("CHAT", `[${provider}/${model}] ${messageToSave} (${credentials.retryAfterHuman})`);
        return unavailableResponse(status, `[${provider}/${model}] ${message}`, credentials.retryAfter, credentials.retryAfterHuman, lastFailure?.headers);
      }
      if (excludeConnectionIds.size === 0) {
        log.warn("AUTH", `No active credentials for provider: ${provider}`);
        return errorResponse(HTTP_STATUS.NOT_FOUND, `No active credentials for provider: ${provider}`);
      }
      log.warn("CHAT", "No more accounts available", { provider });
      return errorResponse(lastFailure?.status || HTTP_STATUS.SERVICE_UNAVAILABLE, lastFailure?.message || "All accounts unavailable", lastFailure?.headers);
    }

    // Account selection shown in the unified "▶" line (acc:...)
    const refreshedCredentials = await checkAndRefreshToken(provider, { ...credentials, inEncryptedCombo });

    // Ensure real project ID is available for providers that need it (P0 fix: cold miss)
    if ((provider === "antigravity" || provider === "gemini-cli") && !refreshedCredentials.projectId) {
      const pid = await runWithProxyOptions(proxyOptionsFromCredentials(refreshedCredentials), () =>
        getProjectIdForConnection(credentials.connectionId, refreshedCredentials.accessToken, provider));
      if (pid) {
        refreshedCredentials.projectId = pid;
        // Persist to DB in background so subsequent requests have it immediately
        updateProviderCredentials(credentials.connectionId, { projectId: pid }).catch(() => { });
      }
    }
    if (retrySignal?.aborted) return errorResponse(HTTP_STATUS.CLIENT_CLOSED_REQUEST, "Request aborted");

    // Use shared chatCore
    const chatSettings = await getSettings();
    const { active, presets } = chatSettings.customPromptConfig || {};
    const promptPreset = chatSettings.customPromptEnabled && presets?.find(p => p.name === active);
    const providerThinking = (chatSettings.providerThinking || {})[provider] || null;
    const traceAttempt = beginAttempt({ provider, model, connectionId: credentials.connectionId, connectionLabel: credentials.connectionName, requestedModel: modelStr, contentNotSaved: contentNotSaved(refreshedCredentials) });
    const result = await handleChatCore({
      traceAttempt,
      body: { ...body, model: `${provider}/${model}` },
      modelInfo: { provider, model },
      credentials: refreshedCredentials,
      log,
      clientRawRequest,
      connectionId: credentials.connectionId,
      userAgent,
      apiKey,
      apiKeyId,
      ccFilterNaming: !!chatSettings.ccFilterNaming,
      rtkEnabled: !!chatSettings.rtkEnabled,
      headroomEnabled: !!chatSettings.headroomEnabled,
      headroomUrl: chatSettings.headroomUrl || DEFAULT_HEADROOM_URL,
      headroomCompressUserMessages: !!chatSettings.headroomCompressUserMessages,
      headroomTimeoutMs: chatSettings.headroomTimeoutMs,
      cavemanEnabled: !!chatSettings.cavemanEnabled,
      cavemanLevel: chatSettings.cavemanLevel || "full",
      ponytailEnabled: !!chatSettings.ponytailEnabled,
      ponytailLevel: chatSettings.ponytailLevel || "full",
      customPromptEnabled: !!chatSettings.customPromptEnabled,
      customPrompt: promptPreset?.system ?? chatSettings.customPrompt ?? "",
      customPromptPairs: promptPreset?.pairs,
      pxpipeEnabled: !!chatSettings.pxpipeEnabled,
      pxpipeMinChars: chatSettings.pxpipeMinChars,
      pxpipeTimeoutMs: chatSettings.pxpipeTimeoutMs,
      // Lazily warms the in-process module on first use; null when not installed (fail-open)
      pxpipeTransform: chatSettings.pxpipeEnabled ? await getPxpipeTransform() : null,
      pxpipeUnavailableReason: chatSettings.pxpipeEnabled ? getPxpipeUnavailableReason() : null,
      onPxpipeEvent: appendPxpipeEvent,
      providerThinking,
      // Per-provider user overrides (custom headers / connect timeout) from settings
      providerOverrides: (chatSettings.providerOverrides || {})[provider] || null,
      clientSignal,
      retrySignal,
      startupWait,
      // Detect source format by endpoint + body
      sourceFormatOverride: request?.url ? detectFormatByEndpoint(new URL(request.url).pathname, body) : null,
      onCredentialsRefreshed: async (newCreds) => {
        await updateProviderCredentials(credentials.connectionId, {
          ...newCreds,
          existingProviderSpecificData: credentials.providerSpecificData,
          testStatus: "active"
        });
      },
      onRequestSuccess: async () => {
        await clearAccountError(credentials.connectionId, credentials, model);
        // "Consecutive" strikes: a success clears the breaker for this pair.
        clearAntigravityStrikes(credentials.connectionId, model);
      }
    });

    if (result.success) {
      endAttempt(traceAttempt, { status: result.response?.status ?? 200 });
      return result.response;
    }

    const claudeError = provider === "claude"
      ? classifyClaudeError(result.status, result.error, result.response?.headers)
      : null;
    if (claudeError?.requestScoped) return result.response;

    // Antigravity 409/429: refresh live quota to get exact resetAt before locking
    let quotaResetMs = null;
    let resetsAtMs = result.resetsAtMs || claudeError?.resetsAtMs;
    if (provider === "antigravity" && (result.status === 409 || result.status === 429)) {
      quotaResetMs = await handleAntigravityQuotaError(
        credentials.connectionId, result.status, model,
        refreshedCredentials.accessToken, credentials.providerSpecificData
      );
      if (quotaResetMs) resetsAtMs = quotaResetMs;
    }

    // Exhausted Antigravity model is blocked only in RAM cache until upstream resetAt.
    // Do not persist a modelLock_* for this path.
    const shouldFallback = provider === "antigravity" && quotaResetMs
      ? true
      : (await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model, { resetsAtMs, credentials: refreshedCredentials })).shouldFallback;

    endAttempt(traceAttempt, { status: result.status ?? result.response?.status, error: result.error, fallback: shouldFallback ? "account" : null });
    if (shouldFallback && !retrySignal?.aborted) {
      log.warn("FALLBACK", `⇄ ACC:${credentials.connectionName} UNAVAILABLE (${result.status}) → NEXT ACCOUNT`);
      excludeConnectionIds.add(credentials.connectionId);
      lastFailure = {
        status: result.status,
        headers: upstreamResponseHeaders(result.response?.headers),
        message: result.error,
        messageToSave: errorToSave(refreshedCredentials, result.error),
      };
      continue;
    }

    return result.response;
  }
}

/**
 * Per-combo "Per chat" / "after a fallback" options for handleComboChat.
 * stickAfterFallback defaults on for per-chat (warm cache) and off for in-order
 * (go back to the top step), and can be set per combo in comboStrategies.
 */
function comboAffinityOptions(entry, strategy, body, request) {
  const stick = typeof entry?.stickAfterFallback === "boolean" ? entry.stickAfterFallback : strategy === "per-chat";
  const needsKey = strategy === "per-chat" || (stick && strategy === "fallback");
  return {
    affinityKey: needsKey ? deriveAffinityKey(body, request?.headers) : null,
    stickAfterFallback: stick,
    isStepReady,
  };
}

/**
 * "Smart" combo options for handleComboChat: a System One router model ranks the steps
 * for each request, and a conversation keeps its chosen step (warm prompt cache) unless
 * the router is confident the task changed. Conversations are tracked per API key.
 * Without a router model the steps are tried in order.
 */
export function comboSmartOptions({ entry, strategy, body, request, apiKey, comboName, inEncryptedCombo }) {
  if (strategy !== "smart") return {};
  const cfg = normalizeSmartConfig(entry);
  if (!cfg.routerModel) log.warn("COMBO", `Smart combo "${comboName}" has no router model; trying steps in order`);
  return {
    sessionId: scopeSessionToKey(deriveAffinityKey(body, request?.headers), apiKey),
    smartPolicy: cfg.policy,
    sessionSticky: cfg.policy !== "per-turn",
    confidenceThreshold: cfg.threshold,
    resolveSmartChoice: cfg.routerModel
      ? (b, m) => resolveSmartChoice({ body: b, models: m, routerModel: cfg.routerModel, log, apiKey, comboName, inEncryptedCombo })
      : null,
  };
}
