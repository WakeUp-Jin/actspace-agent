import { describe, expect, it } from "vitest";
import { getApprovalReasonNotes } from "../index";

describe("getApprovalReasonNotes", () => {
  it.each([
    "The requested file is outside the workspace.",
    "This file may contain credentials and requires one-time approval.",
    "Allow Bash to run this command once?",
    "Allow this file to be deleted once?",
    "Bash command requires approval",
    "delete_file is a destructive file operation and requires approval.",
  ])("suppresses the known reason: %s", reason => {
    expect(getApprovalReasonNotes(`  ${reason}\r\n`)).toEqual([]);
  });

  it("keeps unknown reasons in order without translating them", () => {
    expect(getApprovalReasonNotes("Allow Bash to run this command once?\nCustom policy: ask first\r\n自定义规则理由")).toEqual(["Custom policy: ask first", "自定义规则理由"]);
    expect(getApprovalReasonNotes()).toEqual([]);
    expect(getApprovalReasonNotes("  ")).toEqual([]);
  });
});
