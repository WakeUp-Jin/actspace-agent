async function main() {
  const { SessionWriterLease } = await import("@actspace/session-persistence-jsonl");
  const [sessionDir, sessionId] = process.argv.slice(2);
  const lease = await SessionWriterLease.acquire({ sessionDir, sessionId, runtimeId: "child-runtime" });
  process.stdout.write("ready\n");
  process.stdin.resume();
  process.stdin.once("end", async () => {
    await lease.dispose();
    process.exit(0);
  });
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exit(1);
});
