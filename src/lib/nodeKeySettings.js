export function nodeKeySettings({
  name,
  prefix,
  apiType,
  baseUrl,
  streamUsage,
  startupWaitSeconds,
  encryptionPublicKey,
}) {
  return {
    nodeName: name,
    prefix,
    apiType,
    baseUrl,
    encryptionPublicKey,
    ...(streamUsage !== undefined && { streamUsage }),
    ...(startupWaitSeconds !== undefined && { startupWaitSeconds }),
  };
}
