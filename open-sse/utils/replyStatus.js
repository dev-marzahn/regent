export const isKeyRefusal = (status) => status === 401 || status === 403;
export const isServerError = (status) => status >= 500;
