import { expect, it } from "vitest";
import { createHostEvaluationCredentialsPort } from "../evaluation-credentials.js";
import { fixture } from "./model-settings.js";

it("saves, reads back and clears evaluation credentials one provider at a time", async () => {
  const store = await fixture();
  const port = createHostEvaluationCredentialsPort(store);
  expect(await port.read()).toEqual({});

  await port.save({ modal: { tokenId: "ak-FAKE", tokenSecret: "as-FAKE" } });
  expect(await port.read()).toEqual({ modal: { tokenId: "ak-FAKE", tokenSecret: "as-FAKE" } });

  await port.save({ daytona: { apiKey: "dtn_fake", apiUrl: "https://example.test/api" } });
  expect(await port.read()).toEqual({
    modal: { tokenId: "ak-FAKE", tokenSecret: "as-FAKE" },
    daytona: { apiKey: "dtn_fake", apiUrl: "https://example.test/api" },
  });

  await port.save({ daytona: { apiKey: "dtn_fake" } });
  expect((await port.read()).daytona).toEqual({ apiKey: "dtn_fake" });

  await port.clear("modal");
  expect(await port.read()).toEqual({ daytona: { apiKey: "dtn_fake" } });
  await port.clear("daytona");
  expect(await port.read()).toEqual({});
});

it("does not report Modal when only the Token ID is stored", async () => {
  const store = await fixture();
  await store.port("evaluation").set("modal-token-id", "ak-FAKE");
  expect(await createHostEvaluationCredentialsPort(store).read()).toEqual({});
});
