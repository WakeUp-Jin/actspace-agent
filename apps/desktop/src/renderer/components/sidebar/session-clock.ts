import { createSessionClock } from "@actspace/client/sessions";

export const subscribeSessionClock = createSessionClock(() => document);
