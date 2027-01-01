import { toJsxRuntime, type Components as JsxComponents } from "hast-util-to-jsx-runtime";
import { urlAttributes } from "html-url-attributes";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import type { ReactElement } from "react";
import { defaultUrlTransform, type Components } from "react-markdown";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified, type PluggableList, type Processor } from "unified";
import { visit } from "unist-util-visit";
import { VFile } from "vfile";
import { LruCache } from "../../../lru-cache";
import { isWindowsDriveLink } from "../../markdown-common/paths";
import type { HastNode } from "./hast-types";
import type { BlockPipeline } from "./pipeline";

/**
 * 常驻的 Markdown 处理器（front-流式Markdown解析降频规范.md §3.3）。
 *
 * react-markdown 的 `<Markdown>` 每次渲染都执行 `unified().use(...)`：重新组装并冻结处理器，
 * gfm 等扩展每次重新合并（run7 约 70 MB）。这里按管线对象缓存一个已 `freeze()` 的处理器，
 * 渲染只做 parse → runSync → post。post 对照 react-markdown 10.1.0 `lib/index.js`，
 * 只保留我们用到的选项：components、remarkRehypeOptions、默认 urlTransform；
 * raw 节点按 react-markdown 默认（不 skipHtml）转成文本。
 */
// unified 的 Processor 泛型描述的是管线各阶段的树类型，这里只缓存已冻结的实例，不关心具体阶段。
// biome-ignore lint/suspicious/noExplicitAny: 任意管线形状都要能存进同一个 WeakMap
type FrozenProcessor = Processor<any, any, any, any, any>;

const processors = new WeakMap<BlockPipeline, FrozenProcessor>();
let created = 0;

/** 测试用：一共建过几个处理器。 */
export function processorCreations(): number { return created; }

function processorFor(pipeline: BlockPipeline): FrozenProcessor {
  let processor = processors.get(pipeline);
  if (!processor) {
    // react-markdown 同样强制 allowDangerousHtml: true（raw 节点之后要么交给 rehype-raw，要么在 post 里转成文本）。
    const remarkRehypeOptions = { ...pipeline.remarkRehypeOptions, allowDangerousHtml: true };
    processor = unified()
      .use(remarkParse)
      .use(pipeline.remarkPlugins as PluggableList)
      .use(remarkRehype, remarkRehypeOptions)
      .use(pipeline.rehypePlugins as PluggableList)
      .freeze() as FrozenProcessor;
    processors.set(pipeline, processor);
    created += 1;
  }
  return processor;
}

// 只保留变换后的普通语法树，不保留 React 元素、组件或工作区回调。至少计 256，至多 256 块。
// HTML、数学、脚注有懒加载插件或每条回复独立的 id，流式尾块每次都变，都不共享。
const trees = new LruCache<Parameters<typeof toJsxRuntime>[0]>(65536);

function parseBlock(source: string, pipeline: BlockPipeline) {
  const share = pipeline.ordinaryBlock && source.length <= 4096 && !source.includes("[^") && !/[<$]/.test(source);
  const cached = share && trees.get(source);
  if (cached) return cached;
  const processor = processorFor(pipeline);
  const file = new VFile();
  file.value = source;
  const tree = processor.runSync(processor.parse(file), file);
  let nodes = 0;
  visit(tree, ((node: HastNode, index: number | undefined, parent: HastNode | undefined) => {
    nodes++;
    return transform(node, index, parent);
  }) as never);
  if (share) trees.set(source, tree, Math.max(256, source.length + 48 * nodes));
  return tree;
}

/** 与 `<Markdown remarkPlugins rehypePlugins remarkRehypeOptions components>{source}</Markdown>` 的输出相同。 */
export function renderMarkdown(source: string, pipeline: BlockPipeline, components: Components): ReactElement {
  const tree = parseBlock(source, pipeline);
  // react-markdown 的 Components 与 hast-util-to-jsx-runtime 的同形，只是写法不同（它内部也这样直接传过去）。
  return toJsxRuntime(tree, { Fragment, components: components as Partial<JsxComponents>, ignoreInvalidStyle: true, jsx, jsxs, passKeys: true, passNode: true }) as ReactElement;
}

function transform(node: HastNode, index: number | undefined, parent: HastNode | undefined): number | undefined {
  if (node.type === "raw" && parent?.children && typeof index === "number") {
    parent.children[index] = { type: "text", value: node.value };
    return index;
  }
  if (node.type === "element" && node.properties) {
    const properties = node.properties;
    for (const key in urlAttributes) {
      if (Object.hasOwn(urlAttributes, key) && Object.hasOwn(properties, key)) {
        const test = urlAttributes[key];
        if (test === null || test.includes(node.tagName!)) {
          const value = String(properties[key] || "");
          // 只把链接、图片中的盘符写成路径，避免被误判为 URL 协议。工作区边界由宿主组件校验。
          const local = (node.tagName === "a" && key === "href") || (node.tagName === "img" && key === "src");
          properties[key] = defaultUrlTransform(local && isWindowsDriveLink(value) ? `/${value}` : value);
        }
      }
    }
  }
  return undefined;
}
