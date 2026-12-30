const ENCRYPTED_ENDPOINT = "encrypted-endpoint";
const ERROR_NOT_SAVED = "Error text not saved: the endpoint is encrypted";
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

export const mayKeepContent = (credentials) =>
  Boolean(credentials) && !isSealedEndpoint(credentials);

export const contentNotSaved = (credentials) =>
  mayKeepContent(credentials) ? undefined : ENCRYPTED_ENDPOINT;

export const errorToSave = (credentials, error) =>
  mayKeepContent(credentials) ? error : ERROR_NOT_SAVED;

export function requestDetailToSave(credentials, detail) {
  if (mayKeepContent(credentials)) return detail;
  return {
    ...Object.fromEntries(DETAIL_FIELDS_WITHOUT_CONTENT.map((field) => [field, detail[field]])),
    request: { model: detail.request?.model, stream: detail.request?.stream },
    response: { status: detail.response?.status },
    contentNotSaved: ENCRYPTED_ENDPOINT,
  };
}
