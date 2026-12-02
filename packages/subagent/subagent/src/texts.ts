import type { ContextTextGetter, ContextTextRegistration, ContextTextVariables } from "@actspace/shared";
export const TEXTS = [
  {
    "id": "message/subagent/subagent-approval-unavailable",
    "text": "This action needs the user's approval, which a subagent cannot request. Report what you need to your parent instead.",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/subagent-limit-reached",
    "text": "{{limit}} subagents are already running. Wait for one to finish, or stop a background one with task_stop.",
    "variables": [
      "limit"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/unknown-model",
    "text": "Unknown model {{key}}. Call list_subagent_models to see the available models.",
    "variables": [
      "key"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/unknown-effort",
    "text": "Unknown reasoning effort {{effort}} for {{key}}. Call list_subagent_models to see the available efforts.",
    "variables": [
      "effort",
      "key"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/blocked-tool",
    "text": "Subagents cannot use {{name}}.",
    "variables": [
      "name"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/external-cannot-receive",
    "text": "{{agentId}} is an external subagent and cannot receive messages.",
    "variables": [
      "agentId"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/unknown-agent",
    "text": "Unknown agent {{agentId}}. Use the agent id the agent call returned, or task_list for background subagents.",
    "variables": [
      "agentId"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/agent-finished",
    "text": "Subagent {{agentId}} has finished and cannot receive messages. Start a new subagent if there is more to do.",
    "variables": [
      "agentId"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/cannot-message-self",
    "text": "You cannot send a message to yourself.",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/sibling-message-blocked",
    "text": "A subagent can only send messages to its parent.",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/background-started",
    "text": "{{external}} subagent",
    "variables": [
      "external"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/background-started-2",
    "text": "forked subagent",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/background-started-3",
    "text": "Started {{what}} {{agentId}} ({{description}}) in the background.",
    "variables": [
      "what",
      "agentId",
      "description"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/moved-to-background",
    "text": "Subagent {{agentId}} ({{description}}) is still running and has moved to the background (30 minute wait limit).",
    "variables": [
      "agentId",
      "description"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/log-file-missing",
    "text": "(the log file does not exist yet)",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/transcript-line",
    "text": "transcript: {{transcriptPath}}{{logMissingNote}}",
    "variables": [
      "transcriptPath",
      "logMissingNote"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/while-running",
    "text": "You will be notified when it finishes. task_stop stops it.",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/while-running-2",
    "text": "You will be notified when it finishes. Use send_message only to give it information it is missing; task_stop stops it.",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/result-truncated-suffix",
    "text": "[truncated; read the transcript for the full answer]",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/status-phrase",
    "text": "was stopped before it finished",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/status-phrase-2",
    "text": "failed before it finished: {{errorSentence}}",
    "variables": [
      "errorSentence"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/status-phrase-3",
    "text": "reached the step limit before it finished",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/status-phrase-4",
    "text": "was interrupted because the app exited",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/sync-result",
    "text": "was stopped by the user before it finished",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/sync-result-2",
    "text": "Subagent {{agentId}} ({{description}}) {{phrase}}.",
    "variables": [
      "agentId",
      "description",
      "phrase"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/settle-summary",
    "text": "Subagent {{agentId}} finished.",
    "variables": [
      "agentId"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/settle-summary-2",
    "text": "Subagent {{agentId}} was stopped before it finished.",
    "variables": [
      "agentId"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/settle-summary-3",
    "text": "Subagent {{agentId}} failed before it finished: {{errorSentence}}.",
    "variables": [
      "agentId",
      "errorSentence"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/settle-summary-4",
    "text": "Subagent {{agentId}} reached the step limit before it finished.",
    "variables": [
      "agentId"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/settle-summary-5",
    "text": "Subagent {{agentId}} ({{description}}) was interrupted because the app exited. Its transcript shows how far it got.",
    "variables": [
      "agentId",
      "description"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/closing-omitted-note",
    "text": "It sent you a message just before finishing, so its closing message is omitted.",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/message-delivered",
    "text": "Message delivered to {{agentId}} (running; it will see it at its next step).",
    "variables": [
      "agentId"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/message-delivered-2",
    "text": "Message delivered to {{agentId}} (it was idle and will read it now).",
    "variables": [
      "agentId"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/task-guidance",
    "text": "Your final answer is delivered to your parent automatically. Your parent can read your transcript file ({{transcriptPath}}) to see every step you took, so your final answer only needs the conclusion and the key evidence (file paths, line numbers, command results); do not retell the process. If your last action is a message to your parent, your final answer is not delivered; put the result in that message.",
    "variables": [
      "transcriptPath"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/task-guidance-2",
    "text": "You cannot ask the user anything or request approval. If you are blocked, say so in your final answer.",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/task-guidance-3",
    "text": "Other agents may be editing files at the same time; change only the files your task covers.",
    "variables": [],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  },
  {
    "id": "message/subagent/result-body",
    "text": "{{text}}\n{{suffix}}",
    "variables": [
      "text",
      "suffix"
    ],
    "resident": false,
    "owner": {
      "kind": "builtin",
      "pluginId": "actspace.subagent"
    }
  }
] as const satisfies readonly ContextTextRegistration[];

/** Production uses the synchronous registry; defaults are only for standalone library callers. */
export function resolveText(id: string, variables: ContextTextVariables = {}, getText?: ContextTextGetter): string {
  if (getText) return getText(id, variables);
  const entry = TEXTS.find(entry => entry.id === id);
  if (!entry) throw new Error(`Unknown default context text: ${id}`);
  return entry.text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => Object.hasOwn(variables, key) ? String(variables[key]) : match);
}
