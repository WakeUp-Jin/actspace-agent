// Cold Windows starts include loading the default Harness and a PowerShell process probe.
// Keep startup separate from assertions about shutdown, retries and queue delivery.
const startupTimeout = process.platform === "win32" ? 30_000 : 10_000;

/** The line `actspace host serve` prints once it is listening: `hostId`, `address`, `port` and `state`. */
function readyLine(output) {
  for (const line of output.split("\n")) {
    if (!line.includes('"hostId"')) continue;
    try {
      const ready = JSON.parse(line);
      if (Number.isInteger(ready?.port)) return ready;
    } catch { /* Some other line that mentions it, or only the first part of the ready line has arrived. */ }
  }
}

/**
 * Waits until the Host prints its ready line. Returns that line's fields and `stderr()`, the tail of what the Host
 * has written to stderr so far.
 *
 * Write `port: 0` in the Host config and connect to the `port` returned here. Do not pick a port by binding one and
 * releasing it first: the Host binds seconds later, and by then another process can hold it (`listen EADDRINUSE`).
 */
export async function waitForHostStart(child, { timeoutMs = startupTimeout } = {}) {
  let output = "", errors = "";
  child.stderr.setEncoding("utf8").on("data", bytes => { errors = (errors + bytes).slice(-8192); });
  const ready = await new Promise((resolve, reject) => {
    const finish = (error, line) => {
      clearTimeout(timer);
      child.stdout.off("data", onData);
      child.off("exit", onExit);
      child.off("error", finish);
      if (error) reject(error);
      else resolve(line);
    };
    const timer = setTimeout(() => finish(new Error(`Host did not start within ${timeoutMs}ms: ${errors}`)), timeoutMs);
    const onExit = code => finish(new Error(`Host exited ${code}: ${errors}`));
    const onData = bytes => {
      output += bytes;
      const line = readyLine(output);
      if (line) finish(undefined, line);
    };
    child.stdout.setEncoding("utf8").on("data", onData);
    child.once("exit", onExit);
    child.once("error", finish);
  });
  return { ...ready, stderr: () => errors };
}
