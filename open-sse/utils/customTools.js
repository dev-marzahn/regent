import { createHash } from "node:crypto";
import { isObject } from "../translator/concerns/geminiValues.js";
import { clampResponsesCallId, MAX_TOOL_NAME_LEN } from "../translator/formats/responsesApi.js";
import {
  RESPONSES_EVENT,
  RESPONSES_ITEM,
  RESPONSES_TOOL_CALLS,
} from "../translator/schema/index.js";
import { recordRenamedToolNames } from "./opencodeFingerprint.js";

const customToolNamesByRequest = new WeakMap();

const responsesFormat = (format) =>
  isObject(format?.grammar)
    ? { type: format.type, syntax: format.grammar.syntax, definition: format.grammar.definition }
    : format;

export function customToolFunction(tool) {
  const format = responsesFormat(tool.format);
  const grammar = [format?.syntax, format?.definition].filter(Boolean).join("\n");
  return {
    name: tool.name,
    description: [String(tool.description || ""), grammar].filter(Boolean).join("\n\n"),
    parameters: {
      type: "object",
      properties: {
        input: { type: "string", description: "Raw freeform input for this custom tool" },
      },
      required: ["input"],
      additionalProperties: false,
    },
  };
}

export function responsesCustomTool({ name, description, format }) {
  return { type: "custom", name, description, format: responsesFormat(format) };
}

function customToolText(input) {
  const text = input ?? "";
  return typeof text === "string" ? text : JSON.stringify(text);
}

export function customToolArguments(input) {
  return JSON.stringify({ input: customToolText(input) });
}

export function customToolInput(args) {
  const text = typeof args === "string" ? args : JSON.stringify(args ?? {});
  try {
    const input = JSON.parse(text)?.input;
    return typeof input === "string" ? input : text;
  } catch {
    return text;
  }
}

const isCustomTool = (tool) => tool?.type === "custom" && typeof tool.name === "string";

function sentToolName(name) {
  const trimmed = name.trim();
  if (trimmed.length <= MAX_TOOL_NAME_LEN) return trimmed;
  const nameHash = createHash("sha256").update(trimmed).digest("hex").slice(0, 8);
  return `${trimmed.slice(0, MAX_TOOL_NAME_LEN - nameHash.length - 1)}_${nameHash}`;
}

const NAMESPACE_TOOL = "namespace";

function withSentNames(named, sentName) {
  if (!isObject(named)) return named;
  const { type, name, function: declaration, tools } = named;
  const hasToolName = typeof name === "string" && type !== NAMESPACE_TOOL;
  return {
    ...named,
    ...(hasToolName && { name: sentName(name) }),
    ...(isObject(declaration) && { function: withSentNames(declaration, sentName) }),
    ...(Array.isArray(tools) && { tools: tools.map((tool) => withSentNames(tool, sentName)) }),
  };
}

const sentNameRecordedIn = (clientNames) => (name) => {
  const sent = sentToolName(name);
  clientNames.set(sent, name);
  return sent;
};

export const nameSentAsFunction = (name) => name.trim().slice(0, MAX_TOOL_NAME_LEN);

function namespacesByFunctionName(tools) {
  const namespaces = Array.isArray(tools)
    ? tools.filter((tool) => tool?.type === NAMESPACE_TOOL && typeof tool.name === "string")
    : [];
  return new Map(namespaces.map(({ name }) => [nameSentAsFunction(name), name]));
}

export function shortenToolNames(body) {
  const declaredNames = new Map();
  const calledNames = new Map();
  const declaredName = sentNameRecordedIn(declaredNames);
  const calledName = sentNameRecordedIn(calledNames);
  const shortenItem = (item) => {
    if (item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS) return withSentNames(item, declaredName);
    return RESPONSES_TOOL_CALLS.has(item?.type) ? withSentNames(item, calledName) : item;
  };

  if (Array.isArray(body.tools)) {
    body.tools = body.tools.map((tool) => withSentNames(tool, declaredName));
  }
  if (Array.isArray(body.input)) body.input = body.input.map(shortenItem);
  if (body.tool_choice) body.tool_choice = withSentNames(body.tool_choice, sentToolName);
  const clientNames = new Map([
    ...calledNames,
    ...namespacesByFunctionName(body.tools),
    ...declaredNames,
  ]);
  return new Map([...clientNames].filter(([sent, name]) => sent !== name));
}

