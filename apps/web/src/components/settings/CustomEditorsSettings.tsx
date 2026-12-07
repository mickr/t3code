import { useState } from "react";
import type { CustomEditor } from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import { T, useGT } from "gt-react";
import { AppWindowIcon, FolderOpenIcon, PlusIcon, XIcon } from "lucide-react";

import { randomUUID } from "~/lib/utils";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

/**
 * A row as typed: it is saved once it has a name and a command. It carries no icon, so each
 * save asks the server to find the icon of the app its command names.
 */
interface EditorDraft {
  readonly id: CustomEditor["id"];
  readonly name: string;
  readonly command: string;
  readonly extensions: string;
}

const draftOf = (editor: CustomEditor): EditorDraft => ({
  id: editor.id,
  name: editor.name,
  command: editor.command,
  extensions: editor.fileExtensions.join(", "),
});

/** `md, .Markdown` and `md markdown` both mean `["md", "markdown"]`. */
function parseFileExtensions(text: string): ReadonlyArray<string> {
  return [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((extension) => extension.replace(/^\.+/, "").toLowerCase())
        .filter((extension) => extension !== ""),
    ),
  ];
}

/** The row for an app chosen in the file dialog: macOS opens a bundle with `open -a`. */
function draftForApp(appPath: string): EditorDraft {
  const fileName = appPath.slice(Math.max(appPath.lastIndexOf("/"), appPath.lastIndexOf("\\")) + 1);
  // Single quotes keep a Windows path's backslashes; a path holding one is double-quoted instead.
  const quoted = appPath.includes("'")
    ? `"${appPath.replace(/(["\\$`])/g, "\\$1")}"`
    : `'${appPath}'`;
  return {
    id: `custom:${randomUUID()}`,
    name: fileName.replace(/\.(app|exe)$/i, ""),
    command: /\.app$/i.test(appPath) ? `open -a ${quoted}` : quoted,
    extensions: "",
  };
}

type CustomEditorWithoutIcon = Omit<CustomEditor, "icon">;

const withoutIcons = (
  editors: ReadonlyArray<CustomEditor>,
): ReadonlyArray<CustomEditorWithoutIcon> => editors.map(({ icon: _icon, ...editor }) => editor);

const savedOf = (drafts: ReadonlyArray<EditorDraft>): ReadonlyArray<CustomEditorWithoutIcon> =>
  drafts.flatMap((draft) => {
    const name = draft.name.trim();
    const command = draft.command.trim();
    return name === "" || command === ""
      ? []
      : [{ id: draft.id, name, command, fileExtensions: parseFileExtensions(draft.extensions) }];
  });

/** The app icon the server found for a saved editor, else the generic one the menu shows. */
function CustomEditorIcon({ icon }: { icon: string | undefined }) {
  return icon?.startsWith("data:image/") ? (
    <img src={icon} alt="" className="size-4 shrink-0" />
  ) : (
    <AppWindowIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
  );
}

