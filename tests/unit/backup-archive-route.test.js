import { Readable } from "node:stream";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { verifyDashboardAuthToken } from "@/lib/auth/dashboardSession";
import { BackupFailure } from "@/lib/db/backupFailure";
import { readAll } from "@/lib/db/tar.js";

const mocks = vi.hoisted(() => ({
  createBackupArchive: vi.fn(),
  restoreBackupArchive: vi.fn(),
  applyOutboundProxyEnv: vi.fn(),
}));

const SECRET_PASS = "FAKE-super-secret-password-999";
const SECRET_KEY = "FAKE-credentials-key-material-888";

vi.mock("@/lib/db/archive", () => ({
  createBackupArchive: mocks.createBackupArchive,
  restoreBackupArchive: mocks.restoreBackupArchive,
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: vi.fn(async () => ({ requireLogin: true })),
  checkApiKey: vi.fn(async () => ({ valid: true })),
}));
vi.mock("@/lib/network/outboundProxy", () => ({
  applyOutboundProxyEnv: mocks.applyOutboundProxyEnv,
}));
vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardPassword: vi.fn(async (password) => password === SECRET_PASS),
  verifyDashboardAuthToken: vi.fn(async (token) => token === "valid-session"),
}));
vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: vi.fn(async () => "real-cli-token"),
}));

const { GET, HEAD, POST } = await import("../../src/app/api/settings/backup/route.js");

const URL = "http://localhost/api/settings/backup";
const SESSION = { cookie: "auth_token=valid-session" };
const CLI = { "x-9r-cli-token": "real-cli-token" };
const FAKE_ARCHIVE = Buffer.from("FAKE-archive-binary-bytes-777");

let logged;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createBackupArchive.mockImplementation(async () => Readable.from([FAKE_ARCHIVE]));
  mocks.restoreBackupArchive.mockImplementation(receiveArchive);
  logged = [];
  for (const level of ["log", "warn", "error"]) {
    vi.spyOn(console, level).mockImplementation((...args) => logged.push(...args.map(String)));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

let received;
async function receiveArchive(source) {
  received = await readAll(source);
  return { restored: true };
}

function download(headers) {
  return GET(new NextRequest(URL, { headers }));
}

function upload(headers, body) {
  return POST(new NextRequest(URL, { method: "POST", headers, body, duplex: "half" }));
}

function formOf(...fields) {
  const form = new FormData();
  for (const [name, value] of fields) form.append(name, value);
  return form;
}

const filePart = ["file", new Blob([FAKE_ARCHIVE])];

function endlessBody() {
  const read = vi.fn((controller) => controller.enqueue(new Uint8Array(64 * 1024)));
  return { read, body: new ReadableStream({ pull: read }, { highWaterMark: 0 }) };
}

describe("GET /api/settings/backup", () => {
  it.each([
    ["no session or CLI token", { "x-9r-password": SECRET_PASS }],
    ["a forged session", { cookie: "auth_token=forged", "x-9r-password": SECRET_PASS }],
    ["an API key", { authorization: "Bearer sk-valid", "x-9r-password": SECRET_PASS }],
    ["a session without the password", SESSION],
    ["a session with a wrong password", { ...SESSION, "x-9r-password": "wrong-password" }],
    ["a fake CLI token", { "x-9r-cli-token": "not-the-token" }],
    ["a prefix of the CLI token", { "x-9r-cli-token": "real-cli" }],
  ])("refuses %s with 401", async (_name, headers) => {
    expect((await download(headers)).status).toBe(401);
    expect(mocks.createBackupArchive).not.toHaveBeenCalled();
  });

  it.each([
    ["a session and the password", { ...SESSION, "x-9r-password": SECRET_PASS }],
    ["the CLI token", CLI],
  ])("downloads the archive with %s and no-store headers", async (_name, headers) => {
    const res = await download(headers);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/gzip");
    expect(res.headers.get("content-disposition")).toMatch(
      /^attachment; filename="regent-backup-\d{4}-\d{2}-\d{2}\.tar\.gz"$/,
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer()).equals(FAKE_ARCHIVE)).toBe(true);
  });

  it("answers HEAD without making an archive, and refuses it without a sign-in", async () => {
    const head = (headers) => HEAD(new NextRequest(URL, { method: "HEAD", headers }));
    expect((await head(CLI)).status).toBe(405);
    expect((await head({})).status).toBe(401);
    expect(mocks.createBackupArchive).not.toHaveBeenCalled();
  });
});

