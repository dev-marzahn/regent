import { claudeAuthorizeUrl, claudeTokenExchangeRequest, claudeTokensIn } from "@regent/providers";
import { sendClaudeTokenRequest } from "open-sse/services/claudeTokens.js";

const claude = {
  config: {},
  flowType: "authorization_code_pkce",
  buildAuthUrl: (_config, redirectUri, state, codeChallenge) =>
    claudeAuthorizeUrl(redirectUri, state, codeChallenge),
  exchangeToken: async (_config, code, redirectUri, codeVerifier, state) => {
    const response = await sendClaudeTokenRequest(
      claudeTokenExchangeRequest(code, redirectUri, codeVerifier, state),
    );
    if (!response.ok) throw new Error(`Token exchange failed: ${await response.text()}`);
    return response.json();
  },
  mapTokens: (reply) => {
    const tokens = claudeTokensIn(reply);
    if (!tokens) throw new Error("Token exchange failed: the reply is not a JSON object");
    return tokens;
  },
};

export default claude;
