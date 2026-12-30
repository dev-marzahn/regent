"use client";
// oxlint-disable react/set-state-in-effect -- upstream effects/render code, untouched here; only the dialog shell changed.

import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import { Input, Button, Badge } from "@/shared/components";
import { Dialog } from "@/ui/Dialog";
import { useEndpointCheck } from "@/shared/hooks/useEndpointCheck";
import { usePublicKey } from "@/shared/hooks/usePublicKey";
import { saveProviderNode } from "@/shared/utils/saveProviderNode";
import { useNotificationStore } from "@/store/notificationStore";
import PublicKeyField from "./PublicKeyField";

const DEFAULT_BASE_URL = "https://api.openai.com/v1";

// Dual-mode dialog: edit when `node` provided, add otherwise
/** @param {{ isOpen: boolean, onClose: () => void, onCreated?: (node: any) => void, onSaved?: (node: any) => void, node?: any }} props */
export default function AddCustomEmbeddingModal({ isOpen, onClose, onCreated, onSaved, node }) {
  const isEdit = !!node;
  const [formData, setFormData] = useState({
    name: "",
    prefix: "",
    baseUrl: DEFAULT_BASE_URL,
  });
  const [submitting, setSubmitting] = useState(false);
  const [checkKey, setCheckKey] = useState("");
  const [checkModelId, setCheckModelId] = useState("");
  const publicKey = usePublicKey();
  const { open: openPublicKey } = publicKey;
  const { check, clear: clearCheck, isChecking, result: checkResult } = useEndpointCheck(publicKey);

  useEffect(() => {
    if (!isOpen) return;
    openPublicKey(node?.encryptionPublicKey);
    clearCheck();
    setCheckKey("");
    setCheckModelId("");
    if (isEdit) {
      setFormData({
        name: node.name || "",
        prefix: node.prefix || "",
        baseUrl: node.baseUrl || DEFAULT_BASE_URL,
      });
    } else {
      setFormData({ name: "", prefix: "", baseUrl: DEFAULT_BASE_URL });
    }
  }, [isOpen, isEdit, node, openPublicKey, clearCheck]);

  const handleSubmit = async () => {
    if (!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim()) return;
    if (publicKey.refuse()) return;
    setSubmitting(true);
    const payload = {
      name: formData.name,
      prefix: formData.prefix,
      baseUrl: formData.baseUrl,
      encryptionPublicKey: publicKey.key,
    };
    if (!isEdit) payload.type = "custom-embedding";
    const saved = await saveProviderNode(payload, node?.id);
    setSubmitting(false);
    if (saved.error) useNotificationStore.getState().error(saved.error);
    else if (saved.keyProblem) publicKey.showProblem(saved.keyProblem);
    else if (isEdit) onSaved?.(saved.node);
    else onCreated?.(saved.node);
  };

  const handleValidate = () =>
    check({
      type: "custom-embedding",
      baseUrl: formData.baseUrl,
      apiKey: checkKey,
      modelId: checkModelId.trim() || undefined,
    });

  const renderValidationResult = () => {
    if (!checkResult) return null;
    const { valid, error, keyProblem, dimensions } = checkResult;
    if (valid) {
      return (
        <>
          <Badge variant="success">Valid</Badge>
          {dimensions && <span className="text-sm text-text-muted">{dimensions} dims</span>}
        </>
      );
    }
    return (
      <div className="flex flex-col gap-1">
        <Badge variant="error">Invalid</Badge>
        {error && !keyProblem && <span className="text-sm text-red-500">{error}</span>}
      </div>
    );
  };

  return (
    <Dialog open={isOpen} title={isEdit ? "Edit Custom Embedding" : "Add Custom Embedding"} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <Input
          label="Name"
          value={formData.name}
          onChange={(e) => setFormData({ ...formData, name: e.target.value })}
          placeholder="Voyage AI"
          hint="Required. A friendly label for this embedding provider."
        />
        <Input
          label="Prefix"
          value={formData.prefix}
          onChange={(e) => setFormData({ ...formData, prefix: e.target.value })}
          placeholder="voyage"
          hint="Required. Used as the provider prefix for model IDs (e.g. voyage/voyage-3)."
        />
        <Input
          label="Base URL"
          value={formData.baseUrl}
          onChange={(e) => setFormData({ ...formData, baseUrl: e.target.value })}
          placeholder="https://api.voyageai.com/v1"
          hint="Most embedding APIs are OpenAI-compatible: Voyage, Cohere, Jina, Mistral, Together..."
        />
        <PublicKeyField publicKey={publicKey} />
        <Input
          label="API Key (for Check)"
          type="password"
          value={checkKey}
          onChange={(e) => setCheckKey(e.target.value)}
        />
        <Input
          label="Model ID (for Check)"
          value={checkModelId}
          onChange={(e) => setCheckModelId(e.target.value)}
          placeholder="e.g. voyage-3, embed-english-v3.0, text-embedding-3-small"
          hint="Required for validation. Will send a test embeddings request."
        />
        <div className="flex items-center gap-3">
          <Button
            onClick={handleValidate}
            disabled={!checkKey || !checkModelId.trim() || isChecking || !formData.baseUrl.trim()}
            variant="secondary"
          >
            {isChecking ? "Checking..." : "Check"}
          </Button>
          {renderValidationResult()}
        </div>
        <div className="mt-2 flex justify-end gap-2">
          <Button onClick={onClose} variant="secondary">Cancel</Button>
          <Button
            onClick={handleSubmit}
            disabled={!formData.name.trim() || !formData.prefix.trim() || !formData.baseUrl.trim() || submitting}
          >
            {submitting ? (isEdit ? "Saving..." : "Creating...") : publicKey.isRemoved ? "Save without encryption" : (isEdit ? "Save" : "Create")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

AddCustomEmbeddingModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onCreated: PropTypes.func,
  onSaved: PropTypes.func,
  node: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    prefix: PropTypes.string,
    baseUrl: PropTypes.string,
    encryptionPublicKey: PropTypes.string,
  }),
};
