/** Both languages at once, for tests under Node (tools/test-tmp.mjs): the interface itself loads only the one in use. */
import { addStrings } from "./i18n";
import { en } from "./i18n-en";
import { he } from "./i18n-he";

addStrings("en", en);
addStrings("he", he);
