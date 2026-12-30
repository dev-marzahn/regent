import { readFile, writeFile } from "node:fs/promises";
import { generateKeyPair, publicKeyOf } from "./protocol.js";

const privateKeyFile = (env) => env.PRIVATE_KEY_FILE || "private-key";

export async function createPrivateKeyFile(env) {
  const file = privateKeyFile(env);
  const { publicKey, privateKey } = await generateKeyPair();
  await writeFile(file, `${privateKey}\n`, { mode: 0o600, flag: "wx" });
  return { file, publicKey };
}

async function readKeyPair(env) {
  const privateKey = (env.PRIVATE_KEY || (await readFile(privateKeyFile(env), "utf8"))).trim();
  try {
    return { privateKey, publicKey: await publicKeyOf(privateKey) };
  } catch {
    throw new Error("The private key isn't valid. Make a new one with: node generate-key.js");
  }
}

function readLocalServer(env) {
  const localServer = new URL(env.LOCAL_SERVER || "http://127.0.0.1:8080");
  if (localServer.protocol !== "http:" || localServer.href !== `${localServer.origin}/`) {
    throw new Error("LOCAL_SERVER must look like http://127.0.0.1:8080, with no path.");
  }
  return localServer;
}

export async function readSettings(env) {
  return {
    ...(await readKeyPair(env)),
    localServer: readLocalServer(env),
    host: env.HOST || "127.0.0.1",
    port: Number(env.PORT || 8090),
  };
}
