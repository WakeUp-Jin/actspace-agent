import { getService, provideService, requireService, serviceKey, type CordisContext, type ServiceKey } from "@actspace/cordis-adapter";

// 服务的提供与取用。`provideService`：提供，插件停用时随之撤销，清单要在 `contributions.services` 里声明它的 id；
// `getService`：取别的插件提供的服务，没有时是 `undefined`；`requireService`：必须存在，没有时抛 `<consumer> requires <id>.`。
// 取用方要在清单的 `injects`（必需）或 `optionalInjects`（可选）里写这个服务的 id。
export { getService, provideService, requireService };
export type { CordisContext, ServiceKey };

/**
 * `defineService<T>(id)`：声明一个服务的类型（就是 cordis-adapter 的 `serviceKey`）。提供它的插件和取用它的插件都用
 * 同一个 key，类型因此一致。`id` 就是清单里 `contributions.services`（提供方）或 `injects`（取用方）写的那个名字。
 */
export { serviceKey as defineService };
