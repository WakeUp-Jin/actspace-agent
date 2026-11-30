import { isScalar, isSeq, parseDocument } from "yaml";
import { EditInputError } from "./edits.js";

/**
 * Adds `bundle` to the end of `harness.yml`'s `bundles` (enabled) or takes it out (disabled), keeping
 * the rest of the file, comments included. Returns the text unchanged when it already says so.
 */
export function setProfileBundle(text: string, bundle: string, enabled: boolean): string {
  const document = parseDocument(text);
  if (document.errors.length > 0) throw new EditInputError(`harness.yml 不是合法的 YAML：${document.errors[0]!.message}`);
  const current = document.get("bundles", true);
  const name = (item: unknown) => (isScalar(item) ? String(item.value) : String(item));
  const listed = isSeq(current) ? current.items.map(name) : [];
  if (listed.includes(bundle) === enabled) return text;
  if (enabled) {
    if (isSeq(current)) current.add(document.createNode(bundle));
    else document.set("bundles", document.createNode([bundle]));
  } else if (isSeq(current)) {
    current.items = current.items.filter((item) => name(item) !== bundle);
  }
  return document.toString();
}
