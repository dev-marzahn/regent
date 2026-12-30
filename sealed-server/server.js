import { createGateway } from "./gateway.js";
import { readSettings } from "./settings.js";

const { privateKey, publicKey, localServer, host, port } = await readSettings(process.env);

createGateway({ privateKey, localServer }).listen(port, host, () => {
  console.log(`Listening on ${host}:${port}, forwarding to ${localServer.origin}`);
  console.log(`Public key: ${publicKey}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit());
