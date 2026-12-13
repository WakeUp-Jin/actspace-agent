// Loaded only by the isolated CLI fixture. Stop at the SQLite boundary, before
// the journal can see the result and before either device can get an answer.
import { DatabaseSync } from "node:sqlite";
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  if (sql === "COMMIT" && this.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='records'").get()
      && this.prepare("SELECT 1 FROM records WHERE kind='permissions' AND work=1 AND json_extract(body,'$.approval') IS NOT NULL").get()) {
    if (process.env.TEST_APPROVAL_STOP === "before") process.exit(83);
    exec.call(this,sql);
    process.exit(84);
  }
  return exec.call(this,sql);
};
