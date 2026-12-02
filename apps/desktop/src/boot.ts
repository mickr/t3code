// Establish the fork profile before the main process reads any settings or starts its server.
// oxlint-disable-next-line t3code/no-global-process-runtime -- Boot runs before the Effect runtime exists.
if (process.platform === "darwin" && require("electron").app?.getVersion().includes("-fork.")) {
  const path = require("node:path");
  const home = require("node:os").homedir();
  process.env.T3CODE_HOME = path.join(home, ".t3-fork");
  process.env.T3CODE_DISABLE_AUTO_UPDATE = "true";
  require("electron").app.setPath("userData", path.join(home, ".t3-fork", "chromium"));
}

require("./compileCache.cjs");
require("./main.cjs");
