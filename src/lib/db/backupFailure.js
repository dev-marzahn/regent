const SQLITE_FULL = 13;
const DISK_FULL_CODES = new Set(["ENOSPC", "EDQUOT", "SQLITE_FULL"]);

export const DOWNLOAD_REPLIES = {
  diskFull: {
    status: 507,
    error:
      "Not enough disk space to make the backup. Free up space where Regent runs, then try again.",
  },
  copyCheck: {
    status: 500,
    error:
      "The copy of your data failed its check, so no backup was made. Try again. If it fails again, see the server log.",
  },
  ownKey: {
    status: 500,
    error:
      "Regent can't read its credentials key, so no backup was made. The server log says what to fix.",
  },
  other: { status: 500, error: "No backup was made. The server log says why." },
};

export const RESTORE_REPLIES = {
  notUndone: {
    status: 500,
    error:
      "The restore stopped partway, and your old data couldn't be put back. Regent saved a copy first. The server log says where.",
  },
  diskFull: {
    status: 507,
    error:
      "Not enough disk space, so nothing was restored. Free up space where Regent runs, then try again.",
  },
  foreign: {
    status: 400,
    error:
      "This isn't a Regent full backup, so nothing was restored. Choose a .tar.gz file that Regent made.",
  },
  newer: {
    status: 400,
    error:
      "This backup is from a newer version of Regent, so nothing was restored. Update Regent, then try again.",
  },
  damaged: {
    status: 400,
    error:
      "This backup is damaged or incomplete, so nothing was restored. Copy or download the file again, or use another backup.",
  },
  ownKey: {
    status: 500,
    error:
      "Regent can't read its credentials key, so nothing was restored. The server log says what to fix.",
  },
  otherKey: {
    status: 400,
    error:
      "This backup needs a different credentials key, so nothing was restored. Add that key to CREDENTIALS_KEY_PREVIOUS, restart Regent, then try again.",
  },
  copyCheck: {
    status: 500,
    error:
      "The safety copy of your current data failed its check, so nothing was restored. Try again. If it fails again, see the server log.",
  },
  other: { status: 500, error: "Nothing was restored. The server log says why." },
};

export class BackupFailure extends Error {
  constructor(kind, secretFreeDetail) {
    super(secretFreeDetail);
    this.name = "BackupFailure";
    this.kind = kind;
  }
}

function isDiskFull(error) {
  if (!error) return false;
  return (
    DISK_FULL_CODES.has(error.code) || error.errcode === SQLITE_FULL || isDiskFull(error.cause)
  );
}

export function failureKind(error) {
  if (error instanceof BackupFailure) return error.kind;
  return isDiskFull(error) ? "diskFull" : "other";
}

function originOf({ stack = "", message = "" }) {
  const frames = stack.slice(stack.indexOf(message) + message.length).split("\n");
  return frames.find((line) => line.trim().startsWith("at "))?.trim();
}

export function describeForLog(error) {
  if (error instanceof BackupFailure) return `${error.kind}: ${error.message}`;
  const facts = [error.name, error.code, error.errstr, error.syscall, originOf(error)];
  return `${failureKind(error)}: ${facts.filter(Boolean).join(", ")}`;
}