export function sendShortToolNames(body, request) {
  recordRenamedToolNames(request, shortenToolNames(body));
}

const TOOL_CHOICE_MODES = new Set(["auto", "none", "required"]);
const FORCEABLE_TOOL_TYPES = new Set(["function", "custom"]);

const trimmedToolName = (named) => (typeof named?.name === "string" ? named.name.trim() : "");

export function responsesToolChoice(choice, tools = [], { executorAddsTools = false } = {}) {
  if (tools.length === 0) return executorAddsTools && choice === "none" ? choice : undefined;
  if (TOOL_CHOICE_MODES.has(choice)) return choice;
  const name = trimmedToolName(choice?.function ?? choice?.custom ?? choice);
  if (!name) return undefined;
  const forced = tools.find(
    (tool) => FORCEABLE_TOOL_TYPES.has(tool.type) && trimmedToolName(tool) === name,
  );
  return forced && { type: forced.type, name };
}

const customToolBehindFunction = new WeakMap();

export const isCustomToolWithoutSchema = (tool) => isCustomTool(tool) && !tool.input_schema;

export function chatFunctionForCustomTool(tool) {
  const chatFunction = { type: "function", function: customToolFunction(tool) };
  customToolBehindFunction.set(chatFunction, tool);
  return chatFunction;
}

export const customToolSentAsChatFunction = (chatTool) => customToolBehindFunction.get(chatTool);

export function chatToolChoice(choice, tools) {
  if (!Array.isArray(tools)) return choice;
  const sentAsFunctions = tools.filter((tool) => customToolBehindFunction.has(tool));

  const namingFunctions = (named) => {
    if (Array.isArray(named?.tools)) return { ...named, tools: named.tools.map(namingFunctions) };
    if (isObject(named?.allowed_tools)) {
      return { ...named, allowed_tools: namingFunctions(named.allowed_tools) };
    }
    if (named?.type !== "custom") return named;
    const name = trimmedToolName(named.custom ?? named);
    const sent = sentAsFunctions.find((tool) => trimmedToolName(tool.function) === name);
    return sent ? { type: "function", function: { name: sent.function.name } } : named;
  };
  return namingFunctions(choice);
}

const nestsCustom = (toolOrCall) =>
  toolOrCall?.type === "custom" && typeof toolOrCall.custom?.name === "string";

function chatFunctionForAnyCustomTool(tool) {
  if (isCustomToolWithoutSchema(tool)) return chatFunctionForCustomTool(tool);
  return nestsCustom(tool) ? chatFunctionForCustomTool(responsesCustomTool(tool.custom)) : tool;
}

function chatFunctionCall(call) {
  if (!nestsCustom(call)) return call;
  const { custom, ...about } = call;
  const { name, input } = custom;
  return { ...about, type: "function", function: { name, arguments: customToolArguments(input) } };
}

const withChatFunctionCalls = (message) =>
  Array.isArray(message?.tool_calls)
    ? { ...message, tool_calls: message.tool_calls.map(chatFunctionCall) }
    : message;

export function withCustomToolsAsChatFunctions(body) {
  const converted = { ...body };
  if (Array.isArray(body.messages)) converted.messages = body.messages.map(withChatFunctionCalls);
  if (Array.isArray(body.tools)) {
    converted.tools = body.tools.map(chatFunctionForAnyCustomTool);
    converted.tool_choice = chatToolChoice(body.tool_choice, converted.tools);
  }
  return converted;
}

const functionTool = (tool) =>
  isCustomTool(tool) ? { type: "function", ...customToolFunction(tool) } : tool;

function functionChoice(choice) {
  if (isCustomTool(choice)) return { type: "function", name: choice.name };
  if (Array.isArray(choice?.tools)) return { ...choice, tools: choice.tools.map(functionChoice) };
  return choice;
}

const additionalTools = (item) =>
  item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS && Array.isArray(item.tools) ? item.tools : [];

export function dropToolChoiceWithoutTools(body) {
  const input = Array.isArray(body.input) ? body.input : [];
  const hasTools = body.tools?.length > 0 || input.some((item) => additionalTools(item).length > 0);
  if (!hasTools) delete body.tool_choice;
}

