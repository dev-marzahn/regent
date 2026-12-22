import { join } from "node:path";

export function testHomeEnv(home) {
  return {
    DATA_DIR: join(home, ".9router"),
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
  };
}
