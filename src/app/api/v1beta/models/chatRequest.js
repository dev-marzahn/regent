import { GEMINI_ROLE } from "open-sse/translator/schema/index.js";
import { validGeminiSchema } from "open-sse/translator/concerns/geminiRequest.js";

const roles = new Set(Object.values(GEMINI_ROLE));

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonempty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function validFunction(value) {
  return isObject(value) && nonempty(value.name) && (value.id === undefined || nonempty(value.id));
}

function validPart(part) {
  if (!isObject(part)) return false;
  const { text, functionCall, functionResponse, inlineData } = part;
  const payloads = [
    text,
    functionCall,
    functionResponse,
    inlineData,
    part.fileData,
    part.executableCode,
    part.codeExecutionResult,
  ];
  if (payloads.filter((value) => value !== undefined).length !== 1) return false;
  if (functionCall !== undefined)
    return (
      validFunction(functionCall) &&
      (functionCall.args === undefined || isObject(functionCall.args))
    );
  if (functionResponse !== undefined)
    return validFunction(functionResponse) && isObject(functionResponse.response);
  if (inlineData !== undefined)
    return isObject(inlineData) && nonempty(inlineData.mimeType) && nonempty(inlineData.data);
  return (
    typeof text === "string" ||
    isObject(part.fileData) ||
    isObject(part.executableCode) ||
    isObject(part.codeExecutionResult)
  );
}

function parseContent(content) {
  if (!isObject(content)) return null;
  const { role = GEMINI_ROLE.USER, parts } = content;
  if (!roles.has(role) || !Array.isArray(parts) || !parts.length) return null;
  const texts = [];
  for (const part of parts) {
    if (!validPart(part)) return null;
    if (part.text !== undefined) texts.push(part.text);
  }
  return {
    role: role === GEMINI_ROLE.FUNCTION ? GEMINI_ROLE.USER : role,
    parts: texts.length === parts.length ? [{ text: texts.join("\n") }] : parts,
  };
}

function validDeclaration(func) {
  if (
    !validFunction(func) ||
    (func.description !== undefined && typeof func.description !== "string")
  )
    return false;
  if (func.parametersJsonSchema !== undefined)
    return isObject(func.parametersJsonSchema) && func.parameters === undefined;
  return func.parameters === undefined || validGeminiSchema(func.parameters);
}

function validTool(tool) {
  if (!isObject(tool)) return false;
  if (tool.functionDeclarations === undefined) return Object.values(tool).some(isObject);
  return (
    Array.isArray(tool.functionDeclarations) && tool.functionDeclarations.every(validDeclaration)
  );
}

export function parseGeminiChatRequest(body) {
  if (!isObject(body) || !Array.isArray(body.contents) || !body.contents.length) return null;
  const { tools, systemInstruction, generationConfig } = body;
  if (tools !== undefined && (!Array.isArray(tools) || !tools.every(validTool))) return null;
  if (generationConfig !== undefined && !isObject(generationConfig)) return null;
  if (
    systemInstruction !== undefined &&
    (!Array.isArray(systemInstruction?.parts) ||
      !systemInstruction.parts.every((part) => typeof part?.text === "string"))
  )
    return null;
  const contents = [];
  for (const content of body.contents) {
    const parsed = parseContent(content);
    if (!parsed) return null;
    contents.push(parsed);
  }
  return {
    systemInstruction: systemInstruction?.parts.map((part) => part.text).join("\n"),
    contents,
    tools,
    generationConfig,
  };
}