function functionItem(item) {
  if (additionalTools(item).length > 0) return { ...item, tools: item.tools.map(functionTool) };
  if (item?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL) {
    const { call_id, name, input } = item;
    return {
      type: RESPONSES_ITEM.FUNCTION_CALL,
      call_id,
      name,
      arguments: customToolArguments(input),
    };
  }
  if (item?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL_OUTPUT) {
    const { call_id, output } = item;
    return { type: RESPONSES_ITEM.FUNCTION_CALL_OUTPUT, call_id, output };
  }
  return item;
}

const declaresFunction = (chatTools, name) =>
  Array.isArray(chatTools) &&
  chatTools.some(
    (tool) => !customToolBehindFunction.has(tool) && trimmedToolName(tool?.function) === name,
  );

export function responsesCustomCall(chatCall, chatTools) {
  const name = chatCall?.type === "custom" ? trimmedToolName(chatCall.custom) : "";
  if (!name) return null;
  const call = {
    type: RESPONSES_ITEM.CUSTOM_TOOL_CALL,
    call_id: clampResponsesCallId(chatCall.id),
    name,
    input: customToolText(chatCall.custom.input),
  };
  return declaresFunction(chatTools, name) ? functionItem(call) : call;
}

export function sendCustomToolsAsFunctions(body, request) {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const input = Array.isArray(body.input) ? body.input : [];
  const names = [...tools, ...input.flatMap(additionalTools)]
    .filter(isCustomTool)
    .map(({ name }) => name);
  if (names.length > 0) customToolNamesByRequest.set(request, new Set(names));
  if (tools.length > 0) body.tools = tools.map(functionTool);
  if (input.length > 0) body.input = input.map(functionItem);
  if (body.tool_choice) body.tool_choice = functionChoice(body.tool_choice);
}

export function customToolsSentAsFunctions(request) {
  return customToolNamesByRequest.get(request);
}

function restoreCustomToolCall(item, customToolNames) {
  if (item?.type !== RESPONSES_ITEM.FUNCTION_CALL || !customToolNames?.has(item.name)) return item;
  const { arguments: args, ...call } = item;
  return {
    ...call,
    id: `ctc_${item.call_id || ""}`,
    type: RESPONSES_ITEM.CUSTOM_TOOL_CALL,
    input: customToolInput(args ?? ""),
  };
}

export function restoreCustomToolCalls(response, customToolNames) {
  if (!customToolNames?.size || !Array.isArray(response?.output)) return response;
  return {
    ...response,
    output: response.output.map((item) => restoreCustomToolCall(item, customToolNames)),
  };
}

export function customToolEventRestorer(customToolNames) {
  const openCalls = new Map();

  return (event) => {
    if (event.response) {
      return [{ ...event, response: restoreCustomToolCalls(event.response, customToolNames) }];
    }
    if (event.item) {
      const item = restoreCustomToolCall(event.item, customToolNames);
      if (item !== event.item && event.type === RESPONSES_EVENT.OUTPUT_ITEM_ADDED) {
        openCalls.set(event.item.id, { itemId: item.id, lastDelta: null });
      }
      if (event.type === RESPONSES_EVENT.OUTPUT_ITEM_DONE) openCalls.delete(event.item.id);
      return [{ ...event, item }];
    }
    const call = openCalls.get(event.item_id);
    if (call && event.type === RESPONSES_EVENT.FUNCTION_CALL_ARGUMENTS_DELTA) {
      call.lastDelta = event;
      return [];
    }
    if (call && event.type === RESPONSES_EVENT.FUNCTION_CALL_ARGUMENTS_DONE) {
      const { arguments: args, sequence_number, output_index } = event;
      const input = customToolInput(args);
      const about = { item_id: call.itemId, output_index };
      const type = RESPONSES_EVENT.CUSTOM_TOOL_CALL_INPUT_DONE;
      const done = { type, sequence_number, ...about, input };
      if (!call.lastDelta) return [done];
      return [
        {
          type: RESPONSES_EVENT.CUSTOM_TOOL_CALL_INPUT_DELTA,
          sequence_number: call.lastDelta.sequence_number,
          ...about,
          delta: input,
        },
        done,
      ];
    }
    return [event];
  };
}
