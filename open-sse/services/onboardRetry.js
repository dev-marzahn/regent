const TOO_MANY_REQUESTS = 429;
const FIRST_SERVER_ERROR = 500;

export function isTransientOnboardStatus(status) {
  return status === TOO_MANY_REQUESTS || status >= FIRST_SERVER_ERROR;
}
