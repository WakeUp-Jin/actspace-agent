import { useState } from "react";
import { Search } from "lucide-react";
import {
  PROVIDER_TEMPLATES,
  PROVIDER_TEMPLATE_GROUP_LABELS,
  isRelayTemplate,
  type ProviderTemplate,
  type ProviderTemplateGroup,
} from "@actspace/shared";
import { PlainButton } from "../../ui/PlainButton";
import { cn } from "../../ui/cn";
import { ProviderLogo } from "../ProviderLogo";
import { PageHeader, ROW_HOVER_CLASS, SETTING_ROWS_CLASS, SettingGroup, SettingLinkRow, SettingTag } from "../SettingsPrimitives";
import { hostOf } from "./model-view";
import { useModelsPage } from "./ModelsPage";

/** 自定义放最前：来这一页的人多半是要接中转，官方和聚合平台按名字就能找到。 */
const GROUPS: readonly ProviderTemplateGroup[] = ["custom", "official", "aggregator"];

/**
 * 添加连接第一步：选服务商。同一个服务商可以加多次（比如两把 Key），已添加的只做标记。
 * 自定义是带说明的整行；官方和聚合平台只有名字和域名，两列排开，窄屏回到一列。
 */
export function TemplateCatalogPage() {
  const { controller, go, setDraft } = useModelsPage();
  const [query, setQuery] = useState("");
  const connections = controller.view?.connections ?? [];
  const q = query.trim().toLowerCase();
  const pick = (template: ProviderTemplate) => {
    setDraft({
      templateId: template.id,
      apiKey: "",
      protocol: template.protocol ?? "openai-completions",
      baseUrl: isRelayTemplate(template) ? "" : template.defaultBaseUrl ?? "",
      proxyUrl: "",
    });
    go({ name: "setup" });
  };
  const groups = GROUPS.map((group) => ({
    group,
    templates: PROVIDER_TEMPLATES.filter((template) => template.group === group && !template.hidden && (!q || template.label.toLowerCase().includes(q))),
  })).filter((entry) => entry.templates.length > 0);
  return (
    <>
      <PageHeader title="添加连接" onBack={() => go({ name: "list" })} backLabel="模型" />
      <label className="flex h-8 items-center gap-2 rounded-act-sm bg-surface-subtle px-2.5 text-text-faint transition-colors duration-(--motion-fast) focus-within:bg-surface focus-within:outline-2 focus-within:-outline-offset-1 focus-within:outline-focus-ring">
        <Search size={14} aria-hidden="true" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索服务商"
          aria-label="搜索服务商"
          className="min-w-0 flex-1 bg-transparent text-act-sm text-text-main outline-none placeholder:text-text-faint"
        />
      </label>
      {groups.length === 0 ? <p className="text-act-xs text-text-faint">没有叫「{query.trim()}」的服务商。中转站和本地模型用「自定义中转」接。</p> : null}
      {groups.map(({ group, templates }) => group === "custom" ? (
        <SettingGroup key={group} title={PROVIDER_TEMPLATE_GROUP_LABELS[group]} headingLevel={3}>
          {templates.map((template) => (
            <SettingLinkRow
              key={template.id}
              leading={<ProviderLogo logoKey={template.logoKey} size="sm" />}
              title={template.label}
              description="中转站、本地模型，或任何兼容 OpenAI、Anthropic 接口的地址"
              onClick={() => pick(template)}
            />
          ))}
        </SettingGroup>
      ) : (
        <SettingGroup key={group} plain title={PROVIDER_TEMPLATE_GROUP_LABELS[group]} headingLevel={3}>
          <div className={SETTING_ROWS_CLASS}>
            {pairs(templates).map((pair) => (
              <div key={pair[0].id} className="grid grid-cols-2 gap-x-8 max-[600px]:grid-cols-1">
                {pair.map((template, index) => (
                  <PlainButton
                    key={template.id}
                    onClick={() => pick(template)}
                    className={cn(
                      ROW_HOVER_CLASS,
                      "flex min-h-10 min-w-0 items-center gap-2.5 text-left hover:before:opacity-100 focus-visible:outline-none focus-visible:before:opacity-100",
                      index > 0 && "max-[600px]:border-t max-[600px]:border-line/60",
                    )}
                  >
                    <ProviderLogo logoKey={template.logoKey} size="mark" />
                    <span className="shrink-0 text-act-sm text-text-main">{template.label}</span>
                    {connections.some((connection) => connection.templateId === template.id) ? <SettingTag>已添加</SettingTag> : null}
                    <span className="ml-auto min-w-0 truncate pl-2 text-act-xs text-text-faint">{hostOf(template.defaultBaseUrl)}</span>
                  </PlainButton>
                ))}
              </div>
            ))}
          </div>
        </SettingGroup>
      ))}
    </>
  );
}

function pairs<T>(items: readonly T[]): T[][] {
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += 2) rows.push(items.slice(index, index + 2));
  return rows;
}
