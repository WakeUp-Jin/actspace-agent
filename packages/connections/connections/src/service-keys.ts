import { serviceKey } from "@actspace/cordis-adapter";
import type { createConnections } from "./plugin.js";

/** Users of the key can load runtime projections without importing the SQLite peer store. */
export const CONNECTIONS = serviceKey<ReturnType<typeof createConnections>>("connections.service");