/** Adds apps and commands to the Open in menu. Hidden for a project: editors belong to a machine. */
export function CustomEditorsSection() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { scope, environments } = useSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  // The file dialog browses this computer, so it is offered only for this computer's own server.
  const pickApplication =
    typeof window !== "undefined" &&
    environments.every((environment) => environment.environmentId === primaryEnvironmentId)
      ? window.desktopBridge?.pickApplication
      : undefined;
  const saved = useScopedSettings((settings) => settings.customEditors);
  const updateSettings = useUpdateScopedSettings();
  // Environments disagree, so an edit must still write to all of them.
  const mixed = useScopedSettingsMixed(["customEditors"]);
  const [drafts, setDrafts] = useState(() => saved.map(draftOf));
  // Null forces the next render to adopt the saved value, as after a failed write.
  const [savedSource, setSavedSource] = useState<ReadonlyArray<CustomEditor> | null>(saved);
  if (!Equal.equals(savedSource, saved)) {
    setSavedSource(saved);
    // An echo of our own write keeps the drafts, and with them any row still being typed.
    if (!Equal.equals(savedOf(drafts), withoutIcons(saved))) setDrafts(saved.map(draftOf));
  }
  if (scope.kind === "project" || scope.kind === "checkout") return null;

  const save = (next: ReadonlyArray<EditorDraft>) => {
    const customEditors = savedOf(next);
    if (!mixed && Equal.equals(customEditors, withoutIcons(saved))) return;
    updateSettings({ customEditors }, { onFailed: () => setSavedSource(null) });
  };
  const edit = (index: number, change: Partial<EditorDraft>) =>
    setDrafts(
      drafts.map((draft, candidate) => (candidate === index ? { ...draft, ...change } : draft)),
    );

  return (
    <SettingsSection id="editors" title={gt`Editors`}>
      <SettingsRow
        serverScoped
        settingKeys={["customEditors"]}
        {...searchableSetting("custom-editors")}
        description={gt`Apps and commands to add to the Open in menu. The path being opened is added to the end of the command. An editor with file extensions opens those files, links in chat included, and is offered for them only.`}
        resetAction={
          !mixed && drafts.length === 0 ? null : (
            <SettingResetButton
              ariaLabel={gt`Remove all custom editors`}
              tooltip={gt`Remove all`}
              onClick={() => {
                setDrafts([]);
                save([]);
              }}
            />
          )
        }
      >
        <div className="flex flex-col gap-1.5 pt-3 pb-2">
          {drafts.map((draft, index) => (
            <div
              key={draft.id}
              role="group"
              aria-label={gt`Custom editor ${{ number: index + 1 }}`}
              className="flex flex-wrap items-center gap-2"
            >
              <CustomEditorIcon icon={saved.find((editor) => editor.id === draft.id)?.icon} />
              <Input
                size="sm"
                className="w-36"
                aria-label={gt`Name`}
                placeholder={gt`Name`}
                value={draft.name}
                onChange={(event) => edit(index, { name: event.target.value })}
                onBlur={() => save(drafts)}
              />
              <Input
                size="sm"
                font="mono"
                className="min-w-48 flex-1"
                aria-label={gt`Command`}
                autoCapitalize="none"
                spellCheck={false}
                // oxlint-disable-next-line t3code/no-untranslated-copy -- a command line, not prose
                placeholder={'open -a "My App"'}
                value={draft.command}
                onChange={(event) => edit(index, { command: event.target.value })}
                onBlur={() => save(drafts)}
              />
              <Input
                size="sm"
                className="w-48"
                aria-label={gt`File extensions`}
                autoCapitalize="none"
                spellCheck={false}
                placeholder={gt`md, txt (optional)`}
                value={draft.extensions}
                onChange={(event) => edit(index, { extensions: event.target.value })}
                onBlur={() => save(drafts)}
              />
              <Button
                variant="ghost-muted"
                size="icon-sm"
                aria-label={gt`Remove custom editor ${{ number: index + 1 }}`}
                onClick={() => {
                  const next = drafts.filter((_, candidate) => candidate !== index);
                  setDrafts(next);
                  save(next);
                }}
              >
                <XIcon />
              </Button>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-1">
            {pickApplication ? (
              <Button
                variant="ghost-muted"
                size="compact"
                onClick={async () => {
                  const appPath = await pickApplication().catch(() => null);
                  if (appPath === null) return;
                  const next = [...drafts, draftForApp(appPath)];
                  setDrafts(next);
                  save(next);
                }}
              >
                <FolderOpenIcon />
                <T>Choose app…</T>
              </Button>
            ) : null}
            <Button
              variant="ghost-muted"
              size="compact"
              onClick={() =>
                setDrafts([
                  ...drafts,
                  { id: `custom:${randomUUID()}`, name: "", command: "", extensions: "" },
                ])
              }
            >
              <PlusIcon />
              <T>Add command</T>
            </Button>
          </div>
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
