// Stands in for a desktop process that the memory recorder attaches to (heap-monitor-recorder.test.mjs).
// It allocates steadily, so every stretch of a recording has allocation samples, and ends by itself when told to.
const kept = [];
const work = setInterval(() => {
  kept.push(`${Date.now()}`.padEnd(20_000, "x"));
  if (kept.length > 100) kept.length = 0;
}, 5);
process.on("message", message => {
  if (message !== "quit") return;
  clearInterval(work);
  process.disconnect();
});
process.send("ready");
