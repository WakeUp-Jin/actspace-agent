// Windows CLI tests only. Do not keep the application alive after a normal exit.
process.on("message", signal => {
  if (signal === "SIGINT") process.emit("SIGINT");
});
process.channel.unref();
