import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { testHomeEnv } from "./testHomeEnv.js";

const fileHome = mkdtempSync(join(process.env.HOME, "file-"));

Object.assign(process.env, testHomeEnv(fileHome));
