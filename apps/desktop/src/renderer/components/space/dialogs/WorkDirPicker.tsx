import { TriangleExclamationPoint, Check, ChevronsUpDown, Folder, FolderOpen, FolderPlus } from "lucide-react";
import { useCallback, useEffect, useState, type KeyboardEvent } from "react";
import { dialogsApi } from "../../../api/dialogs";
import { workspacesApi } from "../../../api/workspaces";
import { describeFailure } from "../../../hooks/use-async-load";
import { Button } from "../../ui/Button";
import { cn } from "../../ui/cn";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from "../../ui/Menu";
import { PathText } from "../../ui/PathText";
import { MenuItemPathTooltip, TriggerPathTooltip } from "../../ui/PathTooltip";
import { FormError } from "../roster/FormField";

type WorkDirOption = { readonly label: string; readonly path: string };

const DEFAULT_LABEL = "默认工作区";
const RECENT_LIMIT = 6;
const ITEM_ICON_CLASS = "shrink-0 text-text-muted";
const SECOND_LINE_CLASS = "text-act-xxs text-text-faint";

/** 绝对路径：POSIX `/…`，或 Windows 盘符 / UNC。 */
export function isAbsoluteWorkDir(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * Space 的工作目录选择器：最近使用 / 使用已有文件夹… / 新建文件夹。`null` = 用默认工作区。
 * 复用工作区注册表和现有的文件夹对话框，不新增 IPC。
 */
export function WorkDirPicker({ value, onChange, disabled = false, id }: {
  value: string | null;
  onChange: (next: string | null) => void;
  disabled?: boolean;
  id?: string;
}) {
  const [options, setOptions] = useState<readonly WorkDirOption[]>([]);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const registry = await workspacesApi.list();
      setOptions(registry.items.filter((item) => !item.hidden).map((item) => ({ label: item.label, path: item.path })));
    } catch {
      // 读不到列表只是少了「最近使用」，不挡着手动选文件夹。
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const defaultOption = options.find((option) => option.label === DEFAULT_LABEL) ?? null;
  const invalid = value !== null && !isAbsoluteWorkDir(value);
  const known = value === null ? defaultOption : options.find((option) => option.path === value) ?? null;
  const name = value === null ? DEFAULT_LABEL : known?.label ?? baseName(value);
  const path = value === null ? defaultOption?.path ?? null : value;
  const recent = options.slice(0, RECENT_LIMIT);

  function changeOpen(next: boolean) {
    if (!next) {
      setCreating(false);
      setFolderName("");
    }
    setOpen(next);
  }

  function choose(next: string | null) {
    setError(null);
    onChange(next);
  }

  async function selectExistingFolder() {
    try {
      const result = await dialogsApi.selectWorkspaceDirectory({ registerWorkspace: true });
      if (result.canceled || !result.workspaceRoot) return;
      choose(result.workspaceRoot);
      await reload();
    } catch (failure) {
      setError(describeFailure(failure, "没能选这个文件夹，请重试。"));
    }
  }

  async function createFolder(folder: string) {
    try {
      const parent = await dialogsApi.selectWorkspaceDirectory();
      if (parent.canceled || !parent.workspaceRoot) return;
      const result = await workspacesApi.createFolder({ parentRoot: parent.workspaceRoot, name: folder });
      if ("error" in result) {
        setError(result.error);
        return;
      }
      choose(result.workspaceRoot);
      await reload();
    } catch (failure) {
      setError(describeFailure(failure, "没能新建文件夹，请重试。"));
    }
  }

  function onNameKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation();
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Menu open={open} onOpenChange={changeOpen}>
        <TriggerPathTooltip path={path} menuOpen={open}>
          <MenuTrigger asChild>
            <button
              type="button"
              id={id}
              disabled={disabled}
              aria-label="工作目录"
              className={cn(
                "flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-act-md border bg-surface px-2.5 py-1 text-left outline-none transition-colors hover:border-line-strong focus-visible:border-focus-ring focus-visible:ring-[3px] focus-visible:ring-focus-ring/15 disabled:cursor-not-allowed disabled:opacity-55 aria-expanded:border-line-strong",
                invalid ? "border-warning" : "border-line",
              )}
            >
              {invalid
                ? <TriangleExclamationPoint className="shrink-0 text-warning" size={14} aria-hidden="true" />
                : <Folder className={ITEM_ICON_CLASS} size={14} aria-hidden="true" />}
              <span className="flex min-w-0 flex-1 flex-col leading-tight">
                {invalid ? (
                  <>
                    <PathText path={value} className="font-mono text-act-sm text-text-main" />
                    <span className="truncate text-act-xs text-warning">找不到这个文件夹，重新选一个</span>
                  </>
                ) : (
                  <>
                    <span className="truncate text-act-sm font-medium text-text-main">{name}</span>
                    {path ? <PathText path={path} className={cn(SECOND_LINE_CLASS, "font-mono")} /> : null}
                  </>
                )}
              </span>
              <ChevronsUpDown className={ITEM_ICON_CLASS} size={14} aria-hidden="true" />
            </button>
          </MenuTrigger>
        </TriggerPathTooltip>
        <MenuContent className="w-[var(--radix-dropdown-menu-trigger-width)]">
          <MenuLabel>最近使用</MenuLabel>
          {recent.map((option) => {
            const selected = value === option.path || (value === null && option.path === defaultOption?.path);
            return (
              <MenuItemPathTooltip key={option.path} path={option.path} onCloseMenu={() => changeOpen(false)}>
                <MenuItem role="menuitemradio" aria-checked={selected} textValue={option.label} className="py-1" onSelect={() => choose(option.path)}>
                  <Folder className={ITEM_ICON_CLASS} size={14} aria-hidden="true" />
                  <span className="flex min-w-0 flex-1 flex-col leading-tight">
                    <span className="truncate">{option.label}</span>
                    <PathText path={option.path} className={cn(SECOND_LINE_CLASS, "font-mono")} />
                  </span>
                  {selected ? <Check className="shrink-0" size={14} aria-hidden="true" /> : null}
                </MenuItem>
              </MenuItemPathTooltip>
            );
          })}
          <MenuSeparator />
          <MenuItem onSelect={() => void selectExistingFolder()}>
            <FolderOpen className={ITEM_ICON_CLASS} size={14} aria-hidden="true" />
            <span>使用已有文件夹…</span>
          </MenuItem>
          {creating ? (
            <form
              className="flex items-center gap-1.5 px-1 py-1"
              onSubmit={(event) => {
                event.preventDefault();
                const trimmed = folderName.trim();
                if (!trimmed) return;
                changeOpen(false);
                void createFolder(trimmed);
              }}
            >
              <input
                className="h-7 min-w-0 flex-1 rounded-act-sm border border-line bg-surface px-2 text-act-sm text-text-main outline-none placeholder:text-text-faint focus:border-line-strong"
                aria-label="新文件夹名称"
                autoFocus
                value={folderName}
                onChange={(event) => setFolderName(event.target.value)}
                onKeyDown={onNameKeyDown}
                placeholder="文件夹名称"
              />
              <Button variant="ghost" size="sm" type="submit">创建</Button>
            </form>
          ) : (
            <MenuItem
              onSelect={(event) => {
                event.preventDefault();
                setCreating(true);
              }}
            >
              <FolderPlus className={ITEM_ICON_CLASS} size={14} aria-hidden="true" />
              <span>新建文件夹</span>
            </MenuItem>
          )}
        </MenuContent>
      </Menu>
      <FormError message={error} />
    </div>
  );
}
