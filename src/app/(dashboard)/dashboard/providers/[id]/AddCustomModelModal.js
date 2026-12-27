"use client";

import { useState } from "react";
import PropTypes from "prop-types";
import { Button, Select, Toggle } from "@/shared/components";
import { Dialog } from "@/ui/Dialog";
import { ResultNote } from "@/ui";
import { CAPACITY_META, STT_TRANSPORT_META, STT_TRANSPORTS } from "@/shared/constants/models";
import { takesModelsOfKind } from "./modelPages";
import { ADD_FAILED } from "./saveCustomModel";

const onlySwitchedOn = (caps) => Object.fromEntries(Object.entries(caps).filter(([, isOn]) => isOn));

const MODEL_TYPES = [
  { value: "llm", label: "Chat / LLM", hint: "Chat models appear in this provider's Available Models." },
  { value: "stt", label: "Speech to text (STT)", hint: "Transcription models are listed on this provider's Transcription page in Media Providers." },
  { value: "tts", label: "Text to speech (TTS)", hint: "Speech models are listed on this provider's Speech page in Media Providers." },
];

const CHAT_PLACEHOLDERS = { id: "claude-opus-4.6", name: "e.g. Claude Opus 4.6" };
const SPEECH_PLACEHOLDERS = { id: "gpt-4o-mini-tts", name: "e.g. GPT-4o Mini TTS" };

