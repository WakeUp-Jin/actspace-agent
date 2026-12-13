import { expect, it } from "vitest";
import { createHostModelConnectionPort } from "../model-connection.js";
import { fixture } from "./model-settings.js";

it("tracks assigned connections, the current credential and removal without environment fallback", async () => {
  const store = await fixture();
  const port = createHostModelConnectionPort(store);
  expect(await port.resolveDefaultModel()).toBeUndefined();
  const { addModels } = await import("@actspace/settings");
  for (const id of ["first", "second"]) await addModels(store, { id, key: id, baseUrl: "https://example.invalid", type: "openai-responses",
    models: id === "first" ? ["shared"] : ["shared", "original"] }, store.revision);
  expect(await port.resolveDefaultModel()).toEqual({ model: "shared", provider: "first", api: "openai-responses", baseUrl: "https://example.invalid", apiKey: "first" });
  expect(await port.resolveModel?.("shared")).toMatchObject({ provider: "first" });
  expect(await port.resolveModel?.("original")).toMatchObject({ model: "original", provider: "second", apiKey: "second" });
  expect(await port.resolveModel?.("second/shared")).toMatchObject({ model: "shared", provider: "second" });
  expect(await port.resolveModel?.("unknown")).toBeUndefined();
  await store.commit(store.revision, ["models"], () => {}, { "connection:second": "rotated" });
  expect(await port.resolveModel?.("original")).toMatchObject({ apiKey: "rotated" });
  await store.commit(store.revision, ["models"], () => {}, { "connection:second": null });
  expect(await port.resolveModel?.("original")).toBeUndefined();
});
