import {
  knownSecrets,
  redactValues,
  redactorFor,
  startOfSecretAtEnd,
} from "open-sse/utils/maskSecrets.cjs";
import { redactErrorText } from "open-sse/utils/redactReply.js";

export const redactSpeechError = (errorText, account) =>
  redactErrorText(errorText, redactorFor(account));

export function speechSecretRemover(account) {
  const secrets = knownSecrets(account);
  let heldStart = "";
  const send = (text, controller) => {
    if (text) controller.enqueue(Buffer.from(text, "latin1"));
  };

  return new TransformStream({
    transform(chunk, controller) {
      const text = redactValues(heldStart + Buffer.from(chunk).toString("latin1"), secrets);
      heldStart = startOfSecretAtEnd(text, secrets);
      send(text.slice(0, text.length - heldStart.length), controller);
    },
    flush: (controller) => send(heldStart, controller),
  });
}
