"use client";

import { useState } from "react";
import { Button, Field, Input, ProviderLogo, Segmented, Select } from "@/ui";
import {
  ANTHROPIC_COMPATIBLE_PREFIX,
  OPENAI_COMPATIBLE_PREFIX,
} from "@/shared/constants/providers";
import { useEndpointCheck } from "@/shared/hooks/useEndpointCheck";
import { PUBLIC_KEY_HINT, PUBLIC_KEY_LABEL } from "@/shared/hooks/usePublicKey";
import { getProviderIconSrc } from "@/shared/utils/providerIcon";
import type { ProviderNode } from "@/shared/utils/providerNode";
import { saveProviderNode } from "@/shared/utils/saveProviderNode";
import { STARTUP_WAIT_HINT, startupWaitOptions } from "@/shared/utils/startupWait";
import { useNotificationStore } from "@/store/notificationStore";

export type Flavor = "openai" | "anthropic";

interface Template {
  id: string;
  flavor: Flavor;
  name: string;
  icon: string | null;
  hint: string;
}

export const TEMPLATES: Template[] = [
  {
    id: "__new-openai",
    flavor: "openai",
    name: "OpenAI-compatible",
    icon: getProviderIconSrc(OPENAI_COMPATIBLE_PREFIX),
    hint: "Chat Completions or Responses API",
  },
  {
    id: "__new-anthropic",
    flavor: "anthropic",
    name: "Anthropic-compatible",
    icon: getProviderIconSrc(ANTHROPIC_COMPATIBLE_PREFIX),
    hint: "Messages API",
  },
];

const slug = (s: string) =>
  s
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);

/** Inline "create custom endpoint" form shown in the detail pane. */
export function CustomEndpointForm({
  flavor,
  onCreated,
}: {
  flavor: Flavor;
  onCreated: (node: ProviderNode) => void;
}) {
  const isOpenAI = flavor === "openai";
  const t = TEMPLATES.find((x) => x.flavor === flavor)!;
  const notify = useNotificationStore() as unknown as {
    success: (m: string) => void;
    error: (m: string) => void;
  };
  const [name, setName] = useState("");
  const [prefix, setPrefix] = useState("");
  const [prefixTouched, setPrefixTouched] = useState(false);
  const [baseUrl, setBaseUrl] = useState("");
  const [apiType, setApiType] = useState<"chat" | "responses">("chat");
  const [startupWaitSeconds, setStartupWaitSeconds] = useState(0);
  const [apiKey, setApiKey] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const { publicKey, check, clear, isChecking, result: checkResult } = useEndpointCheck();
  const isBusy = isCreating || isChecking;
  const forgetAnthropicCheck = () => {
    if (!isOpenAI) clear();
  };

  const effectivePrefix = prefixTouched ? prefix : slug(name);
  const type = isOpenAI ? "openai-compatible" : "anthropic-compatible";
  const canSubmit = name.trim() && effectivePrefix && baseUrl.trim();

  const test = () =>
    check({
      type,
      baseUrl: baseUrl.trim(),
      apiKey,
      apiType: isOpenAI ? apiType : undefined,
    });

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || publicKey.refuse()) return;
    setIsCreating(true);
    try {
      const saved = await saveProviderNode({
        name: name.trim(),
        prefix: effectivePrefix,
        baseUrl: baseUrl.trim(),
        type,
        startupWaitSeconds,
        encryptionPublicKey: publicKey.key,
        ...(isOpenAI ? { apiType } : {}),
      });
      if ("keyProblem" in saved) return publicKey.showProblem(saved.keyProblem);
      if ("error" in saved) return notify.error(saved.error);
      if (apiKey.trim()) {
        const keyRes = await fetch("/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: saved.node.id,
            authType: "apikey",
            name: "Default",
            apiKey: apiKey.trim(),
          }),
        });
        if (!keyRes.ok)
          notify.error(
            "Endpoint created, but the API key couldn't be saved — add it from the endpoint's page",
          );
      }
      notify.success(`${saved.node.name} created`);
      onCreated(saved.node);
    } catch (err) {
      notify.error((err as Error).message);
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl px-6 py-8 lg:px-8">
      <div className="flex items-start gap-4">
        <ProviderLogo src={t.icon} name={t.name} size="tile" />
        <div>
          <h1 className="font-display text-3xl tracking-tight">New {t.name} endpoint</h1>
          <p className="mt-1 text-text-muted">
            Route to any server that speaks the {isOpenAI ? "OpenAI" : "Anthropic Messages"} API,
            such as a self-hosted model, a proxy or another gateway.
          </p>
        </div>
      </div>
      <form className="mt-8 space-y-5" onSubmit={create}>
        <Field label="Name">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={isOpenAI ? "My vLLM box" : "Corp Claude proxy"}
            required
          />
        </Field>
        <Field
          label="Model prefix"
          hint={
            <>
              Models are addressed as{" "}
              <code className="font-mono">{effectivePrefix || "prefix"}/model-name</code>.
            </>
          }
        >
          <Input
            mono
            value={effectivePrefix}
            onChange={(e) => {
              setPrefixTouched(true);
              setPrefix(slug(e.target.value));
            }}
            placeholder="my-endpoint"
            required
          />
        </Field>
        <Field label="Base URL">
          <Input
            mono
            value={baseUrl}
            onChange={(e) => {
              setBaseUrl(e.target.value);
              forgetAnthropicCheck();
            }}
            placeholder={isOpenAI ? "https://llm.example.com/v1" : "https://proxy.example.com/v1"}
            type="url"
            required
          />
        </Field>
        {isOpenAI && (
          <Field label="API format">
            <Segmented
              label="API format"
              value={apiType}
              onChange={setApiType}
              options={[
                { value: "chat", label: "Chat Completions" },
                { value: "responses", label: "Responses" },
              ]}
            />
          </Field>
        )}
        <Field label="Startup wait" hint={STARTUP_WAIT_HINT}>
          <Select
            value={startupWaitSeconds}
            onChange={(e) => setStartupWaitSeconds(Number(e.target.value))}
          >
            {startupWaitOptions().map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="API key"
          className="wrap-anywhere"
          hint="Optional. You can add more keys after creating the endpoint."
          error={
            checkResult && !checkResult.valid && !checkResult.keyProblem
              ? checkResult.error || "Endpoint check failed"
              : undefined
          }
        >
          <Input
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => {
              setApiKey(e.target.value);
              forgetAnthropicCheck();
            }}
            placeholder="sk-…"
          />
        </Field>
        <Field label={PUBLIC_KEY_LABEL} hint={PUBLIC_KEY_HINT} error={publicKey.error}>
          <Input mono {...publicKey.inputProps} />
        </Field>
        {checkResult?.valid && (
          <p className="text-xs text-success-text">Endpoint responded — looks good.</p>
        )}
        <div className="flex gap-2 pt-2">
          <Button
            type="submit"
            variant="primary"
            icon="add"
            loading={isCreating}
            disabled={!canSubmit || isBusy}
          >
            Create endpoint
          </Button>
          <Button
            icon="play_arrow"
            loading={isChecking}
            disabled={!baseUrl.trim() || isBusy}
            onClick={test}
          >
            Test first
          </Button>
        </div>
      </form>
    </div>
  );
}
