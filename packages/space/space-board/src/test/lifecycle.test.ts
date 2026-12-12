import { describe, expect, it } from "vitest";
import { createBoardSkeleton } from "../service.js";

describe("space-board skeleton", () => {
  it("answers an unimplemented method with a clear error", async () => {
    const service = createBoardSkeleton() as unknown as Record<string, (...args: unknown[]) => unknown>;
    const names = Object.keys(service).filter((name) => name !== "observe");
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      let failure: unknown;
      try {
        await service[name]!();
      } catch (error) {
        failure = error;
      }
      expect(failure, name).toMatchObject({ code: "NOT_IMPLEMENTED" });
    }
  });
});

it("reads a board through the Host registration and rejects other arguments before opening storage",async()=>{
  const {mkdtemp,rm}=await import("node:fs/promises");
  const {join}=await import("node:path");
  const {tmpdir}=await import("node:os");
  const {createBoardService,registerBoardMethods}=await import("../index.js");
  const dataRoot=await mkdtemp(join(tmpdir(),"board-methods-"));
  const service=createBoardService({dataRoot});
  const entries=new Map();
  const off=registerBoardMethods({add:(name,_version,run)=>{entries.set(name,run);return ()=>{entries.delete(name);};},publish:()=>{}},service);
  try {
    const read=entries.get("spaces.board");
    await expect(read({spaceId:"spc_a",other:"x"})).rejects.toThrow("Invalid parameters");
    expect(await read({spaceId:"spc_a"})).toEqual({ok:true,value:await service.read("spc_a")});
  }finally{off();await service.dispose();await rm(dataRoot,{recursive:true,force:true});}
  expect(entries.size).toBe(0);
});
