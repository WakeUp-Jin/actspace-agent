// 看板任务的树：界面各处（看板、动态、成员页、任务卡）共用一份，不各算各的。不碰 store，不依赖 React。
import { buildBoardTree, type BoardTask, type BoardTree } from "@actspace/shared";

const trees = new WeakMap<readonly BoardTask[], BoardTree>();

/**
 * 一份任务列表对应的树。看板每变一次，store 里换一个新的任务数组；同一个数组只算一次，
 * 所以一次看板变化只建一次树，和有多少个组件在读无关。
 */
export function boardTreeOf(tasks: readonly BoardTask[]): BoardTree {
  let tree = trees.get(tasks);
  if (!tree) {
    tree = buildBoardTree(tasks);
    trees.set(tasks, tree);
  }
  return tree;
}

/** 一条任务的各级上级，从根到直接上级：「T1 登录改造 › T4 后端」。在第一层的是空串。 */
export function taskPathText(tree: BoardTree, id: string): string {
  return tree.pathOf(id).map((task) => `${task.id} ${task.title}`).join(" › ");
}
