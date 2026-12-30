const BASE64URL_OF_32_BYTES = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

export const isPublicKey = (text) => typeof text === "string" && BASE64URL_OF_32_BYTES.test(text);
