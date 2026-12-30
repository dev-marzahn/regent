import { createPrivateKeyFile } from "./settings.js";

const { file, publicKey } = await createPrivateKeyFile(process.env);
console.log(`Private key saved to ${file}. Keep it on this server.`);
console.log(`Public key, to paste into Regent: ${publicKey}`);
