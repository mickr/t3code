import { type CustomEditor, EDITORS, type OpenInEditorId } from "@t3tools/contracts";

import { getLocalFileManagerName } from "~/lib/utils";
import { msg } from "gt-react";

import { m, type MessageResolver } from "./i18n/messages";

const editorLabels = new Map<string, string>(EDITORS.map((editor) => [editor.id, editor.label]));

/** Custom editors carry their own name; pass the environment's list to label one. */
const editorName = (
  editorId: OpenInEditorId,
  customEditors: ReadonlyArray<CustomEditor>,
  resolve: MessageResolver,
): string =>
  editorLabels.get(editorId) ??
  customEditors.find((editor) => editor.id === editorId)?.name ??
  resolve(msg({ context: "noun, a code editor app" })`Editor`);

export function editorLabelForPlatform(
  editorId: OpenInEditorId,
  platform: string,
  resolve: MessageResolver = m,
  customEditors: ReadonlyArray<CustomEditor> = [],
): string {
  if (editorId === "file-manager") {
    return getLocalFileManagerName(platform, resolve);
  }

  return editorName(editorId, customEditors, resolve);
}

export function openInEditorMenuLabel(
  editorId: OpenInEditorId | null,
  resolve: MessageResolver = m,
  customEditors: ReadonlyArray<CustomEditor> = [],
): string {
  return editorId === null || editorId === "file-manager"
    ? resolve(msg("Open in editor"))
    : resolve(msg`Open in ${{ editor: editorName(editorId, customEditors, resolve) }}`);
}
