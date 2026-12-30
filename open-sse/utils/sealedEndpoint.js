const ENCRYPTED_ENDPOINT = "encrypted-endpoint";
const ENCRYPTED_COMBO = "encrypted-combo";
const ERROR_NOT_SAVED = {
  [ENCRYPTED_ENDPOINT]: "Error text not saved: the endpoint is encrypted",
  [ENCRYPTED_COMBO]: "Error text not saved: the combo has an encrypted endpoint",
};
const DETAIL_FIELDS_WITHOUT_CONTENT = [
  "id",
  "traceId",
  "provider",
  "model",
  "connectionId",
  "timestamp",
  "latency",
  "tokens",
  "pxpipe",
  "status",
];

export function isSealedEndpoint(credentials) {
  return Boolean(credentials?.providerSpecificData?.encryptionPublicKey);
}

export function contentNotSaved(credentials) {
  if (!credentials || isSealedEndpoint(credentials)) return ENCRYPTED_ENDPOINT;
  return credentials.inEncryptedCombo ? ENCRYPTED_COMBO : undefined;
}

export const mayKeepContent = (credentials) => !contentNotSaved(credentials);

export function errorToSave(credentials, error) {
  const reason = contentNotSaved(credentials);
  return reason ? ERROR_NOT_SAVED[reason] : error;
}

export function requestDetailToSave(credentials, detail) {
  const reason = contentNotSaved(credentials);
  if (!reason) return detail;
  return {
    ...Object.fromEntries(DETAIL_FIELDS_WITHOUT_CONTENT.map((field) => [field, detail[field]])),
    request: { model: detail.request?.model, stream: detail.request?.stream },
    response: { status: detail.response?.status },
    contentNotSaved: reason,
  };
}
