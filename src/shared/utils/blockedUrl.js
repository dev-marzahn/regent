export const isBlockedUrlError = (error) =>
  error?.message?.startsWith("Blocked URL") && !error.message.includes("does not resolve");