describe("POST /api/settings/backup", () => {
  it.each([
    ["no session or CLI token", { "x-9r-password": SECRET_PASS }],
    ["a wrong CLI token", { "x-9r-cli-token": "wrong" }],
    ["an API key", { authorization: "Bearer sk-valid", "x-9r-password": SECRET_PASS }],
  ])("refuses an upload with %s before reading it", async (_name, headers) => {
    for (const type of ["application/gzip", "multipart/form-data; boundary=x"]) {
      const { read, body } = endlessBody();
      const res = await upload({ ...headers, "content-type": type }, body);
      expect(res.status).toBe(401);
      expect(read).not.toHaveBeenCalled();
    }
    expect(mocks.restoreBackupArchive).not.toHaveBeenCalled();
  });

  it.each([
    ["from a host that isn't allowed", 421, { host: "evil.example" }, {}],
    ["in demo mode", 403, {}, { REGENT_DEMO: "1" }],
  ])("refuses an authorized caller %s before reading", async (_name, status, headers, env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const { read, body } = endlessBody();
    const authorized = { ...SESSION, "x-9r-password": SECRET_PASS, ...headers };

    expect((await upload({ ...authorized, "content-type": "application/gzip" }, body)).status).toBe(
      status,
    );
    expect((await download(authorized)).status).toBe(status);
    expect(read).not.toHaveBeenCalled();
    expect(mocks.createBackupArchive).not.toHaveBeenCalled();
    expect(mocks.restoreBackupArchive).not.toHaveBeenCalled();
  });

  it.each([
    ["a wrong password", formOf(["password", "wrong"], filePart), 401, /^Invalid password$/],
    ["no password", formOf(filePart), 400, /send password before file/],
    [
      "the password after the file",
      formOf(filePart, ["password", SECRET_PASS]),
      400,
      /send password before file/,
    ],
  ])("refuses a form with %s before storing the file", async (_name, form, status, message) => {
    const res = await upload(SESSION, form);
    expect(res.status).toBe(status);
    expect((await res.json()).error).toMatch(message);
    expect(mocks.restoreBackupArchive).not.toHaveBeenCalled();
  });

  it.each([
    ["a form with the password first", SESSION, formOf(["password", SECRET_PASS], filePart)],
    [
      "a form and the header password",
      { ...SESSION, "x-9r-password": SECRET_PASS },
      formOf(filePart),
    ],
    ["a raw body and the CLI token", { ...CLI, "content-type": "application/gzip" }, FAKE_ARCHIVE],
    [
      "a raw body and the header password",
      { ...SESSION, "x-9r-password": SECRET_PASS, "content-type": "application/gzip" },
      FAKE_ARCHIVE,
    ],
  ])("restores from %s", async (_name, headers, body) => {
    const res = await upload(headers, body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ restored: true });
    expect(received.equals(FAKE_ARCHIVE)).toBe(true);
    expect(mocks.applyOutboundProxyEnv).toHaveBeenCalledOnce();
  });

  it.each([
    ["a malformed form", "not-multipart"],
    [
      "a form cut off inside the file",
      '--cut\r\nContent-Disposition: form-data; name="file"; filename="b"\r\n\r\nFAKE',
    ],
  ])("calls %s damaged", async (_name, body) => {
    const type = "multipart/form-data; boundary=cut";
    const res = await upload({ ...CLI, "content-type": type }, body);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/^This backup is damaged or incomplete/);
  });
});

