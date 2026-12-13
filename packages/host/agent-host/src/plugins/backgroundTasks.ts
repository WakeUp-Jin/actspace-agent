import { stringParam } from "@actspace/shared/host-protocol";

import { defineHostPlugin, fields } from "./plugin.js";

export const backgroundTasksPlugin = defineHostPlugin("backgroundTasks", ({ add, options }) => {
  const app = options.application;
  add("tasks.readBackgroundOutput", async params => {
    fields(params, ["sessionId", "taskId"]);
    return app.readBackgroundTaskOutput(stringParam(params, "sessionId", 128), stringParam(params, "taskId", 128));
  });
  add("tasks.stopBackground", async params => {
    fields(params, ["sessionId", "taskId"]);
    return app.stopBackgroundTask(stringParam(params, "sessionId", 128), stringParam(params, "taskId", 128));
  });
});
