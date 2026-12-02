import { domainApi } from "./bridge";

/** 「Harness 自进化」页的数据和操作：每个成员对应 Host 的 `harness.evolution` 服务的一个方法（V2-03 §4）。 */
export const harnessEvolutionApi = domainApi("harnessEvolution");