describe("a failed backup or restore", () => {
  const diskFull = Object.assign(new Error("write"), { code: "ENOSPC" });
  const sqliteDiskFull = Object.assign(new Error("full"), {
    code: "ERR_SQLITE_ERROR",
    errcode: 13,
  });

  it.each([
    [diskFull, 507, /^Not enough disk space to make the backup\./],
    [sqliteDiskFull, 507, /^Not enough disk space to make the backup\./],
    [
      new BackupFailure("copyCheck", "usageHistory rows: 1, live DB has 2"),
      500,
      /failed its check/,
    ],
    [new BackupFailure("ownKey", "CREDENTIALS_KEY: not a 32-byte key"), 500, /can't read its cred/],
  ])("tells the downloader and the log about %s", async (failure, status, message) => {
    mocks.createBackupArchive.mockRejectedValue(failure);
    const res = await download(CLI);
    expect(res.status).toBe(status);
    expect((await res.json()).error).toMatch(message);
    expect(logged.join("\n")).toMatch(/Download failed: (diskFull|copyCheck: usage|ownKey: CRED)/);
  });

  it.each([
    ["notUndone", 500, /your old data couldn't be put back/],
    ["diskFull", 507, /^Not enough disk space, so nothing was restored\./],
    ["foreign", 400, /^This isn't a Regent full backup/],
    ["newer", 400, /^This backup is from a newer version/],
    ["damaged", 400, /^This backup is damaged or incomplete/],
    ["ownKey", 500, /^Regent can't read its credentials key, so nothing was restored\./],
    ["otherKey", 400, /^This backup needs a different credentials key/],
    ["copyCheck", 500, /^The safety copy of your current data failed its check/],
  ])("tells the restorer and the log about %s", async (kind, status, message) => {
    mocks.restoreBackupArchive.mockRejectedValue(new BackupFailure(kind, "the detail"));
    const res = await upload({ ...CLI, "content-type": "application/gzip" }, FAKE_ARCHIVE);
    expect(res.status).toBe(status);
    expect((await res.json()).error).toMatch(message);
    expect(logged.join("\n")).toContain(`Restore failed: ${kind}: the detail`);
  });

  it("answers and logs a sign-in check that throws, without reading the upload", async () => {
    vi.mocked(verifyDashboardAuthToken).mockRejectedValueOnce(new Error("no session secret"));
    const { read, body } = endlessBody();
    const res = await upload({ ...SESSION, "x-9r-password": SECRET_PASS }, body);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Nothing was restored. The server log says why." });
    expect(logged.join("\n")).toContain("[Settings][Backup] Restore failed: other: Error");
    expect(read).not.toHaveBeenCalled();
  });

  it("logs a sign-in check that throws on HEAD", async () => {
    vi.mocked(verifyDashboardAuthToken).mockRejectedValueOnce(new Error("no session secret"));
    const res = await HEAD(new NextRequest(URL, { method: "HEAD", headers: SESSION }));
    expect(res.status).toBe(500);
    expect(logged.join("\n")).toContain("[Settings][Backup] Download failed: other: Error");
  });

  it("keeps the text of an unexpected error out of the reply and the log, but logs its code and place", async () => {
    const unexpected = Object.assign(new Error(`boom ${SECRET_PASS}\n${SECRET_KEY}`), {
      code: "EACCES",
    });
    mocks.createBackupArchive.mockRejectedValue(unexpected);
    mocks.restoreBackupArchive.mockRejectedValue(unexpected);
    const replies = [
      await download(CLI),
      await upload(SESSION, formOf(["password", SECRET_PASS], filePart)),
    ];

    const [downloaded, restored] = await Promise.all(replies.map((res) => res.json()));
    expect(replies.map((res) => res.status)).toEqual([500, 500]);
    expect(downloaded).toEqual({ error: "No backup was made. The server log says why." });
    expect(restored).toEqual({ error: "Nothing was restored. The server log says why." });
    const log = logged.join("\n");
    expect(log).toMatch(/Download failed: other: Error, EACCES, at .*backup-archive-route/);
    expect(log).toMatch(/Restore failed: other: Error, EACCES, at .*backup-archive-route/);
    for (const secret of [SECRET_PASS, SECRET_KEY]) expect(log).not.toContain(secret);
  });
});
