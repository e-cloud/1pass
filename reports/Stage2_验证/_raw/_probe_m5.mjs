import { suggestSiteId } from "./src/crypto/domain.mjs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const psl = require("tldts");
for (const input of ["1.2.3", "192.168.1.010", "0177.0.0.1", "http://1.2.3/", "http://192.168.1.010/x", "0x7f.0.0.1"]) {
  console.log(input, "→", JSON.stringify(suggestSiteId(input, psl)));
}
