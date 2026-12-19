import { useState } from "react";
import { Alert } from "react-native";
import { useConnectionStore } from "../stores/connection-store";
import { useEditorStore } from "../stores/editor-store";
import { useContentStore } from "../content/content-store";
import { LocalMoveSheet } from "./LocalMoveSheet";
import { PromptDialog } from "../components/PromptDialog";
import { useI18n } from "../i18n";

export interface ManageableEntry {
  name: string;
  path: string;
  kind: "file" | "directory";
}

function parentPath(path: string): string {
  const normalized = path.replace(/\/+$/, "");
  const index = normalized.lastIndexOf("/");
  return index < 0 ? "" : normalized.slice(0, index);
}

function joinPath(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name;
}

export function useLocalFileActions({
  cwd,
  onChanged,
}: {
  cwd: string | null;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const client = useConnectionStore((state) => state.client);
  const canCreateFolder = Boolean(cwd && client?.createDirectory);
  const canMove = Boolean(cwd && client?.moveEntry);
  const canTrash = Boolean(cwd && client?.trashEntry);
  const canManage = canCreateFolder || canMove || canTrash;

  const [newFolderParent, setNewFolderParent] = useState<{ parent: string } | null>(null);
  const [renameTarget, setRenameTarget] = useState<ManageableEntry | null>(null);
  const [moveTarget, setMoveTarget] = useState<ManageableEntry | null>(null);

  function retargetDocument(fromPath: string, toPath: string) {
    const editor = useEditorStore.getState();
    const documentPath = editor.documentPath;
    if (!documentPath) return;
    if (documentPath !== fromPath && !documentPath.startsWith(`${fromPath}/`)) return;
    const nextPath = `${toPath}${documentPath.slice(fromPath.length)}`;
    editor.openDocument(nextPath, nextPath.split("/").pop() ?? nextPath, editor.content, editor.editable);
    useContentStore.getState().openFile(nextPath, useContentStore.getState().active.pluginId);
  }

  function clearDeletedDocument(path: string) {
    const editor = useEditorStore.getState();
    const documentPath = editor.documentPath;
    if (!documentPath) return;
    if (documentPath !== path && !documentPath.startsWith(`${path}/`)) return;
    editor.resetDocument();
    editor.showEmptyDocument();
    useContentStore.getState().reset();
  }

  function failed(error: unknown) {
    Alert.alert(
      t("files.operationFailed"),
      error instanceof Error ? error.message : String(error),
    );
  }

  function validName(value: string): string | null {
    const name = value.trim();
    if (!name) {
      Alert.alert(t("files.invalidName"), t("files.nameRequired"));
      return null;
    }
    if (/[\\/]/.test(name)) {
      Alert.alert(t("files.invalidName"));
      return null;
    }
    return name;
  }

  async function createFolder(parent: string, value: string) {
    if (!cwd || !client?.createDirectory) return;
    const name = validName(value);
    if (!name) return;
    try {
      await client.createDirectory(cwd, joinPath(parent, name));
      onChanged();
    } catch (error) {
      failed(error);
    }
  }

  async function rename(entry: ManageableEntry, value: string) {
    if (!cwd || !client?.moveEntry) return;
    const name = validName(value);
    if (!name) return;
    const nextPath = joinPath(parentPath(entry.path), name);
    if (nextPath === entry.path) return;
    try {
      await client.moveEntry(cwd, entry.path, nextPath);
      retargetDocument(entry.path, nextPath);
      onChanged();
    } catch (error) {
      failed(error);
    }
  }

  async function move(entry: ManageableEntry, folder: string) {
    if (!cwd || !client?.moveEntry) return;
    const root = cwd.replace(/\/+$/, "");
    const target = folder === root
      ? ""
      : folder.startsWith(`${root}/`)
        ? folder.slice(root.length + 1)
        : null;
    if (target === null) return;
    try {
      await client.moveEntry(cwd, entry.path, target);
      retargetDocument(entry.path, joinPath(target, entry.name));
      onChanged();
    } catch (error) {
      failed(error);
    }
  }

  function confirmDelete(entry: ManageableEntry) {
    if (!cwd || !client?.trashEntry) return;
    Alert.alert(
      t("files.deleteTitle", { name: entry.name }),
      t("files.deleteBody"),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("common.delete"),
          style: "destructive",
          onPress: () => {
            void client.trashEntry!(cwd, entry.path)
              .then(() => {
                clearDeletedDocument(entry.path);
                onChanged();
              })
              .catch(failed);
          },
        },
      ],
    );
  }

  function openMenu(entry: ManageableEntry) {
    if (!canManage) return;
    const actions = [
      ...(entry.kind === "directory" && canCreateFolder
        ? [{
            text: t("files.newFolder"),
            onPress: () => setNewFolderParent({ parent: entry.path }),
          }]
        : []),
      ...(canMove
        ? [
            { text: t("common.rename"), onPress: () => setRenameTarget(entry) },
            { text: t("files.move"), onPress: () => setMoveTarget(entry) },
          ]
        : []),
      ...(canTrash
        ? [{
            text: t("common.delete"),
            style: "destructive" as const,
            onPress: () => confirmDelete(entry),
          }]
        : []),
    ];
    if (actions.length === 0) return;
    Alert.alert(entry.name, undefined, [
      ...actions,
      { text: t("common.cancel"), style: "cancel" as const },
    ]);
  }

  function openNewFolder(parent: string) {
    if (!canCreateFolder) return;
    setNewFolderParent({ parent });
  }

  const dialogs = (
    <>
      <PromptDialog
        visible={newFolderParent !== null}
        title={t("files.newFolderTitle")}
        placeholder={t("files.newFolder")}
        confirmLabel={t("files.createFolder")}
        onCancel={() => setNewFolderParent(null)}
        onSubmit={(value) => {
          const parent = newFolderParent?.parent ?? "";
          setNewFolderParent(null);
          void createFolder(parent, value);
        }}
      />
      <PromptDialog
        visible={renameTarget !== null}
        title={t("files.renameTitle")}
        initialValue={renameTarget?.name ?? ""}
        confirmLabel={t("common.rename")}
        onCancel={() => setRenameTarget(null)}
        onSubmit={(value) => {
          const entry = renameTarget;
          setRenameTarget(null);
          if (entry) void rename(entry, value);
        }}
      />
      <LocalMoveSheet
        visible={moveTarget !== null}
        cwd={cwd}
        entry={moveTarget}
        onCancel={() => setMoveTarget(null)}
        onMove={(folder) => {
          const entry = moveTarget;
          setMoveTarget(null);
          if (entry) void move(entry, folder);
        }}
      />
    </>
  );

  return { canManage, canCreateFolder, openMenu, openNewFolder, dialogs };
}
