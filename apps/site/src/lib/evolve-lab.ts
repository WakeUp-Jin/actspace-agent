// 「Harness 自进化的流程」四版原型共用的数据（/preview/evolve/）。选定一版以后，没用上的连同这个文件一起删。
// 示例修改和首页是同一条（lib/home-features.ts 的 evolveExample）；这里只放原型多出来的内容。
import { EVAL_RUNS, evolveEvalTasks } from './home-features';

export const variants = [
  { id: 'a', name: '闭环', say: '四步围成一圈，一条修改转完一圈，Harness 升一版，再转下一圈。' },
  { id: 'b', name: '流水线', say: '往下滚，一条修改从会话记录一路走到生效。' },
  { id: 'c', name: '改前改后', say: '同一个任务做两遍，中间是那条修改。' },
  { id: 'd', name: '一夜之间', say: '凌晨三点它开始干活，早上你点一下批准。' },
] as const;
export type VariantId = (typeof variants)[number]['id'];

export const labSteps = [
  { id: 'find', title: '发现', body: '读历史会话，找反复出问题的地方。' },
  { id: 'edit', title: '修改', body: '开分支改插件，跑完检查再申请上线。' },
  { id: 'eval', title: '评估', body: '改前改后做同一组题，变差的退回重改。' },
  { id: 'decide', title: '审批', body: '看完原因、评估和 diff，你批准才生效。' },
] as const;

export const evalFull = evolveEvalTasks.length * EVAL_RUNS;
export const evalBefore = evolveEvalTasks.reduce((sum, [, score]) => sum + score, 0);
export const evalAfter = evolveEvalTasks.reduce((sum, [, , score]) => sum + score, 0);

export const versionFrom = 'v12';
export const versionTo = 'v13';

/** 近 7 天的会话：bash 是 bash 输出占上下文的比例（百分比），compacted 是有没有因为工具输出太长触发压缩。 */
export const labSessions: { name: string; bash: number; compacted: boolean }[] = [
  { name: '修复登录回调', bash: 58, compacted: true },
  { name: '把登录页的表单校验补完', bash: 22, compacted: false },
  { name: '升级构建脚本', bash: 47, compacted: true },
  { name: '整理 API 类型', bash: 12, compacted: false },
  { name: '排查偶发的测试超时', bash: 52, compacted: true },
  { name: '会话列表改游标分页', bash: 31, compacted: false },
  { name: '迁移到新的日志库', bash: 44, compacted: true },
];

/** 改前改后共用的那次命令。 */
export const labRun = { session: '修复登录回调', command: 'pnpm test', lines: 2140, kept: 100 } as const;
