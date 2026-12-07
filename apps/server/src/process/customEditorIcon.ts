import type { CustomEditor } from "@t3tools/contracts";
import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

// Twice the 16pt menu icon, for high-density displays.
const ICON_PIXELS = "64";

/** The `.app` a command line opens: `open -a <app>`, or an executable inside a bundle. */
const findAppBundle = Effect.fn("customEditorIcon.findAppBundle")(function* (command: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tokens = tokenizeCliArgs(command);
  const executable = tokens[0] ?? "";
  const insideBundle = /^(\/.*?\.app)\//.exec(executable)?.[1];
  if (insideBundle !== undefined) return insideBundle;
  const flag = path.basename(executable) === "open" ? tokens.indexOf("-a") : -1;
  const app = flag === -1 ? undefined : tokens[flag + 1];
  if (app === undefined) return undefined;

  const bundleName = app.endsWith(".app") ? app : `${app}.app`;
  const home = yield* HostProcess.HomeDirectory;
  const candidates = path.isAbsolute(bundleName)
    ? [bundleName]
    : ["/Applications", path.join(home, "Applications"), "/System/Applications"].map((directory) =>
        path.join(directory, bundleName),
      );
  for (const candidate of candidates) {
    if (yield* fileSystem.exists(candidate)) return candidate;
  }
  return undefined;
});

/**
 * The icon of the macOS app a custom editor's command opens, as a PNG data URL. Undefined
 * elsewhere, and for a command that names no app or an app without an `.icns` icon.
 */
const resolveCustomEditorIcon = Effect.fn("customEditorIcon.resolve")(
  function* (command: string) {
    if ((yield* HostProcess.Platform) !== "darwin") return undefined;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const bundle = yield* findAppBundle(command);
    if (bundle === undefined) return undefined;

    const iconFile = (yield* spawner.string(
      ChildProcess.make(
        "/usr/bin/plutil",
        ["-extract", "CFBundleIconFile", "raw", path.join(bundle, "Contents/Info.plist")],
        { stdin: "ignore", stderr: "ignore" },
      ),
    )).trim();
    if (iconFile === "") return undefined;
    const icns = path.join(
      bundle,
      "Contents/Resources",
      path.extname(iconFile) === "" ? `${iconFile}.icns` : iconFile,
    );

    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-editor-icon-" });
    const png = path.join(directory, "icon.png");
    yield* spawner.string(
      ChildProcess.make(
        "/usr/bin/sips",
        ["-s", "format", "png", "-Z", ICON_PIXELS, icns, "--out", png],
        { stdin: "ignore", stderr: "ignore" },
      ),
    );
    return `data:image/png;base64,${Base64.encode(yield* fileSystem.readFile(png))}`;
  },
  Effect.scoped,
  Effect.timeout("5 seconds"),
  // An icon is decoration: without one the editor shows a generic icon.
  Effect.orElseSucceed(() => undefined),
);

/** Fills in the icon of each editor that has none; a client clears it when the command changes. */
export const withCustomEditorIcons = Effect.fn("customEditorIcon.withIcons")(function* (
  editors: ReadonlyArray<CustomEditor>,
) {
  return yield* Effect.forEach(editors, (editor) =>
    editor.icon !== undefined
      ? Effect.succeed(editor)
      : resolveCustomEditorIcon(editor.command).pipe(
          Effect.map((icon) => (icon === undefined ? editor : { ...editor, icon })),
        ),
  );
});