// `model` (a stored custom model record) switches the dialog to edit mode: the id
// and type are the record's key so they stay locked; name/caps/transport are editable.
// `mediaKind` (media provider pages) fixes the type to that kind.
export default function AddCustomModelModal({ isOpen, providerAlias, providerDisplayAlias, providerId, model, mediaKind, onSave, onClose }) {
  const isEdit = !!model;
  // The parent remounts the dialog (key) per open/record, so state starts from props.
  const [modelId, setModelId] = useState(() => model?.id || "");
  // Records default name to the id; only a real custom name fills the field.
  const [name, setName] = useState(() => (model?.name && model.name !== model.id ? model.name : ""));
  // The type is explicit: a chat model with Vision/Reasoning on must not turn into STT.
  const [pickedType, setModelType] = useState(() => (model ? model.kind || model.type || "llm" : "llm"));
  const modelType = mediaKind || pickedType;
  const isSpeech = modelType === "tts";
  const placeholders = isSpeech ? SPEECH_PLACEHOLDERS : CHAT_PLACEHOLDERS;
  const modelTypes = MODEL_TYPES.filter((type) => takesModelsOfKind(providerId, type.value));
  const [caps, setCaps] = useState(() => model?.caps ?? {});
  const [testStatus, setTestStatus] = useState(null); // null | "testing" | "ok" | "error"
  const [testError, setTestError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveFailure, setSaveFailure] = useState(null);
  // Realtime dispatch marker for the transport select; "" = provider default REST.
  const [transport, setTransport] = useState(() => model?.transport || "");

  // The provider is fixed, so the field takes the bare model id. A pasted
  // "kr/model" (display alias, storage alias or provider id) is stripped.
  const stripAlias = (id) => {
    for (const p of new Set([providerDisplayAlias, providerAlias, providerId].filter(Boolean))) {
      const prefix = `${p}/`;
      if (id.startsWith(prefix)) return id.slice(prefix.length);
    }
    return id;
  };

  const handleTest = async () => {
    const cleanId = stripAlias(modelId.trim());
    if (!cleanId) return;
    setTestStatus("testing");
    setTestError("");
    try {
      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: `${providerAlias}/${cleanId}`, kind: modelType }),
      });
      const data = await res.json();
      setTestStatus(data.ok ? "ok" : "error");
      setTestError(data.error || "");
    } catch (err) {
      setTestStatus("error");
      setTestError(err.message);
    }
  };

  const handleSave = async () => {
    const cleanId = stripAlias(modelId.trim());
    if (!cleanId || saving) return;
    setSaving(true);
    setSaveFailure(null);
    try {
      const chatCaps = isEdit ? caps : onlySwitchedOn(caps);
      await onSave(cleanId, modelType, modelType === "llm" ? chatCaps : undefined, modelType === "stt" ? transport : undefined, name.trim());
    } catch {
      setSaveFailure({ tone: "danger", text: isEdit ? "Couldn't save the model. Try again." : ADD_FAILED });
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter") handleTest();
  };

  return (
    <Dialog open={isOpen} onClose={onClose} title={isEdit ? "Edit Custom Model" : "Add Custom Model"}>
      <div className="flex flex-col gap-4">
        {!mediaKind && (
          <Select
            label="Model type"
            value={modelType}
            options={modelTypes}
            onChange={(e) => {
              setModelType(e.target.value);
              setCaps({});
              setTransport("");
              setTestStatus(null);
              setTestError("");
              setSaveFailure(null);
            }}
            disabled={isEdit || saving || testStatus === "testing"}
            hint={modelTypes.find((type) => type.value === modelType)?.hint}
          />
        )}
        <div>
          <label htmlFor="custom-model-id" className="text-sm font-medium mb-1.5 block">Model ID</label>
          <div className={`flex gap-2 ${isSpeech ? "max-md:flex-col" : ""}`}>
            <div dir="ltr" className={`flex min-w-0 flex-1 items-center rounded-lg border border-border bg-container-high focus-within:border-primary ${isEdit ? "opacity-80" : ""}`}>
              <span className="shrink-0 select-none border-e border-border px-2.5 font-mono text-body-large leading-9.5 text-text-muted" title="Provider prefix, added automatically">
                {providerDisplayAlias}/
              </span>
              <input
                id="custom-model-id"
                type="text"
                value={modelId}
                onChange={(e) => { setModelId(e.target.value); setTestStatus(null); setTestError(""); setSaveFailure(null); }}
                onBlur={() => setModelId((v) => stripAlias(v.trim()))}
                onKeyDown={handleKeyDown}
                placeholder={placeholders.id}
                className="min-w-0 flex-1 bg-transparent -my-1.25 px-2.5 font-mono text-body-large leading-12 placeholder:text-text-subtle focus:outline-none"
                readOnly={isEdit}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
              />
            </div>
            <Button
              variant="secondary"
              icon="science"
              loading={testStatus === "testing"}
              onClick={handleTest}
              disabled={!modelId.trim() || testStatus === "testing"}
            >
              {testStatus === "testing" ? "Testing..." : "Test"}
            </Button>
          </div>
          <p className="text-xs text-text-muted mt-1 [overflow-wrap:anywhere]">
            Call it as <code className="font-mono bg-sidebar px-1 rounded">{providerDisplayAlias}/{stripAlias(modelId.trim()) || "model-id"}</code>
            {" · "}sent upstream as <code className="font-mono bg-sidebar px-1 rounded">{stripAlias(modelId.trim()) || "model-id"}</code>
          </p>
          {isSpeech && (
            <p className="text-xs text-text-muted mt-1">Test asks the provider to speak one word, which can cost a little.</p>
          )}
        </div>

        <div>
          <label htmlFor="custom-model-name" className="text-sm font-medium mb-1.5 block">
            Display name <span className="font-normal text-text-muted">(optional)</span>
          </label>
          <input
            id="custom-model-name"
            type="text"
            value={name}
            onChange={(e) => { setName(e.target.value); setSaveFailure(null); }}
            maxLength={120}
            placeholder={placeholders.name}
            className="min-h-(--control-s) w-full min-w-0 px-3 text-body-large border border-border rounded-lg bg-container-high placeholder:text-text-subtle focus:outline-none focus:border-primary"
          />
          <p className="text-xs text-text-muted mt-1">Shown in model pickers and as the name in /v1/models.</p>
        </div>

        {modelType === "llm" && (
          <div>
            <label className="text-sm font-medium mb-1.5 block">Capabilities</label>
            <div className="flex flex-wrap gap-4">
              {Object.entries(CAPACITY_META).map(([key, meta]) => (
                <Toggle
                  key={key}
                  checked={!!caps[key]}
                  onChange={(v) => { setCaps((prev) => ({ ...prev, [key]: v })); setSaveFailure(null); }}
                  label={meta.label}
                  description={meta.desc}
                />
              ))}
            </div>
          </div>
        )}

        {/* The API honours a transport only on stt records: the realtime dispatch
            marker persisted with the model (whitelist: STT_TRANSPORT_META). */}
        {modelType === "stt" && (
          <Select
            label="Transport"
            value={transport}
            onChange={(e) => { setTransport(e.target.value); setSaveFailure(null); }}
            placeholder="Provider default (REST)"
            options={STT_TRANSPORTS.map((t) => ({ value: t, label: STT_TRANSPORT_META[t].label }))}
            hint="Realtime transport marker for the STT dispatcher. Empty keeps the provider's REST format."
          />
        )}

        {/* Test result */}
        {testStatus === "ok" && (
          <div className="flex items-center gap-2 text-sm text-green-600">
            <span className="material-symbols-outlined text-base">check_circle</span>
            Model is reachable
          </div>
        )}
        {testStatus === "error" && (
          <div className="flex items-start gap-2 text-sm text-red-500">
            <span className="material-symbols-outlined text-base shrink-0">cancel</span>
            <span>{testError || "Model not reachable"}</span>
          </div>
        )}

        <ResultNote result={saveFailure} />

        <div className="flex gap-2 pt-1">
          <Button onClick={onClose} variant="ghost" className="min-w-0 flex-1">Cancel</Button>
          <Button
            onClick={handleSave}
            className="min-w-0 flex-1"
            disabled={!modelId.trim() || saving}
          >
            {saving ? (isEdit ? "Saving..." : "Adding...") : (isEdit ? "Save" : "Add Model")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

AddCustomModelModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  providerAlias: PropTypes.string.isRequired,
  providerDisplayAlias: PropTypes.string.isRequired,
  providerId: PropTypes.string,
  model: PropTypes.object,
  mediaKind: PropTypes.string,
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};
