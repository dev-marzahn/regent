export const betterSqliteCrashesOnThisNode = () =>
  Number(process.versions.node.split(".")[0]) >= 24;
