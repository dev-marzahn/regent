"use client";
// oxlint-disable react/set-state-in-effect -- upstream effects/render code, untouched here; only the dialog shell changed.

import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import { Button, Badge, Input, Select } from "@/shared/components";
import { Dialog } from "@/ui/Dialog";
import { Switch } from "@/ui/Switch";
import { KeyCheckResult } from "@/shared/components/KeyCheckResult";
import PublicKeyField from "@/shared/components/PublicKeyField";
import { useEndpointCheck } from "@/shared/hooks/useEndpointCheck";
import { STARTUP_WAIT_HINT, effectiveStartupWait, startupWaitOptions } from "@/shared/utils/startupWait";

export default function EditCompatibleNodeModal({ isOpen, node, onSave, onClose, isAnthropic }) {
  const [formData, setFormData] = useState({
    name: "",
    prefix: "",
    apiType: "chat",
    baseUrl: "https://api.openai.com/v1",
    streamUsage: true,
    startupWaitSeconds: 0,
  });
  const [saving, setSaving] = useState(false);
  const [checkKey, setCheckKey] = useState("");
  const [checkModelId, setCheckModelId] = useState("");
  const { publicKey, check, clear: clearCheck, isChecking, result: checkResult } = useEndpointCheck();
  const { open: openPublicKey } = publicKey;

  useEffect(() => {
    if (isOpen && node) {
      openPublicKey(node.encryptionPublicKey);
      setFormData({
        name: node.name || "",
        prefix: node.prefix || "",
        apiType: node.apiType || "chat",
        baseUrl: node.baseUrl || (isAnthropic ? "https://api.anthropic.com/v1" : "https://api.openai.com/v1"),
        streamUsage: node.streamUsage !== false,
        startupWaitSeconds: effectiveStartupWait(node.startupWaitSeconds),
      });
    }
  }, [isOpen, node, isAnthropic, openPublicKey]);

  const apiTypeOptions = [
    { value: "chat", label: "Chat Completions" },
    { value: "responses", label: "Responses API" },
  ];

  const handleSubmit = async () => {
    if (!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim()) return;
    if (publicKey.refuse()) return;
    setSaving(true);
    try {
      const payload = {
        name: formData.name,
        prefix: formData.prefix,
        baseUrl: formData.baseUrl,
        startupWaitSeconds: formData.startupWaitSeconds,
        encryptionPublicKey: publicKey.key,
      };
      if (!isAnthropic) {
        payload.apiType = formData.apiType;
        payload.streamUsage = formData.streamUsage;
      }
      const keyProblem = await onSave(payload);
      if (keyProblem) publicKey.showProblem(keyProblem);
    } finally {
      setSaving(false);
    }
  };

  const handleValidate = () =>
    check({
      type: isAnthropic ? "anthropic-compatible" : "openai-compatible",
      baseUrl: formData.baseUrl,
      apiKey: checkKey,
      apiType: isAnthropic ? undefined : formData.apiType,
      modelId: checkModelId.trim() || undefined,
    });

  const forgetAnthropicCheck = () => {
    if (isAnthropic) clearCheck();
  };

  if (!node) return null;

  return (
    <Dialog open={isOpen} title={`Edit ${isAnthropic ? "Anthropic" : "OpenAI"} Compatible`} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <Input
          label="Name"
          value={formData.name}
          onChange={(e) => setFormData({ ...formData, name: e.target.value })}
          placeholder={`${isAnthropic ? "Anthropic" : "OpenAI"} Compatible (Prod)`}
          hint="Required. A friendly label for this node."
        />
        <Input
          label="Prefix"
          value={formData.prefix}
          onChange={(e) => setFormData({ ...formData, prefix: e.target.value })}
          placeholder={isAnthropic ? "ac-prod" : "oc-prod"}
          hint="Required. Used as the provider prefix for model IDs."
        />
        {!isAnthropic && (
          <Select
            label="API Type"
            options={apiTypeOptions}
            value={formData.apiType}
            onChange={(e) => setFormData({ ...formData, apiType: e.target.value })}
          />
        )}
        {!isAnthropic && formData.apiType === "chat" && (
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="text-sm font-medium">Request usage on streams</div>
              <div className="text-xs text-text-muted">
                Sends stream_options.include_usage so streamed requests record real token counts. Turn off if this endpoint rejects the field.
              </div>
            </div>
            <Switch
              checked={formData.streamUsage}
              label="Request usage on streams"
              onChange={(on) => setFormData({ ...formData, streamUsage: on })}
            />
          </div>
        )}
        <Input
          label="Base URL"
          value={formData.baseUrl}
          onChange={(e) => {
            setFormData({ ...formData, baseUrl: e.target.value });
            forgetAnthropicCheck();
          }}
          placeholder={isAnthropic ? "https://api.anthropic.com/v1" : "https://api.openai.com/v1"}
          hint={`Use the base URL (ending in /v1) for your ${isAnthropic ? "Anthropic" : "OpenAI"}-compatible API.`}
        />
        <PublicKeyField publicKey={publicKey} />
        <Select
          label="Startup wait"
          hint={STARTUP_WAIT_HINT}
          options={startupWaitOptions(effectiveStartupWait(node.startupWaitSeconds))}
          value={formData.startupWaitSeconds}
          onChange={(e) => setFormData({ ...formData, startupWaitSeconds: Number(e.target.value) })}
        />
        <div className="flex gap-2">
          <Input
            label="API Key (for Check)"
            type="password"
            value={checkKey}
            onChange={(e) => {
              setCheckKey(e.target.value);
              forgetAnthropicCheck();
            }}
            className="flex-1"
          />
          <div className="pt-5.5 md:pt-5">
            <Button onClick={handleValidate} disabled={!checkKey || isChecking || !formData.baseUrl.trim()} variant="secondary">
              {isChecking ? "Checking..." : "Check"}
            </Button>
          </div>
        </div>
        {isAnthropic && (
          <KeyCheckResult
            provider={node.id}
            keyCheck={checkResult?.keyProblem ? { valid: false } : checkResult}
          />
        )}
        <Input
          label="Model ID (optional)"
          value={checkModelId}
          onChange={(e) => setCheckModelId(e.target.value)}
          placeholder="e.g. my-model-id"
          hint={
            isAnthropic
              ? "If the service doesn't list its models at /models, Check sends a short test message to /messages instead. Enter a model the service has, or leave this empty to test with a Claude model."
              : "If provider lacks /models endpoint, enter a model ID to validate via chat/completions instead."
          }
        />
        {!isAnthropic && checkResult && (
          <Badge variant={checkResult.valid ? "success" : "error"}>
            {checkResult.valid ? "Valid" : "Invalid"}
          </Badge>
        )}
        <div className="mt-2 flex justify-end gap-2">
          <Button onClick={onClose} variant="secondary">
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim() || saving}>
            {saving ? "Saving..." : publicKey.isRemoved ? "Save without encryption" : "Save"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

EditCompatibleNodeModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  node: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    prefix: PropTypes.string,
    apiType: PropTypes.string,
    baseUrl: PropTypes.string,
    streamUsage: PropTypes.bool,
    startupWaitSeconds: PropTypes.any,
    encryptionPublicKey: PropTypes.string,
  }),
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
  isAnthropic: PropTypes.bool,
};
