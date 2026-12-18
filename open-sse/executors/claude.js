import { DefaultExecutor } from "./default.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { storeClaudeThinking, rememberClaudeSignatures, forgetClaudeThinking, buildThinkingRecoveryBody } from "../services/claudeThinkingStore.js";
import { tapSignedThinking } from "../services/claudeThinkingCapture.js";

const NATIVE_CLIENT_TOOL = "claude";

export class ClaudeExecutor extends DefaultExecutor {
  constructor() {
    super("claude");
  }

  async execute(args) {
    const scope = {
      provider: this.provider,
      model: args.model,
      connectionId: args.credentials?.connectionId,
      apiKeyId: args.apiKeyId,
    };
    const result = await this.executeWithThinkingRecovery(args, scope);
    if (!result.response?.ok) return result;
    const storeBlocks = args.clientTool !== NATIVE_CLIENT_TOOL;
    const response = tapSignedThinking(result.response, (message) => {
      const captured = { content: message.content, ...scope, model: message.model || scope.model };
      rememberClaudeSignatures(captured);
      if (storeBlocks) storeClaudeThinking(captured);
    });
    return { ...result, response };
  }

  async executeWithThinkingRecovery(args, scope) {
    const result = await super.execute(args);
    if (result.response?.status !== HTTP_STATUS.BAD_REQUEST) return result;
    const recoveryBody = await buildThinkingRecoveryBody(result.response, args.body, args.restoredThinking);
    if (!recoveryBody) return result;
    forgetClaudeThinking({ toolUseIds: args.restoredThinking.map(({ toolUseId }) => toolUseId), ...scope });
    args.log?.warn?.("THINKING", `claude/${args.model} rejected restored thinking, resending without it`);
    return super.execute({ ...args, body: recoveryBody });
  }
}
