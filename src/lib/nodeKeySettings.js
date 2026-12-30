export function nodeKeySettings({
  name,
  prefix,
  apiType,
  baseUrl,
  streamUsage,
  startupWaitSeconds,
}) {
  return {
    nodeName: name,
    prefix,
    apiType,
    baseUrl,
    ...(streamUsage !== undefined && { streamUsage }),
    ...(startupWaitSeconds !== undefined && { startupWaitSeconds }),
  };
}
