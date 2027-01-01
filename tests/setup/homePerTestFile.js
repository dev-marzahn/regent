import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { testHomeEnv } from "./testHomeEnv.js";

process.env.TEST_RUN_HOME ??= process.env.HOME;
const fileHome = mkdtempSync(join(process.env.TEST_RUN_HOME, "file-"));

Object.assign(process.env, testHomeEnv(fileHome));
