(() => {
  "use strict";

  function findEntry(filename, entries) {
    const name = filename.split("/").pop().toLowerCase();
    let best = null;
    let length = 0;
    for (const entry of entries || []) {
      for (const suffix of entry.extensions) {
        if (suffix.length > length && (name === suffix || name.endsWith("." + suffix))) {
          best = entry;
          length = suffix.length;
        }
      }
    }
    return best;
  }

  globalThis.HackLanguageResolver = { findEntry };
})();
