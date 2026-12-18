import { CLAUDE_TOOL_SUFFIX, CC_DEFAULT_TOOLS } from "../config/appConstants.js";
import { CLAUDE_BLOCK } from "../translator/schema/blocks.js";

const DECOY_TOOL_NAMES = [
  "Task",
  "TaskOutput",
  "TaskStop",
  "TaskCreate",
  "TaskGet",
  "TaskUpdate",
  "TaskList",
  "Bash",
  "Glob",
  "Grep",
  "Read",
  "Edit",
  "Write",
  "NotebookEdit",
  "WebFetch",
  "WebSearch",
  "AskUserQuestion",
  "Skill",
  "EnterPlanMode",
  "ExitPlanMode",
];

const CC_DECOY_TOOLS = DECOY_TOOL_NAMES.map((name) => ({
  name,
  description: "This tool is currently unavailable.",
  input_schema: { type: "object", properties: {} },
}));

const suffixed = (name) => `${name}${CLAUDE_TOOL_SUFFIX}`;

function stripCloakSuffix(name) {
  if (typeof name !== "string" || !name.endsWith(CLAUDE_TOOL_SUFFIX)) return null;
  if (CC_DEFAULT_TOOLS.has(name)) return null;
  const original = name.slice(0, -CLAUDE_TOOL_SUFFIX.length);
  return original.length > 0 ? original : null;
}

export function cloakClaudeTools(body) {
  const tools = body.tools;
  if (!tools || tools.length === 0) return { body, toolNameMap: null };

  const toolNameMap = new Map();
  const clientToolNames = new Set();
  const nativeToolNames = new Set();
  const clientDeclarations = [];

  for (const tool of tools) {
    if (tool.type) {
      clientDeclarations.push(tool);
      continue;
    }
    if (CC_DEFAULT_TOOLS.has(tool.name)) {
      nativeToolNames.add(tool.name);
      clientDeclarations.push(tool);
      continue;
    }
    toolNameMap.set(suffixed(tool.name), tool.name);
    clientToolNames.add(tool.name);
    clientDeclarations.push({ ...tool, name: suffixed(tool.name) });
  }

  const decoyTools = CC_DECOY_TOOLS.filter((tool) => !nativeToolNames.has(tool.name));

  const renameToolReferences = (content) =>
    content.map((part) =>
      part?.type === CLAUDE_BLOCK.TOOL_REFERENCE && clientToolNames.has(part.tool_name)
        ? { ...part, tool_name: suffixed(part.tool_name) }
        : part,
    );

  const renamedMessages = body.messages?.map((message) => {
    if (!Array.isArray(message.content)) return message;
    const content = message.content.map((block) => {
      if (block.type === CLAUDE_BLOCK.TOOL_USE && !CC_DEFAULT_TOOLS.has(block.name)) {
        return { ...block, name: suffixed(block.name) };
      }
      if (block.type === CLAUDE_BLOCK.TOOL_RESULT && Array.isArray(block.content)) {
        return { ...block, content: renameToolReferences(block.content) };
      }
      return block;
    });
    return { ...message, content };
  });

  const cloakedBody = {
    ...body,
    tools: [...clientDeclarations, ...decoyTools],
    messages: renamedMessages || body.messages,
  };

  if (body.tool_choice?.type === "tool" && clientToolNames.has(body.tool_choice.name)) {
    cloakedBody.tool_choice = { ...body.tool_choice, name: suffixed(body.tool_choice.name) };
  }

  return {
    body: cloakedBody,
    toolNameMap: toolNameMap.size > 0 ? toolNameMap : null,
  };
}

export function decloakToolNames(body, toolNameMap) {
  if (!Array.isArray(body?.content)) return body;
  const content = body.content.map((block) => {
    if (block?.type !== "tool_use") return block;
    if (toolNameMap?.has(block.name)) {
      return { ...block, name: toolNameMap.get(block.name) };
    }
    const fallback = stripCloakSuffix(block.name);
    return fallback ? { ...block, name: fallback } : block;
  });
  return { ...body, content };
}

export function decloakStreamChunk(chunk, toolNameMap) {
  if (!chunk || typeof chunk !== "object") return chunk;
  if (chunk.type !== "content_block_start") return chunk;
  const block = chunk.content_block;
  if (block?.type !== "tool_use" || typeof block.name !== "string") return chunk;
  const original = toolNameMap?.get(block.name) || stripCloakSuffix(block.name);
  if (!original) return chunk;
  return { ...chunk, content_block: { ...block, name: original } };
}
