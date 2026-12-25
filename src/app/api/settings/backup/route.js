import { Readable, pipeline } from "node:stream";
import busboy from "next/dist/compiled/busboy";
import { NextResponse } from "next/server";
import { proxy as dashboardGuard } from "@/dashboardGuard";
import { hasValidCliToken } from "@/lib/auth/cliToken";
import { verifyDashboardPassword } from "@/lib/auth/dashboardSession";
import { createBackupArchive, restoreBackupArchive } from "@/lib/db/archive";
import {
  BackupFailure,
  DOWNLOAD_REPLIES,
  RESTORE_REPLIES,
  describeForLog,
  failureKind,
} from "@/lib/db/backupFailure";
import { getSettings } from "@/lib/localDb";
import { applyOutboundProxyEnv } from "@/lib/network/outboundProxy";

const PASSWORD_HEADER = "x-9r-password";
const FORM_LIMITS = { fields: 10, files: 1 };
const ignoreUnlessRead = () => {};

async function guardRefusal(request) {
  const verdict = await dashboardGuard(request);
  return verdict.headers.get("x-middleware-next") === "1" ? null : verdict;
}

function wrongPassword() {
  return NextResponse.json({ error: "Invalid password" }, { status: 401 });
}

function passwordNotFirst() {
  const error = "Nothing was restored. In the form, send password before file.";
  return NextResponse.json({ error }, { status: 400 });
}

async function checkHeaderAuth(request) {
  if (await hasValidCliToken(request)) return "ok";
  const headerPassword = request.headers.get(PASSWORD_HEADER);
  if (headerPassword !== null) {
    return (await verifyDashboardPassword(headerPassword)) ? "ok" : "denied";
  }
  return "none";
}

function failureReply(replies, error) {
  const { status, error: message } = replies[failureKind(error)];
  return NextResponse.json({ error: message }, { status });
}

export async function GET(request) {
  try {
    const refusal = await guardRefusal(request);
    if (refusal) return refusal;
    if (request.method === "HEAD") {
      return new NextResponse(null, { status: 405, headers: { allow: "GET, POST" } });
    }
    if ((await checkHeaderAuth(request)) !== "ok") return wrongPassword();
    const archive = await createBackupArchive();
    const date = new Date().toISOString().slice(0, 10);
    return new NextResponse(Readable.toWeb(archive), {
      status: 200,
      headers: {
        "content-type": "application/gzip",
        "content-disposition": `attachment; filename="regent-backup-${date}.tar.gz"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    console.error(`[Settings][Backup] Download failed: ${describeForLog(error)}`);
    return failureReply(DOWNLOAD_REPLIES, error);
  }
}

export const HEAD = GET;

async function* chunksOf(reader) {
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    yield Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
}

async function discardRest(reader) {
  try {
    while (!(await reader.read()).done);
  } catch (error) {
    console.warn(`[Settings][Backup] Upload broke off: ${error.code ?? error.name}`);
  }
}

function isForm(request) {
  return (request.headers.get("content-type") || "").toLowerCase().includes("multipart/form-data");
}

function openForm(request, body) {
  return new Promise((resolve, reject) => {
    const form = busboy({ headers: Object.fromEntries(request.headers), limits: FORM_LIMITS });
    let password;
    form.on("field", (name, value) => {
      if (name === "password") password = value;
    });
    form.on("file", (_name, file) => {
      file.on("error", ignoreUnlessRead);
      resolve({ password, file });
    });
    pipeline(body, form, (error) => {
      if (error) reject(error);
      else resolve({ password, file: Readable.from([]) });
    });
  });
}

async function readForm(request, body) {
  try {
    return await openForm(request, body);
  } catch (error) {
    throw new BackupFailure("damaged", `the upload is not a valid form (${error.message})`);
  }
}

async function* uploadedBytes(archive) {
  try {
    yield* archive;
  } catch (error) {
    throw new BackupFailure("damaged", `the upload broke off (${error.code ?? error.message})`);
  }
}

async function restoreUpload(request, body) {
  const headerAuth = await checkHeaderAuth(request);
  if (headerAuth === "denied") return wrongPassword();
  let archive = body;
  if (isForm(request)) {
    const { password, file } = await readForm(request, body);
    if (headerAuth !== "ok") {
      if (password === undefined) return passwordNotFirst();
      if (!(await verifyDashboardPassword(password))) return wrongPassword();
    }
    archive = file;
  } else if (headerAuth !== "ok") {
    return wrongPassword();
  }
  const result = await restoreBackupArchive(uploadedBytes(archive));

  try {
    applyOutboundProxyEnv(await getSettings());
  } catch {
    console.warn("[Settings][Backup] Failed to re-apply outbound proxy settings");
  }
  return NextResponse.json(result);
}

async function receiveUpload(request) {
  const reader = (request.body ?? new Blob([]).stream()).getReader();
  const body = Readable.from(chunksOf(reader));
  try {
    return await restoreUpload(request, body);
  } finally {
    body.destroy();
    void discardRest(reader);
  }
}

export async function POST(request) {
  try {
    return (await guardRefusal(request)) ?? (await receiveUpload(request));
  } catch (error) {
    console.error(`[Settings][Backup] Restore failed: ${describeForLog(error)}`);
    return failureReply(RESTORE_REPLIES, error);
  }
}
