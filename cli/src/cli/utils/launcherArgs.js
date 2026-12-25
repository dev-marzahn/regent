const { TOOL_IDS } = require("../commands/connectTools");
const { APP_NAME } = require("./appDir");
const { DISPLAY_NAME } = require("./brand");
const { describeVersion, readBundledVersion } = require("./launcherVersion");

const DEFAULT_PORT = 20128;
const DEFAULT_HOST = "0.0.0.0";

const HELP = `
Usage: ${APP_NAME} [options]

Options:
  -p, --port <port>   Port to run the server (default: ${DEFAULT_PORT})
  -H, --host <host>   Host to bind (default: ${DEFAULT_HOST})
  -l, --log           Show server logs (default: hidden)
  -t, --tray          Show a tray icon instead of the menu
                      (stays attached to this terminal)
  -h, --help          Show this help message
  -v, --version       Show version

Commands:
  connect <server-url>
                      Set up AI tools on this machine to use a remote
                      ${DISPLAY_NAME} server
                      (${APP_NAME} connect http://host:${DEFAULT_PORT})
                      Tools: ${TOOL_IDS.join(", ")}
  show [tool…]        Show each CLI tool's current ${DISPLAY_NAME} config and models
                      (e.g. ${APP_NAME} show claude)
  backup [file]       Save a full backup archive (.tar.gz) from the running instance
                      (e.g. ${APP_NAME} backup regent-backup.tar.gz)
  restore <file>      Restore a full backup archive into the running instance
                      (e.g. ${APP_NAME} restore regent-backup.tar.gz)
  xai video --prompt "..." --output video.mp4
                      Generate a Grok Imagine video via the running gateway
                      (see: ${APP_NAME} xai video --help)
`;

function parseLauncherArgs(argv, { hasTerminal }) {
  const options = { port: DEFAULT_PORT, host: DEFAULT_HOST, showLog: false, trayMode: false };
  let relaunched = false;
  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case "-p":
      case "--port":
        options.port = Number.parseInt(argv[++i], 10) || DEFAULT_PORT;
        break;
      case "-H":
      case "--host":
        options.host = argv[++i] || DEFAULT_HOST;
        break;
      case "-l":
      case "--log":
        options.showLog = true;
        break;
      case "-t":
      case "--tray":
        options.trayMode = true;
        break;
      case "--skip-update":
        relaunched = true;
        break;
      case "-h":
      case "--help":
        return { output: HELP };
      case "-v":
      case "--version":
        return { output: describeVersion(readBundledVersion()).printed };
    }
  }
  if (relaunched && !hasTerminal) options.trayMode = true;
  return options;
}

function backgroundLauncherArgs({ host, port }) {
  return ["--tray", "--skip-update", "--host", host, "--port", String(port)];
}

module.exports = { DEFAULT_HOST, backgroundLauncherArgs, parseLauncherArgs };
