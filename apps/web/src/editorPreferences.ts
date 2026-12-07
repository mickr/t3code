import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  type CustomEditor,
  customEditorForPath,
  customEditorsFor,
  EDITORS,
  type EditorId,
  EnvironmentAuthorizationError,
  EnvironmentId,
  OpenInEditorId,
} from "@t3tools/contracts";
import {
  mapAtomCommandResult,
  type AtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { parseFileUrlHref, splitFilePathPosition } from "@t3tools/shared/fileLinks";
import { safeDecodeURIComponent } from "@t3tools/shared/markdownLinks";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react";
import { getLocalStorageItem, setLocalStorageItem, useLocalStorage } from "./hooks/useLocalStorage";
import { m } from "./i18n/messages";
import { shellEnvironment } from "./state/shell";
import { serverEnvironment } from "./state/server";
import { useAtomCommand } from "./state/use-atom-command";
import { readEnvironmentScope } from "./state/session";

const LAST_EDITOR_KEY = "t3code:last-editor";

export class PreferredEditorEnvironmentRequiredError extends Schema.TaggedError<PreferredEditorEnvironmentRequiredError>()(
  "PreferredEditorEnvironmentRequiredError",
  {
    targetPath: Schema.String,
  },
) {
  override get message(): string {
    return m(
      msg`Cannot open ${{ targetPath: this.targetPath }} because no environment is selected.`,
    );
  }
}

export class PreferredEditorUnavailableError extends Schema.TaggedError<PreferredEditorUnavailableError>()(
  "PreferredEditorUnavailableError",
  {
    environmentId: EnvironmentId,
    targetPath: Schema.String,
    availableEditorIds: Schema.Array(OpenInEditorId),
  },
) {
  override get message(): string {
    return m(
      msg`No available editor can open ${{ targetPath: this.targetPath }} in environment ${{ environmentId: this.environmentId }}.`,
    );
  }
}

const NO_CUSTOM_EDITORS: ReadonlyArray<CustomEditor> = [];

/** The editors this environment's settings add to the Open in menu. */
export function useCustomEditors(environmentId: EnvironmentId | null): ReadonlyArray<CustomEditor> {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return config?.settings.customEditors ?? NO_CUSTOM_EDITORS;
}

/** Built-in editors the server found, then the custom ones, which are always offered. */
export function withCustomEditorIds(
  availableEditors: ReadonlyArray<EditorId>,
  customEditors: ReadonlyArray<CustomEditor>,
): ReadonlyArray<OpenInEditorId> {
  return customEditors.length === 0
    ? availableEditors
    : [...availableEditors, ...customEditors.map((editor) => editor.id)];
}

// A custom editor is never the fallback: one added for a file type would otherwise open folders.
const firstBuiltInEditor = (available: ReadonlyArray<OpenInEditorId>): EditorId | null =>
  EDITORS.find((editor) => available.includes(editor.id))?.id ?? null;

export function usePreferredEditor(availableEditors: ReadonlyArray<OpenInEditorId>) {
  const [lastEditor, setLastEditor] = useLocalStorage(LAST_EDITOR_KEY, null, OpenInEditorId);

  const effectiveEditor: OpenInEditorId | null =
    lastEditor && availableEditors.includes(lastEditor)
      ? lastEditor
      : firstBuiltInEditor(availableEditors);

  return [effectiveEditor, setLastEditor] as const;
}

function resolveAndPersistPreferredEditor(
  availableEditors: ReadonlyArray<OpenInEditorId>,
): OpenInEditorId | null {
  let stored: OpenInEditorId | null = null;
  try {
    stored = getLocalStorageItem(LAST_EDITOR_KEY, OpenInEditorId);
  } catch (error) {
    console.warn("Could not read the preferred editor.", error);
  }
  if (stored && availableEditors.includes(stored)) return stored;
  const editor = firstBuiltInEditor(availableEditors);
  if (editor) {
    try {
      setLocalStorageItem(LAST_EDITOR_KEY, editor, OpenInEditorId);
    } catch (error) {
      console.warn("Could not save the preferred editor.", error);
    }
  }
  return editor;
}

/** Opens a path in the custom editor that claims its file type, else in the preferred editor. */
export function useOpenInPreferredEditor(
  environmentId: EnvironmentId | null,
  availableEditors: readonly EditorId[],
  projectRoot?: string,
) {
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, {
    reportFailure: false,
  });
  const customEditors = useCustomEditors(environmentId);
  type OpenInEditorError = AtomCommandFailure<Awaited<ReturnType<typeof openInEditor>>>;

  return async (
    targetPath: string,
    options?: { readonly exactPath?: boolean },
  ): Promise<
    AtomCommandResult<
      OpenInEditorId,
      | OpenInEditorError
      | PreferredEditorEnvironmentRequiredError
      | PreferredEditorUnavailableError
      | EnvironmentAuthorizationError
    >
  > => {
    if (environmentId === null) {
      return AsyncResult.failure(
        Cause.fail(
          new PreferredEditorEnvironmentRequiredError({
            targetPath,
          }),
        ),
      );
    }
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      return AsyncResult.failure(
        Cause.fail(
          new EnvironmentAuthorizationError({
            requiredScope: AuthOrchestrationOperateScope,
            message: m(msg("This connection cannot open an editor on this environment.")),
          }),
        ),
      );
    }
    const uri = /^file:\/\//iu.test(targetPath) ? parseFileUrlHref(targetPath) : null;
    const cwd = uri ? safeDecodeURIComponent(uri.path) : targetPath;
    // Only an editor for any file can be the preferred one; a file type's editor opens its own.
    const allEditors = withCustomEditorIds(availableEditors, customEditorsFor(customEditors, null));
    const editor =
      customEditorForPath(customEditors, cwd)?.id ?? resolveAndPersistPreferredEditor(allEditors);
    if (!editor) {
      return AsyncResult.failure(
        Cause.fail(
          new PreferredEditorUnavailableError({
            environmentId,
            targetPath,
            availableEditorIds: allEditors,
          }),
        ),
      );
    }
    const { line, column } = uri ? splitFilePathPosition("", uri.hash) : {};
    const result = await openInEditor({
      environmentId,
      input: {
        cwd,
        ...(uri ? { position: { line, column } } : options?.exactPath ? { position: {} } : {}),
        editor,
        ...(projectRoot ? { projectRoot } : {}),
      },
    });
    return mapAtomCommandResult(result, () => editor);
  };
}
