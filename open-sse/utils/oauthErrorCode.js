const OAUTH_ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/;

export function safeOAuthErrorCode(value) {
  return typeof value === "string" && OAUTH_ERROR_CODE.test(value) ? value : null;
}
