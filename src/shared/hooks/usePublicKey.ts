"use client";

import { useCallback, useRef, useState, type ChangeEvent } from "react";
import { isPublicKey } from "../../../sealed-server/publicKey.js";

export type KeyProblem = "invalid" | "undecryptable" | "unencrypted";
type Report = { key: string; problem: KeyProblem };

export const PUBLIC_KEY_LABEL = "Public key";
export const PUBLIC_KEY_HINT =
  "Optional. Encrypts requests to your own server, so its host can't read them on the way. The server has to run Regent's decryption server, which makes the key. Never paste the private key.";

const PROBLEM_TEXT: Record<KeyProblem, string> = {
  invalid:
    "This isn't a public key. A public key has 43 characters: letters, digits, - and _. Copy it again from your decryption server.",
  undecryptable:
    "The server couldn't decrypt a test request made with this key. Copy the public key again from your decryption server.",
  unencrypted:
    "The server's answer wasn't encrypted. Check that Regent's decryption server runs there.",
};

const invalidReport = (key: string): Report | null =>
  key === "" || isPublicKey(key) ? null : { key, problem: "invalid" };

export function usePublicKey(onKeyChange: () => void) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState("");
  const [key, setKey] = useState("");
  const [report, setReport] = useState<Report | null>(null);

  const change = (text: string) => {
    setKey(text.trim());
    setReport(null);
    onKeyChange();
  };
  const open = useCallback(
    (savedKey = "") => {
      setSaved(savedKey);
      setKey(savedKey);
      setReport(invalidReport(savedKey));
      onKeyChange();
    },
    [onKeyChange],
  );
  const refuse = () => {
    const invalid = invalidReport(key);
    setReport(invalid);
    if (invalid) inputRef.current?.focus();
    return invalid !== null;
  };

  return {
    key,
    isSaved: saved !== "",
    isRemoved: saved !== "" && key === "",
    error: report?.key === key ? PROBLEM_TEXT[report.problem] : undefined,
    open,
    refuse,
    showProblem: (problem: KeyProblem) => setReport((shown) => shown ?? { key, problem }),
    remove: () => change(""),
    undo: () => open(saved),
    inputProps: {
      ref: inputRef,
      value: key,
      onChange: (event: ChangeEvent<HTMLInputElement>) => change(event.target.value),
      onBlur: () => setReport((shown) => invalidReport(key) ?? shown),
      autoComplete: "off",
      autoCapitalize: "none",
      spellCheck: false,
    },
  };
}
