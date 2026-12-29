import { HTTP_STATUS } from "../config/runtimeConfig.js";

const isErrorStatus = (status) => Number.isInteger(status) && status >= 400 && status <= 599;

export function upstreamErrorStatus(...reported) {
  return reported.map(Number).find(isErrorStatus) ?? HTTP_STATUS.BAD_GATEWAY;
}

export function upstreamErrorMessage(error) {
  const message = error.message ?? error;
  return typeof message === "string" ? message : JSON.stringify(message);
}
