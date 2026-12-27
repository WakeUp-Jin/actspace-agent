import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import type { AppSettings, SettingsUpdateInput } from "@actspace/shared";
import { PluginsSection } from "./PluginsSection";
import { SkillsSection } from "./SkillsSection";
import { settingsApi } from "../../api/settings";
import { PageShell, SegmentedControl, SettingGroup } from "../settings/SettingsPrimitives";
import { Button } from "../ui/Button";

const TABS = [
  { value: "plugins", label: "插件" },
  { value: "skills", label: "Skills" },
  { value: "mcp", label: "MCP" },
] as const;
type ExtensionTab = typeof TABS[number]["value"];

export function ExtensionsPage({ onSettingsChange, onConfigureSpeech }: { onSettingsChange?: (settings: AppSettings) => void; onConfigureSpeech?: () => void }) {
  const [tab, setTab] = useState<ExtensionTab>("plugins");
  const [queries, setQueries] = useState<Record<ExtensionTab, string>>({ plugins: "", skills: "", mcp: "" });
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let canceled = false;
    setError(null);
    void settingsApi.get().then((next) => {
      if (!canceled) setSettings(next);
    }).catch(() => {
      if (!canceled) setError("读取 Skills 设置失败，请重试。");
    });
    return () => { canceled = true; };
  }, [reload]);

  const updateSkills = async (input: SettingsUpdateInput) => {
    const next = await settingsApi.update(input);
    setSettings(next);
    onSettingsChange?.(next);
  };

  return (
    <main aria-label="扩展内容" className="h-full min-h-0 min-w-0 overflow-y-auto bg-app-bg text-text-main">
      <PageShell title="扩展">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl semantics="tabs" idPrefix="extension" ariaLabel="扩展分类" value={tab} options={TABS} onChange={setTab} />
          <label className="flex h-8 w-60 items-center gap-2 rounded-act-sm bg-surface-subtle px-2.5 text-text-faint transition-colors duration-(--motion-fast) focus-within:bg-surface focus-within:outline-2 focus-within:-outline-offset-1 focus-within:outline-focus-ring max-[600px]:w-full">
            <Search size={14} className="shrink-0" aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索扩展"
              placeholder={tab === "skills" ? "搜索 Skills" : tab === "mcp" ? "MCP 暂未接入" : "搜索插件"}
              value={queries[tab]}
              onChange={(event) => setQueries((current) => ({ ...current, [tab]: event.target.value }))}
              disabled={tab === "mcp"}
              className="min-w-0 flex-1 border-0 bg-transparent text-act-sm text-text-main outline-none placeholder:text-text-faint disabled:cursor-not-allowed"
            />
          </label>
        </div>
        <div>
          <section role="tabpanel" id="extension-panel-plugins" aria-labelledby="extension-tab-plugins" hidden={tab !== "plugins"}>
            <PluginsSection query={queries.plugins} onConfigureSpeech={onConfigureSpeech} />
          </section>
          <section role="tabpanel" id="extension-panel-skills" aria-labelledby="extension-tab-skills" hidden={tab !== "skills"}>
            {error ? (
              <div role="alert" className="flex items-center gap-3 py-8 text-act-sm text-text-faint">
                {error}
                <Button size="xs" onClick={() => setReload((value) => value + 1)}>重试</Button>
              </div>
            ) : settings ? <SkillsSection settings={settings} onUpdate={updateSkills} query={queries.skills} />
              : <p role="status" className="py-8 text-act-sm text-text-faint">加载 Skills 中…</p>}
          </section>
          <section role="tabpanel" id="extension-panel-mcp" aria-labelledby="extension-tab-mcp" hidden={tab !== "mcp"}>
            <SettingGroup title="MCP 服务">
              <p className="py-8 text-center text-act-sm text-text-faint">MCP 暂未接入</p>
            </SettingGroup>
          </section>
        </div>
      </PageShell>
    </main>
  );
}
