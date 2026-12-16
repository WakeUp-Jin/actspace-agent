// Cold Windows starts include loading the default Harness and a PowerShell process probe.
// Keep startup separate from assertions about shutdown, retries and queue delivery.
const startupTimeout = process.platform === "win32" ? 30_000 : 10_000;

export async function waitForHostStart(child) {
  let output = "", errors = "";
  child.stderr.setEncoding("utf8").on("data", bytes => { errors = (errors + bytes).slice(-8192); });
  await new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timer);
      child.stdout.off("data", onData);
      child.off("exit", onExit);
      child.off("error", finish);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error(`Host did not start within ${startupTimeout}ms: ${errors}`)), startupTimeout);
    const onExit = code => finish(new Error(`Host exited ${code}: ${errors}`));
    const onData = bytes => {
      output += bytes;
      if (output.includes("hostId")) finish();
    };
    child.stdout.setEncoding("utf8").on("data", onData);
    child.once("exit", onExit);
    child.once("error", finish);
  });
  return () => errors;
}
