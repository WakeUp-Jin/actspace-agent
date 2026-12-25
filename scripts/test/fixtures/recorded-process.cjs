// Stands in for a desktop process that the memory recorder attaches to (heap-monitor-recorder.test.mjs).
// It allocates steadily, so every stretch of a recording has allocation samples, and ends by itself when told to.
const kept = [];
const work = setInterval(() => {
  // An array takes its full 20 KB. A padded string would be ropes over a few bytes, too little to be sampled reliably.
  kept.push(new Array(2_500).fill(Math.random()));
  if (kept.length > 100) kept.length = 0;
}, 5);
process.on("message", message => {
  // How Electron's main process begins to exit when the app quits: it announces the exit and goes on running.
  if (message === "begin exit") process.emit("exit", 0);
  if (message !== "quit") return;
  clearInterval(work);
  process.disconnect();
});
process.send("ready");
