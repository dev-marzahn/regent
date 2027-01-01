export const START_NEW_RUN =
  "start a new run on master, because a re-run uses the files of the old commit";

export const SET_UP_LIBRARY = `Follow "Setting up the library's signature and address" in CLAUDE.md, then ${START_NEW_RUN}.`;

export function refuse(message) {
  console.error(`::error::${message.trim().replaceAll("%", "%25").replaceAll("\n", "%0A")}`);
  process.exit(1);
}
